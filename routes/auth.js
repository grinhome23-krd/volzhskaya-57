// ВОЛЖСКАЯ 57 — регистрация и вход (клиент / мастер / админ), профиль.
'use strict';
const express = require('express');
const { db, logAction } = require('../db/database');
const sessions = require('../lib/sessions');
const U = require('../lib/util');

const router = express.Router();

// Регистрация клиента: идентификатор — номер телефона. SMS-провайдер не подключён,
// поэтому используется пароль (имитация SMS запрещена ТЗ).
router.post('/register', U.wrap((req, res) => {
  const b = req.body || {};
  const phone = U.normPhone(b.phone);
  const name = U.clean(b.name, 80);
  const password = String(b.password || '');
  if (!name || name.length < 2) throw U.err(400, 'Укажите имя (минимум 2 символа)');
  if (!phone) throw U.err(400, 'Укажите корректный номер телефона: +7 (XXX) XXX-XX-XX');
  if (password.length < 6) throw U.err(400, 'Пароль должен быть не короче 6 символов');
  const exists = db.prepare('SELECT id FROM users WHERE phone=?').get(phone);
  if (exists) throw U.err(409, 'Пользователь с таким телефоном уже зарегистрирован. Войдите в кабинет.');
  const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('client',?,?,?)")
    .run(phone, U.hashPassword(password), name);
  logAction(r.lastInsertRowid, 'client', 'register', 'user', r.lastInsertRowid, { phone }, req.ip);
  const token = sessions.create(r.lastInsertRowid, req.ip);
  sessions.setCookie(res, token);
  res.status(201).json({ user: { id: r.lastInsertRowid, role: 'client', name, phone } });
}));

// Вход для всех ролей по телефону и паролю
router.post('/login', U.wrap((req, res) => {
  const b = req.body || {};
  const key = `login:${req.ip}:${String(b.phone || '').slice(0, 20)}`;
  U.rateLimit(key);
  const rawPhone = String(b.phone || '').trim().toLowerCase();
  const password = String(b.password || '');
  const normPhone = U.normPhone(rawPhone);
  const user = db.prepare('SELECT * FROM users WHERE phone=?').get(rawPhone)
    || (normPhone ? db.prepare('SELECT * FROM users WHERE phone=?').get(normPhone) : null);
  if (!user || !U.verifyPassword(password, user.password_hash)) {
    U.registerFail(key);
    throw U.err(401, 'Неверный телефон или пароль');
  }
  if (!user.is_active) {
    U.registerFail(key);
    throw U.err(403, 'Учётная запись заблокирована. Обратитесь к администратору.');
  }
  U.registerSuccess(key);
  const token = sessions.create(user.id, req.ip);
  sessions.setCookie(res, token);
  logAction(user.id, user.role, 'login', 'user', user.id, {}, req.ip);
  res.json({ user: { id: user.id, role: user.role, name: user.name, phone: user.phone } });
}));

router.post('/logout', U.wrap((req, res) => {
  sessions.destroy(req.sessionToken);
  sessions.clearCookie(res);
  res.json({ ok: true });
}));

router.get('/me', U.wrap((req, res) => {
  res.json({ user: req.user });
}));

// Смена пароля (любая роль, требует текущий пароль)
router.post('/change-password', sessions.requireRole(), U.wrap((req, res) => {
  const { current, next } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  if (!U.verifyPassword(String(current || ''), user.password_hash)) throw U.err(400, 'Текущий пароль неверен');
  if (String(next || '').length < 6) throw U.err(400, 'Новый пароль должен быть не короче 6 символов');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(U.hashPassword(String(next)), user.id);
  logAction(user.id, user.role, 'change_password', 'user', user.id, {}, req.ip);
  res.json({ ok: true });
}));

// Клиент может изменить своё имя
router.patch('/profile', sessions.requireRole('client'), U.wrap((req, res) => {
  const name = U.clean(req.body?.name, 80);
  if (name.length < 2) throw U.err(400, 'Укажите имя (минимум 2 символа)');
  db.prepare('UPDATE users SET name=? WHERE id=?').run(name, req.user.id);
  logAction(req.user.id, 'client', 'update_profile', 'user', req.user.id, { name }, req.ip);
  res.json({ ok: true, name });
}));

// ------------------------------------------------------------- Вход по SMS-коду
// Одноразовый код: 6 цифр, 5 минут, хранится только хэш. Доставка — SMS (единственный
// канал, достигающий любого телефона). Пока SMS-шлюз не настроен, в development
// код возвращается в ответе (честная пометка dev_code), в production — ошибка 503.
const CODE_TTL_MIN = 5;
const sha256 = s => require('crypto').createHash('sha256').update(String(s)).digest('hex');

