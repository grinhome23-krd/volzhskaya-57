// ВОЛЖСКАЯ 57 — уведомления и отправка отчётов.
// Честный режим: пока провайдер не настроен, сообщения попадают в очередь
// со статусом 'no_provider' и никуда не отправляются. Имитация запрещена.
// Каналы клиентских уведомлений: SMS (SMS.ru / SMSC.ru) и мессенджер MAX (Bot API).
// Канал 'auto' сам выбирает доставку: MAX, если клиент его привязал, иначе SMS.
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
function smsConfigured() {
  const s = getSettings();
  return Boolean(s.notify_sms_enabled === '1' && s.notify_sms_api_key && s.notify_sms_provider);
}
function maxConfigured() {
  const s = getSettings();
  return Boolean(s.notify_max_enabled === '1' && s.notify_max_token);
}

function channelStatus() {
  const s = getSettings();
  return {
    email: { configured: emailConfigured(), provider: 'SMTP', fields: ['notify_email_host', 'notify_email_port', 'notify_email_user', 'notify_email_pass', 'notify_email_from', 'notify_email_to'] },
    telegram: { configured: telegramConfigured(), provider: 'Telegram Bot API', fields: ['notify_telegram_token', 'notify_telegram_chat'] },
    sms: { configured: smsConfigured(), provider: s.notify_sms_provider === 'smsc' ? 'SMSC.ru' : 'SMS.ru', fields: ['notify_sms_provider', 'notify_sms_api_key', 'notify_sms_sender', 'notify_sms_test_phone'] },
    max: { configured: maxConfigured(), provider: 'MAX Bot API', fields: ['notify_max_token', 'notify_max_test_user_id', 'notify_max_webhook_secret'] }
  };
}

