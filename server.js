// ВОЛЖСКАЯ 57 — сервер приложения. Node.js + Express + SQLite (better-sqlite3).
// Единый API для всех интерфейсов, централизованная проверка доступа, сессии в SQLite.
'use strict';
const express = require('express');
const helmet = require('helmet');
const path = require('path');

const { db, logAction } = require('./db/database');
const U = require('./lib/util');
const sessions = require('./lib/sessions');

const app = express();
app.set('trust proxy', 1);

// ---------------------------------------------------------------- безопасность
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'"],
      'frame-src': ["'self'", 'https://www.openstreetmap.org'],
      'object-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'self'"],
      ...(process.env.NODE_ENV === 'production' ? { 'upgrade-insecure-requests': [] } : {})
    }
  },
  referrerPolicy: { policy: 'same-origin' },
  frameguard: { action: 'deny' },
  hsts: process.env.NODE_ENV === 'production' ? undefined : false
}));

app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

// CSRF-защита JSON API: cookie с SameSite=Lax + требование заголовка на изменяющих запросах.
// fetch добавляет этот заголовок всегда; кросс-доменная форма — не может.
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'XMLHttpRequest') {
    return res.status(403).json({ error: 'Запрос отклонён (CSRF-проверка)' });
  }
  next();
});

app.use(sessions.attach);

// API всегда отдаёт свежие данные (без кэширования)
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// ---------------------------------------------------------------- маршруты API
app.use('/api', require('./routes/public'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/client', require('./routes/client'));
app.use('/api/master', require('./routes/master'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/admin', require('./routes/admin2'));
app.use('/api/integrations', require('./routes/integrations'));

// ---------------------------------------------------------------- статика
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir, {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else if (process.env.NODE_ENV === 'production') res.setHeader('Cache-Control', 'public, max-age=3600');
  }
}));

// ---------------------------------------------------------------- ошибки и 404
app.use('/api', (req, res) => res.status(404).json({ error: 'Метод API не найден' }));
app.use((req, res) => res.status(404).sendFile(path.join(publicDir, '404.html')));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON в запросе' });
  if (err instanceof U.HttpError) {
    return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
  }
  console.error(err);
  if (req.path.startsWith('/api')) return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  res.status(500).send('Внутренняя ошибка сервера');
});

// ---------------------------------------------------------------- бутстрап администратора
function bootstrapAdmin() {
  const hasAdmin = db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
  const envPassword = process.env.ADMIN_PASSWORD;
  if (envPassword && process.env.ADMIN_RESET === 'true') {
    const admin = db.prepare("SELECT * FROM users WHERE role='admin' LIMIT 1").get();
    if (admin) {
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(U.hashPassword(envPassword), admin.id);
      sessions.destroyAllFor(admin.id);
      console.log('Пароль администратора сброшен из переменной окружения (ADMIN_RESET=true).');
    }
  }
  if (!hasAdmin) {
    if (!envPassword) {
      console.warn('ВНИМАНИЕ: администратор не создан. Задайте ADMIN_PASSWORD в переменных окружения или запустите npm run create-admin.');
      return;
    }
    const r = db.prepare("INSERT INTO users(role,phone,password_hash,name) VALUES('admin','admin',?,?)")
      .run(U.hashPassword(envPassword), 'Администратор');
    logAction(r.lastInsertRowid, 'admin', 'bootstrap_admin', 'user', r.lastInsertRowid, {}, 'server');
    console.log('Создан администратор (логин: admin, пароль из ADMIN_PASSWORD).');
  }
}
bootstrapAdmin();
sessions.purge && sessions.purge();

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => console.log(`ВОЛЖСКАЯ 57 запущен: http://localhost:${port} (${U.nowStamp()} MSK)`));
