// Создание или сброс администратора. Использование:
//   npm run create-admin -- --phone admin --password 'Пароль123' --name 'Администратор'
//   npm run create-admin -- --reset-password 'НовыйПароль123'   (сброс первого админа)
'use strict';
const { db, logAction } = require('../db/database');
const U = require('../lib/util');

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : null;
}

const resetPassword = arg('reset-password');
if (resetPassword) {
  const admin = db.prepare("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
  if (!admin) { console.error('Администратор не найден — сначала создайте его без --reset-password.'); process.exit(1); }
  if (resetPassword.length < 6) { console.error('Пароль должен быть не короче 6 символов'); process.exit(1); }
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(U.hashPassword(resetPassword), admin.id);
  require('../lib/sessions').destroyAllFor(admin.id);
  logAction(admin.id, 'admin', 'reset_password_cli', 'user', admin.id, {}, 'cli');
  console.log(`Пароль администратора (${admin.phone}) обновлён.`);
  process.exit(0);
}

const phone = (arg('phone') || 'admin').trim().toLowerCase();
const password = arg('password');
const name = arg('name') || 'Администратор';

if (!password || password.length < 6) {
  console.error('Укажите пароль: npm run create-admin -- --password "Пароль123"');
  process.exit(1);
}

const exists = db.prepare('SELECT id FROM users WHERE phone=?').get(phone);
if (exists) {
  console.error(`Пользователь с логином «${phone}» уже существует (id=${exists.id}). Для сброса пароля: npm run create-admin -- --reset-password "НовыйПароль"`);
  process.exit(1);
}

const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('admin',?,?,?)").run(phone, U.hashPassword(password), name);
logAction(r.lastInsertRowid, 'admin', 'create_admin_cli', 'user', r.lastInsertRowid, { phone }, 'cli');
console.log(`Администратор создан. Логин: ${phone}. Вход: /admin.html`);