// Лимит ЗАПРОСОВ кода: не более 5 за 15 минут на IP+телефон, успех счётчик НЕ сбрасывает
// (каждый код — расход SMS; в отличие от проверки пароля, «успех» не обнуляет окно).
const codeRequests = new Map();
function codeRequestRate(ip, phone) {
  const key = `${ip}|${phone}`;
  const now = Date.now();
  const rec = codeRequests.get(key);
  if (rec && now - rec.start < 15 * 60 * 1000) {
    if (rec.count >= 5) throw U.err(429, 'Слишком много запросов кода. Повторите через 15 минут.');
    rec.count++;
  } else {
    codeRequests.set(key, { start: now, count: 1 });
  }
}

function issueCode(phone, purpose, userId, ttlMin) {
  db.prepare('DELETE FROM auth_codes WHERE purpose=? AND phone=?').run(purpose, phone); // один активный код
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  db.prepare(`INSERT INTO auth_codes(phone, code_hash, purpose, user_id, expires_at)
    VALUES(?,?,?,?,datetime('now', ?))`)
    .run(phone, sha256(code + '|' + (process.env.SESSION_SECRET || 'v57')), purpose, userId ?? null, `+${ttlMin || CODE_TTL_MIN} minutes`);
  return code;
}

router.post('/request-code', U.wrap(async (req, res) => {
  const phone = U.normPhone(req.body?.phone);
  if (!phone) throw U.err(400, 'Укажите корректный номер телефона: +7 (XXX) XXX-XX-XX');
  codeRequestRate(req.ip, phone);
  const user = db.prepare('SELECT id, role FROM users WHERE phone=?').get(phone);
  const code = issueCode(phone, 'login', user?.id ?? null);
  const r = await notify.sendAuthCode(phone, code);
  if (r.ok) {
    logAction(user?.id ?? null, user?.role || 'guest', 'request_code', 'user', phone, { via: 'sms' }, req.ip);
    return res.json({ ok: true, sent: true, message: 'Код отправлен по SMS на ' + U.fmtPhone(phone) });
  }
  if (process.env.NODE_ENV === 'production') {
    throw U.err(503, 'SMS-шлюз не настроен, отправка кода невозможна. Войдите по паролю или обратитесь к администратору.');
  }
  // development без настроенного шлюза: код возвращается явно с пометкой (не имитация SMS)
  logAction(user?.id ?? null, user?.role || 'guest', 'request_code', 'user', phone, { via: 'dev' }, req.ip);
  res.json({ ok: true, sent: false, dev_code: code, message: 'SMS-шлюз не настроен (development): код показан на экране' });
}));

router.post('/login-code', U.wrap((req, res) => {
  const b = req.body || {};
  const phone = U.normPhone(b.phone);
  const code = String(b.code || '').replace(/\D/g, '');
  if (!phone) throw U.err(400, 'Некорректный телефон');
  if (code.length !== 6) throw U.err(400, 'Код состоит из 6 цифр');
  const key = `codecheck:${req.ip}:${phone}`;
  U.rateLimit(key);
  const row = db.prepare(`SELECT * FROM auth_codes WHERE phone=? AND purpose='login' AND expires_at > datetime('now') ORDER BY id DESC LIMIT 1`).get(phone);
  if (!row || row.attempts >= 5) {
    U.registerFail(key);
    throw U.err(401, 'Код не найден или истёк. Запросите новый код.');
  }
  if (sha256(code + '|' + (process.env.SESSION_SECRET || 'v57')) !== row.code_hash) {
    db.prepare('UPDATE auth_codes SET attempts=attempts+1 WHERE id=?').run(row.id);
    U.registerFail(key);
    throw U.err(401, 'Неверный код');
  }
  db.prepare('DELETE FROM auth_codes WHERE id=?').run(row.id);
  U.registerSuccess(key);

  let user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  let created = false;
  if (!user) {
    // новый телефон — автоматически создаём клиентский кабинет (мастер/админ создаются явно)
    const name = U.clean(b.name, 80) || ('Клиент ' + U.fmtPhone(phone));
    const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('client',?,?,?)")
      .run(phone, U.hashPassword(require('crypto').randomBytes(24).toString('hex')), name);
    user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
    created = true;
    logAction(user.id, 'client', 'register_by_code', 'user', user.id, { phone }, req.ip);
  }
  if (!user.is_active) throw U.err(403, 'Учётная запись заблокирована. Обратитесь к администратору.');
  const token = sessions.create(user.id, req.ip);
  sessions.setCookie(res, token);
  logAction(user.id, user.role, created ? 'login_code_created' : 'login_code', 'user', user.id, {}, req.ip);
  res.status(created ? 201 : 200).json({ user: { id: user.id, role: user.role, name: user.name, phone: user.phone }, created });
}));

