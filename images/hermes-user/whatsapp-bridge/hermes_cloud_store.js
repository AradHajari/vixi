// Vixi AI: local WhatsApp inbox for the owner's own linked device (read-only tools in the instance).
//
// The upstream bridge (self-chat mode) only forwards the owner's "Message yourself" chat to Hermes and drops
// everything else. This store RECORDS those other messages (both directions) into a local SQLite file so the
// whatsapp_* tools can read chats when the owner asks. Recording never forwards anything to the gateway: the
// bridge's own self-chat filter still decides what reaches the agent, so other people can never command Vixi.
//
// File: <session>/../inbox.sqlite (0600). Retention: RETENTION_DAYS and PER_CHAT_LIMIT messages per chat.
// Uses Node's built-in node:sqlite (no native deps); if unavailable the store is a no-op.
import { chmodSync, existsSync } from 'fs';
import path from 'path';

const RETENTION_DAYS = parseInt(process.env.HERMES_CLOUD_WA_RETENTION_DAYS || '30', 10);
const PER_CHAT_LIMIT = parseInt(process.env.HERMES_CLOUD_WA_PER_CHAT || '500', 10);
const MAX_TEXT = 4000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS messages (
  chat TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL, from_me INTEGER NOT NULL,
  sender TEXT, sender_name TEXT, text TEXT NOT NULL, PRIMARY KEY (chat, id));
CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages(chat, ts);
CREATE TABLE IF NOT EXISTS chats (jid TEXT PRIMARY KEY, name TEXT, is_group INTEGER NOT NULL DEFAULT 0, last_ts INTEGER);
CREATE TABLE IF NOT EXISTS contacts (jid TEXT PRIMARY KEY, name TEXT, notify TEXT, phone TEXT, updated INTEGER);
`;

const PLACEHOLDERS = {
  imageMessage: '[photo]', videoMessage: '[video]', ptvMessage: '[video note]', stickerMessage: '[sticker]',
  locationMessage: '[location]', liveLocationMessage: '[live location]', contactMessage: '[contact]',
  contactsArrayMessage: '[contacts]', eventMessage: '[event]',
};
const SKIP = new Set(['protocolMessage', 'reactionMessage', 'senderKeyDistributionMessage', 'pollUpdateMessage',
  'messageContextInfo', 'keepInChatMessage', 'pinInChatMessage', 'encReactionMessage']);

/** Readable text for a message content object (media → placeholder plus caption). null = not worth storing. */
export function messageText(content) {
  if (!content || typeof content !== 'object') return null;
  if (typeof content.conversation === 'string' && content.conversation) return content.conversation;
  if (content.extendedTextMessage?.text) return content.extendedTextMessage.text;
  const caption = (m) => (m?.caption ? ` ${m.caption}` : '');
  if (content.audioMessage) return content.audioMessage.ptt ? '[voice message]' : '[audio]';
  if (content.documentMessage) return `[document: ${content.documentMessage.fileName || 'file'}]${caption(content.documentMessage)}`;
  if (content.documentWithCaptionMessage?.message?.documentMessage) {
    const d = content.documentWithCaptionMessage.message.documentMessage;
    return `[document: ${d.fileName || 'file'}]${caption(d)}`;
  }
  for (const k of ['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3']) {
    if (content[k]) return `[poll: ${content[k].name || ''}]`;
  }
  for (const [k, label] of Object.entries(PLACEHOLDERS)) {
    if (content[k]) return label + caption(content[k]);
  }
  const keys = Object.keys(content).filter((k) => !SKIP.has(k));
  return keys.length ? '[message]' : null;
}

const num = (v) => {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber();
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const bare = (jid) => String(jid || '').replace(/:\d+(?=@)/, '');

/**
 * @param {{ dbPath: string, getContent: (msg) => object, lidToPhone?: () => Record<string,string>, selfIds?: () => string[], sqlite?: any }} opts
 */
export async function createInbox(opts) {
  let DatabaseSync = opts.sqlite;
  if (!DatabaseSync) {
    try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return noopInbox(); }
  }
  const fresh = !existsSync(opts.dbPath);
  let db;
  try {
    db = new DatabaseSync(opts.dbPath);
    if (fresh) { try { chmodSync(opts.dbPath, 0o600); } catch {} }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;');
    db.exec(SCHEMA);
  } catch (err) {
    console.error(`[hermes-cloud] WhatsApp inbox disabled: ${err?.message || err}`);
    return noopInbox();
  }
  const q = {
    msg: db.prepare(`INSERT INTO messages (chat, id, ts, from_me, sender, sender_name, text) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chat, id) DO UPDATE SET text = excluded.text`),
    chat: db.prepare(`INSERT INTO chats (jid, name, is_group, last_ts) VALUES (?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET name = COALESCE(excluded.name, chats.name), is_group = excluded.is_group,
      last_ts = MAX(COALESCE(chats.last_ts, 0), COALESCE(excluded.last_ts, 0))`),
    contact: db.prepare(`INSERT INTO contacts (jid, name, notify, phone, updated) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(jid) DO UPDATE SET name = COALESCE(excluded.name, contacts.name),
      notify = COALESCE(excluded.notify, contacts.notify), phone = COALESCE(excluded.phone, contacts.phone), updated = excluded.updated`),
    pruneOld: db.prepare('DELETE FROM messages WHERE ts < ?'),
    pruneChat: db.prepare(`DELETE FROM messages WHERE chat = ? AND id NOT IN
      (SELECT id FROM messages WHERE chat = ? ORDER BY ts DESC LIMIT ?)`),
    count: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat = ?'),
  };

  const phoneOf = (jid) => {
    const j = bare(jid);
    if (j.endsWith('@s.whatsapp.net')) return j.replace(/@.*/, '');
    if (j.endsWith('@lid')) {
      const p = (opts.lidToPhone?.() || {})[j.replace(/@.*/, '')];
      return p || null;
    }
    return null;
  };
  /** Prefer the phone-number JID for a 1:1 chat so the tools can show (and send to) a number. */
  const chatKey = (key) => {
    const jid = bare(key.remoteJid);
    if (jid.endsWith('@lid')) {
      const alt = bare(key.remoteJidAlt || '');
      if (alt.endsWith('@s.whatsapp.net')) return alt;
      const p = phoneOf(jid);
      if (p) return `${p}@s.whatsapp.net`;
    }
    return jid;
  };
  const isSelf = (jid) => {
    const n = bare(jid).replace(/@.*/, '');
    return (opts.selfIds?.() || []).some((s) => s && bare(s).replace(/@.*/, '') === n);
  };
  const skipChat = (jid) => !jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast');

  function contact(c) {
    if (!c?.id) return;
    const jid = bare(c.id);
    const phone = c.phoneNumber ? bare(c.phoneNumber).replace(/@.*/, '') : phoneOf(jid);
    try { q.contact.run(jid, c.name || c.verifiedName || null, c.notify || null, phone, Date.now()); } catch {}
    if (phone && jid.endsWith('@lid')) {
      try { q.contact.run(`${phone}@s.whatsapp.net`, c.name || c.verifiedName || null, c.notify || null, phone, Date.now()); } catch {}
    }
  }

  function record(msg) {
    try {
      if (!msg?.key?.remoteJid || !msg.message) return false;
      const chat = chatKey(msg.key);
      // The owner's self-chat is the Hermes command channel (already in Hermes' own session history).
      if (skipChat(chat) || isSelf(chat)) return false;
      const text = messageText(opts.getContent(msg));
      if (!text) return false;
      const isGroup = chat.endsWith('@g.us');
      const fromMe = !!msg.key.fromMe;
      const ts = num(msg.messageTimestamp) || Math.floor(Date.now() / 1000);
      const senderJid = fromMe ? 'me' : bare(msg.key.participantAlt || msg.key.participant || msg.key.remoteJidAlt || msg.key.remoteJid);
      const pushName = fromMe ? null : msg.pushName || null;
      q.msg.run(chat, String(msg.key.id || `${ts}`), ts, fromMe ? 1 : 0, senderJid, pushName, text.slice(0, MAX_TEXT));
      q.chat.run(chat, isGroup ? null : (fromMe ? null : pushName), isGroup ? 1 : 0, ts);
      if (pushName && senderJid !== 'me') contact({ id: senderJid, notify: pushName });
      if (num(q.count.get(chat)?.n) > PER_CHAT_LIMIT + 50) q.pruneChat.run(chat, chat, PER_CHAT_LIMIT);
      return true;
    } catch (err) {
      console.error(`[hermes-cloud] inbox record failed: ${err?.message || err}`);
      return false;
    }
  }

  function chats(list) {
    for (const c of list || []) {
      if (!c?.id) continue;
      const jid = chatKey({ remoteJid: c.id });
      if (skipChat(jid) || isSelf(jid)) continue;
      try { q.chat.run(jid, c.name || c.subject || null, jid.endsWith('@g.us') ? 1 : 0, num(c.conversationTimestamp) || null); } catch {}
    }
  }

  function prune() {
    try { q.pruneOld.run(Math.floor(Date.now() / 1000) - RETENTION_DAYS * 86400); } catch {}
  }
  prune();
  const timer = setInterval(prune, 3600_000);
  timer.unref?.();

  return {
    enabled: true,
    record,
    contacts: (list) => { for (const c of list || []) contact(c); },
    chats,
    groups: (list) => chats((list || []).map((g) => ({ id: g.id, subject: g.subject }))),
    history: ({ chats: hc, contacts: hct, messages } = {}) => {
      chats(hc);
      for (const c of hct || []) contact(c);
      let n = 0;
      for (const m of messages || []) if (record(m)) n += 1;
      return n;
    },
    close: () => { clearInterval(timer); try { db.close(); } catch {} },
  };
}

function noopInbox() {
  return { enabled: false, record: () => false, contacts: () => {}, chats: () => {}, groups: () => {}, history: () => 0, close: () => {} };
}

export function inboxPath(sessionDir) {
  return process.env.HERMES_CLOUD_WA_INBOX || path.join(path.dirname(path.resolve(sessionDir)), 'inbox.sqlite');
}
