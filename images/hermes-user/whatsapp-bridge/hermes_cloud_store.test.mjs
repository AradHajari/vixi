// node --test hermes_cloud_store.test.mjs  (runs at image build too, next to the patched bridge)
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createInbox, messageText } from './hermes_cloud_store.js';

const getContent = (m) => m.message;
const ME = '15550000000:3@s.whatsapp.net';

async function inbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'wa-inbox-'));
  const dbPath = path.join(dir, 'inbox.sqlite');
  const i = await createInbox({ dbPath, getContent, lidToPhone: () => ({ 999: '15557770000' }), selfIds: () => [ME, '111:3@lid'] });
  return { i, dbPath, db: new DatabaseSync(dbPath) };
}

test('records other chats both ways, skips self-chat and status', async () => {
  const { i, dbPath, db } = await inbox();
  assert.equal(i.enabled, true);
  assert.equal(statSync(dbPath).mode & 0o777, 0o600);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(i.record({ key: { remoteJid: '15551112222@s.whatsapp.net', id: 'a', fromMe: false }, pushName: 'Sam', messageTimestamp: now, message: { conversation: 'hi' } }));
  assert.ok(i.record({ key: { remoteJid: '15551112222@s.whatsapp.net', id: 'b', fromMe: true }, messageTimestamp: { toNumber: () => now + 1 }, message: { extendedTextMessage: { text: 'yo' } } }));
  assert.ok(!i.record({ key: { remoteJid: '15550000000@s.whatsapp.net', id: 'c', fromMe: true }, message: { conversation: 'hermes, do x' } }));
  assert.ok(!i.record({ key: { remoteJid: '111@lid', id: 'c2', fromMe: true }, message: { conversation: 'hermes via lid' } }));
  assert.ok(!i.record({ key: { remoteJid: 'status@broadcast', id: 'd' }, message: { conversation: 'story' } }));
  // LID chat mapped to the phone JID (via remoteJidAlt or the lid map)
  assert.ok(i.record({ key: { remoteJid: '999@lid', id: 'e' }, pushName: 'Lee', message: { imageMessage: { caption: 'look' } } }));
  const rows = db.prepare('SELECT chat, id, from_me, sender, sender_name, text FROM messages ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.chat, r.id, r.from_me, r.text]), [
    ['15551112222@s.whatsapp.net', 'a', 0, 'hi'],
    ['15551112222@s.whatsapp.net', 'b', 1, 'yo'],
    ['15557770000@s.whatsapp.net', 'e', 0, '[photo] look'],
  ]);
  assert.equal(rows[0].sender_name, 'Sam');
  assert.equal(rows[1].sender, 'me');
  const contacts = db.prepare('SELECT jid, notify, phone FROM contacts ORDER BY jid').all();
  assert.ok(contacts.some((c) => c.jid === '15551112222@s.whatsapp.net' && c.notify === 'Sam' && c.phone === '15551112222'));
  i.close();
});

test('contacts, groups and history sync', async () => {
  const { i, db } = await inbox();
  i.contacts([{ id: '15553334444@s.whatsapp.net', name: 'Mom' }, { id: '42@lid', phoneNumber: '15556667777@s.whatsapp.net', notify: 'Dee' }]);
  i.groups([{ id: '1203@g.us', subject: 'Family' }]);
  const n = i.history({ chats: [{ id: '15553334444@s.whatsapp.net', conversationTimestamp: 5 }], messages: [
    { key: { remoteJid: '1203@g.us', id: 'g1', participant: '15553334444@s.whatsapp.net' }, pushName: 'Mom', messageTimestamp: Math.floor(Date.now() / 1000), message: { audioMessage: { ptt: true } } },
  ] });
  assert.equal(n, 1);
  assert.equal(db.prepare("SELECT name FROM chats WHERE jid='1203@g.us'").get().name, 'Family');
  assert.equal(db.prepare("SELECT text FROM messages WHERE id='g1'").get().text, '[voice message]');
  assert.equal(db.prepare("SELECT phone FROM contacts WHERE jid='42@lid'").get().phone, '15556667777');
  assert.equal(db.prepare("SELECT name FROM contacts WHERE jid='15553334444@s.whatsapp.net'").get().name, 'Mom');
  i.close();
});

test('retention drops messages older than the window', async () => {
  const { i, dbPath, db } = await inbox();
  i.record({ key: { remoteJid: '1@s.whatsapp.net', id: 'old' }, messageTimestamp: 1000, message: { conversation: 'ancient' } });
  i.record({ key: { remoteJid: '1@s.whatsapp.net', id: 'new' }, messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: 'fresh' } });
  i.close();
  const again = await createInbox({ dbPath, getContent }); // prunes on open
  assert.deepEqual(db.prepare('SELECT id FROM messages').all().map((r) => r.id), ['new']);
  again.close();
});

test('messageText placeholders', () => {
  assert.equal(messageText({ documentMessage: { fileName: 'a.pdf' } }), '[document: a.pdf]');
  assert.equal(messageText({ pollCreationMessageV3: { name: 'Lunch?' } }), '[poll: Lunch?]');
  assert.equal(messageText({ reactionMessage: { text: '👍' } }), null);
  assert.equal(messageText({ protocolMessage: {} }), null);
  assert.equal(messageText({ stickerMessage: {} }), '[sticker]');
});