// ------------------------------------------------------------- Вход через российские сервисы (OAuth)
const oauth = require('../lib/oauth');
const crypto = require('crypto');
const notify = require('../lib/notify');
const OAuthCookie = 'v57_oauth_state';

// список провайдеров для интерфейса (кнопки показываются только для настроенных)
router.get('/oauth/providers', U.wrap((req, res) => {
  res.json({ providers: oauth.providerList(process.env) });
}));

router.get('/oauth/:provider/start', U.wrap((req, res) => {
  const code = String(req.params.provider);
  const p = oauth.get(code);
  if (!p) throw U.err(404, 'Неизвестный провайдер входа');
  if (!oauth.isConfigured(code)) {
    throw U.err(503, `Вход через «${p.name}» не настроен: задайте переменные окружения ${p.envPrefix}_CLIENT_ID и ${p.envPrefix}_CLIENT_SECRET.`);
  }
  const state = crypto.randomBytes(16).toString('hex');
  res.setHeader('Set-Cookie', `${OAuthCookie}=${state}:${code}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600`);
  res.redirect(302, oauth.buildAuthUrl(code, process.env, state));
}));

router.get('/oauth/:provider/callback', U.wrap(async (req, res) => {
  const code = String(req.params.provider);
  const p = oauth.get(code);
  const fail = msg => res.redirect(302, `/client.html?oauth=error&message=${encodeURIComponent(msg)}`);
  if (!p) return fail('Неизвестный провайдер входа');
  const stateCookie = String(req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(OAuthCookie + '='));
  const [state, cookieProvider] = stateCookie ? stateCookie.slice(OAuthCookie.length + 1).split(':') : ['', ''];
  res.setHeader('Set-Cookie', `${OAuthCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  if (cookieProvider !== code || !state || !req.query.state || String(req.query.state) !== state) {
    return fail('Проверка состояния (state) не пройдена — повторите вход');
  }
  if (!oauth.isConfigured(code)) return fail(`Вход через «${p.name}» не настроен`);
  let info;
  try {
    info = await p.exchange(process.env, String(req.query.code || ''), oauth.redirectUri(code));
  } catch (e) {
    logAction(null, 'guest', 'oauth_exchange_failed', 'user', code, { error: String(e.message || e).slice(0, 200) }, req.ip);
    return fail('Провайдер не подтвердил вход: ' + (e.message || e));
  }
  const phone = U.normPhone(info.phone);
  if (!phone) {
    return fail(`${p.name} не передал номер телефона (нужен доступ к номеру). Войдите по SMS-коду.`);
  }
  // существующий аккаунт по телефону → вход и привязка провайдера;
  // иначе — поиск ранее привязанного аккаунта; иначе — создание клиента
  let user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  if (user) {
    if (!user.oauth_provider) {
      db.prepare('UPDATE users SET oauth_provider=?, oauth_id=? WHERE id=?').run(code, info.providerId || '', user.id);
    }
  } else {
    user = db.prepare('SELECT * FROM users WHERE oauth_provider=? AND oauth_id=?').get(code, info.providerId || '');
    if (!user) {
      const name = U.clean(info.name, 80) || ('Клиент ' + U.fmtPhone(phone));
      const r = db.prepare("INSERT INTO users(role,phone,password_hash,name,oauth_provider,oauth_id) VALUES('client',?,?,'','',?)")
        .run(phone, U.hashPassword(crypto.randomBytes(24).toString('hex')), name, code, info.providerId || '');
      user = db.prepare('SELECT * FROM users WHERE id=?').get(r.lastInsertRowid);
      logAction(user.id, 'client', 'register_oauth', 'user', user.id, { phone, provider: code }, req.ip);
    }
  }
  if (!user.is_active) return fail('Учётная запись заблокирована. Обратитесь к администратору.');
  const token = sessions.create(user.id, req.ip);
  sessions.setCookie(res, token);
  logAction(user.id, user.role, 'login_oauth', 'user', user.id, { provider: code }, req.ip);
  res.redirect(302, '/client.html?oauth=ok');
}));

module.exports = router;
