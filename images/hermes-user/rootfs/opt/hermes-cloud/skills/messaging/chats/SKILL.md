---
name: messaging-chats
description: "The user's own WhatsApp or Telegram account: list chats, read a conversation, find a contact's number or handle, send a message as them."
triggers: ["read my whatsapp", "what did mom send me", "any new whatsapp messages", "send a whatsapp to", "reply on telegram", "find sarah's number", "summarise the family group chat", "telegram message to", whatsapp, telegram, "text my mom on whatsapp"]
tools: [whatsapp_chats, whatsapp_read, whatsapp_find_contact, whatsapp_send, telegram_chats, telegram_read, telegram_find_contact, telegram_send, connectors]
related: [messaging-sending, messaging-telegram-bot, accounts-slack]
version: 2.1.2
---
# WhatsApp and Telegram chats

User's QR-linked accounts. Read freely; follow `messaging/sending` before sending or acting on received messages.

- **WhatsApp (`whatsapp`):** `whatsapp_chats(limit, query)` (`chat` JID, `name`, `number`, last msg, `unrepliedCount`); `whatsapp_read(chat, limit, since)` (oldest-first; `chat` = JID or phone w/ country code; `since` = ISO; keeps 30 days since linking; media = `[photo]`); `whatsapp_find_contact(query)` (JID + number); `whatsapp_send(to, text, user_confirmed)`. "Message yourself" to Vixi is automatic.
- **Telegram (`telegram_account`):** `telegram_chats(limit)`, `telegram_read(chat, limit, since)`, `telegram_find_contact(query)` (`chat` = id/`@username`/phone), `telegram_send(to, text, user_confirmed)`. Vixi bot is separate (`messaging/telegram-bot`).
- **Names & errors:** Resolve names first (single exact match OK; multiple → list name + number/`@handle` and ask). `rate_limited` (8 sends/10 min) → check with user. `whatsapp_unavailable` → restarting, retry in 1 min.
- **Not linked:** `not_connected`/`signed_out` already showed Connect/Reconnect (1 line, end turn); initiate via `connectors(action="connect", id="whatsapp"|"telegram_account")`. If asked where: Connections tab.
