// ВОЛЖСКАЯ 57 — уведомления и отправка отчётов.
// Честный режим: пока провайдер не настроен, сообщения попадают в очередь
// со статусом 'no_provider'/'queued' и никуда не отправляются. Имитация запрещена.
'use strict';
const https = require('https');
const { db, getSettings, setSetting } = require('../db/database');

// Настроен ли канал (по сохранённым ключам)
function emailConfigured() {
  const s = getSettings();
  return Boolean(s.notify_email_enabled === '1' && s.notify_email_host && s.notify_email_port && s.notify_email_from && s.notify_email_to);
}
function telegramConfigured() {
  const s = getSettings();
  return Boolean(s.notify_telegram_enabled === '1' && s.notify_telegram_token && s.notify_telegram_chat);
}

function channelStatus() {
  return {
    email: { configured: emailConfigured(), provider: 'SMTP', fields: ['notify_email_host', 'notify_email_port', 'notify_email_user', 'notify_email_pass', 'notify_email_from', 'notify_email_to'] },
    telegram: { configured: telegramConfigured(), provider: 'Telegram Bot API', fields: ['notify_telegram_token', 'notify_telegram_chat'] }
  };
}

// Поставить событие в очередь (не отправляет само по себе)
function queue(channel, event, subject, body, relatedType = '', relatedId = '') {
  const configured = channel === 'email' ? emailConfigured() : channel === 'telegram' ? telegramConfigured() : false;
  db.prepare('INSERT INTO notifications(channel,event,subject,body,status,related_type,related_id) VALUES(?,?,?,?,?,?,?)')
    .run(channel, event, subject, body, configured ? 'queued' : 'no_provider', relatedType, String(relatedId));
}

function postJson(url, data) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = JSON.stringify(data);
    const req = https.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 15000 }, res => {
      let buf = '';
      res.on('data', d => { buf += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Тайм-аут запроса к провайдеру')));
    req.write(body); req.end();
  });
}

async function sendTelegram(token, chatId, text) {
  const r = await postJson(`https://api.telegram.org/bot${token}/sendMessage`, { chat_id: chatId, text, parse_mode: 'HTML' });
  if (r.status !== 200) throw new Error(`Telegram API: HTTP ${r.status}`);
  const j = JSON.parse(r.body);
  if (!j.ok) throw new Error('Telegram API: ' + (j.description || 'отказ'));
}

async function sendEmail(cfg, subject, text) {
  // Отправка через SMTP без внешних зависимостей не реализуема надёжно:
  // требуем установленный модуль nodemailer. Если его нет — честная ошибка.
  let nodemailer;
  try { nodemailer = require('nodemailer'); }
  catch { throw new Error('SMTP-модуль nodemailer не установлен. Выполните: npm install nodemailer'); }
  const transport = nodemailer.createTransport({
    host: cfg.host, port: Number(cfg.port) || 587,
    secure: Number(cfg.port) === 465,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined
  });
  await transport.sendMail({ from: cfg.from, to: cfg.to, subject, text });
}

// Попытка отправить всю очередь. Возвращает сводку. Ничего не выдаёт "успешно" без подтверждения провайдера.
async function drainQueue() {
  const s = getSettings();
  const rows = db.prepare("SELECT * FROM notifications WHERE status IN ('queued','no_provider') ORDER BY id").all();
  const summary = { sent: 0, failed: 0, no_provider: 0 };
  for (const n of rows) {
    try {
      if (n.channel === 'telegram') {
        if (!telegramConfigured()) {
          db.prepare("UPDATE notifications SET status='no_provider', error='Провайдер канала не настроен' WHERE id=?").run(n.id);
          summary.no_provider++; continue;
        }
        await sendTelegram(s.notify_telegram_token, s.notify_telegram_chat, `<b>${n.subject}</b>\n${n.body}`);
      } else if (n.channel === 'email') {
        if (!emailConfigured()) {
          db.prepare("UPDATE notifications SET status='no_provider', error='Провайдер канала не настроен' WHERE id=?").run(n.id);
          summary.no_provider++; continue;
        }
        await sendEmail({ host: s.notify_email_host, port: s.notify_email_port, user: s.notify_email_user, pass: s.notify_email_pass, from: s.notify_email_from, to: s.notify_email_to }, n.subject, n.body);
      } else {
        db.prepare("UPDATE notifications SET status='no_provider', error='Неизвестный канал' WHERE id=?").run(n.id);
        summary.no_provider++; continue;
      }
      db.prepare("UPDATE notifications SET status='sent', sent_at=datetime('now'), error='' WHERE id=?").run(n.id);
      summary.sent++;
    } catch (e) {
      db.prepare("UPDATE notifications SET status='failed', error=? WHERE id=?").run(String(e.message || e).slice(0, 500), n.id);
      summary.failed++;
    }
  }
  return summary;
}

// Тестовое сообщение канала — реальная попытка отправки, честный результат
async function testChannel(channel) {
  const s = getSettings();
  const subject = 'ВОЛЖСКАЯ 57 — тестовое уведомление';
  const text = `Тестовая отправка канала «${channel}». Время: ${new Date().toISOString()}`;
  if (channel === 'telegram') {
    if (!telegramConfigured()) return { ok: false, message: 'Канал не настроен: заполните токен бота и ID чата, затем включите канал.' };
    try { await sendTelegram(s.notify_telegram_token, s.notify_telegram_chat, subject + '\n' + text); return { ok: true, message: 'Telegram API подтвердил доставку.' }; }
    catch (e) { return { ok: false, message: 'Ошибка отправки: ' + (e.message || e) }; }
  }
  if (channel === 'email') {
    if (!emailConfigured()) return { ok: false, message: 'Канал не настроен: заполните SMTP-хост, порт, адрес отправителя и получателя.' };
    try { await sendEmail({ host: s.notify_email_host, port: s.notify_email_port, user: s.notify_email_user, pass: s.notify_email_pass, from: s.notify_email_from, to: s.notify_email_to }, subject, text); return { ok: true, message: 'SMTP-сервер принял сообщение.' }; }
    catch (e) { return { ok: false, message: 'Ошибка отправки: ' + (e.message || e) }; }
  }
  return { ok: false, message: 'Неизвестный канал' };
}

module.exports = { queue, drainQueue, testChannel, channelStatus, emailConfigured, telegramConfigured };
