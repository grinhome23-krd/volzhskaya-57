// ВОЛЖСКАЯ 57 — интеграции: вебхук мессенджера MAX (Bot API).
// Клиент в кабинете получает код привязки и отправляет его боту MAX (/start КОД);
// бот-вебхук (URL задаётся в настройках бота, секрет — в пути) находит код
// и сохраняет ID пользователя MAX в его аккаунте. После этого уведомления
// по заказам уходят в MAX; если MAX не привязан — SMS на номер телефона.
// Секрет в пути обязателен: без совпадения — 404 (вебхук не выдаёт информацию).
'use strict';
const express = require('express');
const { db, getSettings, logAction } = require('../db/database');
const notify = require('../lib/notify');
const U = require('../lib/util');

const router = express.Router();

function extractMessage(body) {
  // MAX Bot API: { update_type: 'message_created'|'bot_started', payload: { message: { sender: { user_id }, text } } }
  const payload = body?.payload || body?.update?.payload || body || {};
  const message = payload.message || payload;
  const senderId = message?.sender?.user_id ?? message?.sender?.id ?? message?.from?.user_id;
  const text = String(message?.text ?? message?.body ?? '');
  return { senderId, text };
}

router.post('/max/:secret/webhook', U.wrap(async (req, res) => {
  const s = getSettings();
  const secret = s.notify_max_webhook_secret;
  if (!secret || secret.length < 16 || req.params.secret !== secret) {
    return res.status(404).json({ error: 'Not found' });
  }
  const { senderId, text } = extractMessage(req.body);
  if (!senderId) return res.json({ ok: true, ignored: 'нет отправителя' });
  const m = /(?:^|\/start\s+)([A-Z0-9]{4,12})\b/i.exec(text.trim()) || /^([A-Z0-9]{4,12})$/i.exec(text.trim());
  const code = m ? m[1].toUpperCase() : '';
  if (!code) {
    if (notify.maxConfigured()) {
      await notify.sendMax(s.notify_max_token, senderId, 'Отправьте код привязки из кабинета ВОЛЖСКАЯ 57 командой: /start КОД');
    }
    return res.json({ ok: true, ignored: 'нет кода в сообщении' });
  }
  const row = db.prepare(`SELECT * FROM auth_codes WHERE code_hash=? AND purpose='max_link' AND user_id IS NOT NULL AND expires_at > datetime('now') ORDER BY id DESC LIMIT 1`)
    .get(shaCode(code));
  if (!row) {
    return res.json({ ok: true, ignored: 'код не найден или истёк' });
  }
  db.prepare('DELETE FROM auth_codes WHERE id=?').run(row.id);
  const user = db.prepare('SELECT id, name, phone FROM users WHERE id=?').get(row.user_id);
  if (!user) return res.json({ ok: true, ignored: 'пользователь не найден' });
  db.prepare('UPDATE users SET max_user_id=? WHERE id=?').run(String(senderId), user.id);
  logAction(user.id, 'client', 'max_linked', 'user', user.id, { max_user_id: String(senderId) }, req.ip);
  if (notify.maxConfigured()) {
    try {
      await notify.sendMax(s.notify_max_token, senderId, `Готово, ${user.name}! Номер ${U.fmtPhone(user.phone)} привязан — уведомления о заказах будут приходить сюда.`);
    } catch { /* уведомление о привязке не критично */ }
  }
  res.json({ ok: true });
}));

function shaCode(code) {
  return require('crypto').createHash('sha256').update(String(code) + '|' + (process.env.SESSION_SECRET || 'v57')).digest('hex');
}

module.exports = router;