// Поставить событие в очередь (не отправляет само по себе).
// target — { userId, phone } для адресных каналов ('auto'/'sms'/'max').
function queue(channel, event, subject, body, relatedType = '', relatedId = '', target = null) {
  const configured = channel === 'email' ? emailConfigured()
    : channel === 'telegram' ? telegramConfigured()
    : channel === 'sms' ? smsConfigured()
    : channel === 'max' ? maxConfigured()
    : channel === 'auto' ? (smsConfigured() || maxConfigured())
    : false;
  db.prepare('INSERT INTO notifications(channel,event,subject,body,status,related_type,related_id,target_user_id,target_phone) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(channel, event, subject, body, configured ? 'queued' : 'no_provider', relatedType, String(relatedId), target?.userId ?? null, target?.phone || '');
  return { configured };
}

function postJson(url, data, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = JSON.stringify(data);
    const req = https.request(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers }, timeout: 15000 }, res => {
      let buf = '';
      res.on('data', d => { buf += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Тайм-аут запроса к провайдеру')));
    req.write(body); req.end();
  });
}

function postForm(url, params) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = new URLSearchParams(params).toString();
    const req = https.request(u, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }, timeout: 15000 }, res => {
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

// SMS.ru: POST https://sms.ru/sms/send (api_id, to, msg, json=1); ответ: {status: OK, sms:{...:{status:OK}}}
// SMSC.ru: POST https://smsc.ru/api/send (login, psw, phones, mes, fmt=3); ответ: [{id, cnt}] или {error}
async function sendSMS(cfg, phone, text) {
  const to = String(phone).replace(/^\+/, ''); // провайдеры принимают 7XXXXXXXXXX
  let r;
  if (cfg.provider === 'smsc') {
    r = await postForm('https://smsc.ru/api/send', { login: cfg.login || '', psw: cfg.apiKey, phones: to, mes: text, fmt: 3, sender: cfg.sender || '' });
    const j = JSON.parse(r.body);
    if (r.status !== 200 || j.error || (Array.isArray(j) && j[0]?.error)) {
      throw new Error('SMSC.ru: ' + (j.error_code ? `код ${j.error_code}` : (j.error || (Array.isArray(j) && j[0]?.error) || `HTTP ${r.status}`)));
    }
  } else {
    r = await postForm('https://sms.ru/sms/send', { api_id: cfg.apiKey, to, msg: text, json: 1, from: cfg.sender || '' });
    const j = JSON.parse(r.body);
    const smsStatus = j?.sms?.[to]?.status;
    const failed = r.status !== 200 || j.status !== 'OK' || (smsStatus && smsStatus !== 'OK');
    if (failed) {
      const detail = (smsStatus && smsStatus !== 'OK') ? j.sms[to].status_text : (j.status_text || `HTTP ${r.status}`);
      throw new Error('SMS.ru: ' + detail);
    }
  }
}

// MAX Bot API: POST https://botapi.max.ru/messages?access_token=... {text, user_id}
async function sendMax(token, userId, text) {
  const r = await postJson(`https://botapi.max.ru/messages?access_token=${encodeURIComponent(token)}`, {
    text, user_id: Number(userId), notifications: true
  });
  if (r.status !== 200) throw new Error(`MAX API: HTTP ${r.status}`);
  const j = JSON.parse(r.body);
  if (j.code !== 'ok' && !j.message) throw new Error('MAX API: ' + (j.message?.error || j.error || 'отказ'));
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

// Адресат канала 'auto': пользователь (по id или телефону) → MAX, если привязан, иначе SMS.
function resolveAutoTarget(n) {
  const s = getSettings();
  let user = null;
  if (n.target_user_id) user = db.prepare('SELECT id, phone, max_user_id FROM users WHERE id=?').get(n.target_user_id);
  if (!user && n.target_phone) user = db.prepare('SELECT id, phone, max_user_id FROM users WHERE phone=?').get(n.target_phone);
  if (user && user.max_user_id && maxConfigured()) {
    return { channel: 'max', userId: user.max_user_id };
  }
  const phone = user?.phone || n.target_phone;
  if (phone && smsConfigured()) return { channel: 'sms', phone };
  if (user && user.max_user_id && !maxConfigured()) {
    return { channel: null, reason: 'Клиент привязал MAX, но бот MAX не настроен; SMS-шлюз тоже не настроен' };
  }
  return { channel: null, reason: phone ? 'Не настроен ни один канал доставки (SMS/MAX)' : 'Не найден адресат уведомления' };
}

// Попытка отправить всю очередь. Возвращает сводку. Ничего не выдаёт "успешно" без подтверждения провайдера.
async function drainQueue() {
  const s = getSettings();
  const rows = db.prepare("SELECT * FROM notifications WHERE status IN ('queued','no_provider') ORDER BY id").all();
  const summary = { sent: 0, failed: 0, no_provider: 0 };
  for (const n of rows) {
    try {
      if (n.channel === 'telegram') {
        if (!telegramConfigured()) throw Object.assign(new Error('Провайдер канала не настроен'), { noProvider: true });
        await sendTelegram(s.notify_telegram_token, s.notify_telegram_chat, `<b>${n.subject}</b>\n${n.body}`);
      } else if (n.channel === 'email') {
        if (!emailConfigured()) throw Object.assign(new Error('Провайдер канала не настроен'), { noProvider: true });
        await sendEmail({ host: s.notify_email_host, port: s.notify_email_port, user: s.notify_email_user, pass: s.notify_email_pass, from: s.notify_email_from, to: s.notify_email_to }, n.subject, n.body);
      } else if (n.channel === 'sms') {
        if (!smsConfigured()) throw Object.assign(new Error('SMS-шлюз не настроен'), { noProvider: true });
        const phone = n.target_phone || (n.target_user_id ? db.prepare('SELECT phone FROM users WHERE id=?').get(n.target_user_id)?.phone : '');
        if (!phone) throw new Error('Не найден номер телефона получателя');
        await sendSMS({ provider: s.notify_sms_provider, apiKey: s.notify_sms_api_key, sender: s.notify_sms_sender, login: s.notify_sms_login }, phone, `${n.subject}\n${n.body}`);
      } else if (n.channel === 'max') {
        if (!maxConfigured()) throw Object.assign(new Error('Бот MAX не настроен'), { noProvider: true });
        const uid = n.target_user_id ? db.prepare('SELECT max_user_id FROM users WHERE id=?').get(n.target_user_id)?.max_user_id : '';
        if (!uid) throw new Error('У получателя не привязан MAX');
        await sendMax(s.notify_max_token, uid, `<b>${n.subject}</b>\n${n.body}`);
      } else if (n.channel === 'auto') {
        const t = resolveAutoTarget(n);
        if (!t.channel) throw Object.assign(new Error(t.reason), { noProvider: true });
        if (t.channel === 'max') await sendMax(s.notify_max_token, t.userId, `${n.subject}\n${n.body}`);
        else await sendSMS({ provider: s.notify_sms_provider, apiKey: s.notify_sms_api_key, sender: s.notify_sms_sender, login: s.notify_sms_login }, t.phone, `${n.subject}\n${n.body}`);
      } else {
        throw Object.assign(new Error('Неизвестный канал'), { noProvider: true });
      }
      db.prepare("UPDATE notifications SET status='sent', sent_at=datetime('now'), error='' WHERE id=?").run(n.id);
      summary.sent++;
    } catch (e) {
      const noProvider = e?.noProvider;
      db.prepare("UPDATE notifications SET status=?, error=? WHERE id=?")
        .run(noProvider ? 'no_provider' : 'failed', String(e.message || e).slice(0, 500), n.id);
      summary[noProvider ? 'no_provider' : 'failed']++;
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
  if (channel === 'sms') {
    if (!smsConfigured()) return { ok: false, message: 'SMS-шлюз не настроен: выберите провайдера, укажите API-ключ и включите канал.' };
    const phone = s.notify_sms_test_phone;
    if (!phone) return { ok: false, message: 'Укажите телефон для тестовой отправки (notify_sms_test_phone).' };
    try { await sendSMS({ provider: s.notify_sms_provider, apiKey: s.notify_sms_api_key, sender: s.notify_sms_sender, login: s.notify_sms_login }, phone, `${subject}\n${text}`); return { ok: true, message: `SMS на ${UfmtPhone(phone)} отправлен через шлюз.` }; }
    catch (e) { return { ok: false, message: 'Ошибка отправки: ' + (e.message || e) }; }
  }
  if (channel === 'max') {
    if (!maxConfigured()) return { ok: false, message: 'Бот MAX не настроен: укажите токен бота и включите канал.' };
    const uid = s.notify_max_test_user_id;
    if (!uid) return { ok: false, message: 'Укажите ID пользователя MAX для тестовой отправки (notify_max_test_user_id).' };
    try { await sendMax(s.notify_max_token, uid, `${subject}\n${text}`); return { ok: true, message: 'MAX API принял сообщение.' }; }
    catch (e) { return { ok: false, message: 'Ошибка отправки: ' + (e.message || e) }; }
  }
  return { ok: false, message: 'Неизвестный канал' };
}

// Доставка одноразового кода (вход по SMS). Коды идут всегда по SMS — это единственный
// канал, достигающий любого телефона. Возвращает честный результат.
async function sendAuthCode(phone, code) {
  const s = getSettings();
  const text = `Код для входа в ВОЛЖСКАЯ 57: ${code}. Никому его не сообщайте.`;
  if (!smsConfigured()) return { ok: false, reason: 'no_provider' };
  try {
    await sendSMS({ provider: s.notify_sms_provider, apiKey: s.notify_sms_api_key, sender: s.notify_sms_sender, login: s.notify_sms_login }, phone, text);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'send_failed', message: String(e.message || e) };
  }
}

function UfmtPhone(d) { // локально, чтобы не тянуть util (нет цикла зависимостей)
  const m = /^7(\d{3})(\d{3})(\d{2})(\d{2})$/.exec(String(d || '').replace(/\D/g, ''));
  return m ? `+7 (${m[1]}) ${m[2]}-${m[3]}-${m[4]}` : (d || '');
}

module.exports = { queue, drainQueue, testChannel, channelStatus, emailConfigured, telegramConfigured, smsConfigured, maxConfigured, sendAuthCode, sendSMS, sendMax };
