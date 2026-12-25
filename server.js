const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const app = express();
const TZ = process.env.TZ_TIMEZONE || 'Europe/Moscow';
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const todayStr = () => dateFmt.format(new Date());
const nowMinutes = () => {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const h = Number(p.find(x => x.type === 'hour').value), m = Number(p.find(x => x.type === 'minute').value);
  return h * 60 + m;
};
const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toTime = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const MAX_DATE = () => {
  const d = new Date(); d.setDate(d.getDate() + 90);
  return dateFmt.format(d);
};

// ---------- База данных ----------
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'volzhskaya57.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '',
  price INTEGER NOT NULL, duration INTEGER NOT NULL DEFAULT 30, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT NOT NULL,
  vehicle TEXT DEFAULT '', service_id INTEGER NOT NULL, booking_date TEXT NOT NULL,
  booking_time TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', comment TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(service_id) REFERENCES services(id)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
db.exec('CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(booking_date)');
db.exec('CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status)');

const count = db.prepare('SELECT COUNT(*) n FROM services').get().n;
if (!count) {
  const insert = db.prepare('INSERT INTO services(name,description,price,duration) VALUES(?,?,?,?)');
  [
    ['Снятие/установка колеса', 'За 1 колесо', 300, 15],
    ['Балансировка колеса', 'За 1 колесо, без расходников', 350, 20],
    ['Шиномонтаж R13–R14', '4 колеса: снятие, монтаж, балансировка', 2200, 60],
    ['Шиномонтаж R15–R16', '4 колеса: снятие, монтаж, балансировка', 2600, 70],
    ['Шиномонтаж R17–R18', '4 колеса: снятие, монтаж, балансировка', 3200, 80],
    ['Ремонт прокола', 'Жгут или заплатка по результату осмотра', 500, 30],
    ['Ремонт шины (жгут)', 'Быстрый ремонт прокола без разбортировки', 800, 25],
    ['Доп. услуги', 'Пакеты, приспуски, утилизация и прочее', 300, 15]
  ].forEach(x => insert.run(...x));
}
const defaults = { shop_name: 'ВОЛЖСКАЯ 57', address: 'Краснодар, ул. Волжская, 57', phone: '', opening: '09:00', closing: '21:00' };
const putSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
Object.entries(defaults).forEach(([k, v]) => putSetting.run(k, v));

// ---------- Приложение ----------
app.set('trust proxy', 1);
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
      'object-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'self'"],
      'upgrade-insecure-requests': []
    }
  },
  referrerPolicy: { policy: 'same-origin' },
  frameguard: { action: 'deny' }
}));
app.use(express.json({ limit: '16kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(session({
  name: 'v57.sid',
  secret: process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? (() => { throw new Error('SESSION_SECRET обязателен в production'); })() : 'local-development-only-secret-change-me'),
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));

const getSettings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(x => [x.key, x.value]));
const isAdmin = (req, res, next) => req.session && req.session.admin ? next() : res.status(401).json({ error: 'Требуется вход администратора' });
const validDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= todayStr() && s <= MAX_DATE();
const validTime = s => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const validTimeAny = s => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const validPhone = s => { const d = String(s).replace(/\D/g, ''); return d.length >= 10 && d.length <= 15; };
const clean = (s, max = 120) => String(s ?? '').trim().slice(0, max);

// Простой rate-limit для входа: не более 5 попыток за 15 минут с одного IP
const loginAttempts = new Map();
function rateLimitLogin(req, res, next) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (rec && now - rec.start < 15 * 60 * 1000 && rec.count >= 5) {
    return res.status(429).json({ error: 'Слишком много попыток входа. Повторите через 15 минут.' });
  }
  req._rl = { ip };
  next();
}
function registerFail(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.start >= 15 * 60 * 1000) loginAttempts.set(ip, { start: now, count: 1 });
  else rec.count += 1;
}

// ---------- Публичное API ----------
app.get('/api/public', (req, res) => {
  res.json({ settings: getSettings(), services: db.prepare('SELECT id,name,description,price,duration FROM services WHERE active=1 ORDER BY price').all() });
});

app.get('/api/slots', (req, res) => {
  const { date, serviceId } = req.query;
  if (!validDate(date)) return res.status(400).json({ error: 'Некорректная дата' });
  const service = db.prepare('SELECT duration FROM services WHERE id=? AND active=1').get(Number(serviceId));
  if (!service) return res.status(400).json({ error: 'Услуга не найдена' });
  const settings = getSettings(), start = settings.opening || '09:00', end = settings.closing || '21:00';
  const booked = db.prepare(`
    SELECT b.booking_time, s.duration FROM bookings b JOIN services s ON s.id=b.service_id
    WHERE b.booking_date=? AND b.status!='cancelled'`).all(date);
  const isToday = date === todayStr();
  const nowMin = nowMinutes();
  const slots = [];
  for (let m = toMin(start); m + service.duration <= toMin(end); m += 30) {
    if (isToday && m < nowMin + 30) continue; // на сегодня не даём записаться меньше чем за 30 минут
    const t = toTime(m);
    const busy = booked.some(b => {
      const os = toMin(b.booking_time), oe = os + (b.duration || 30);
      return m < oe && os < m + service.duration;
    });
    if (!busy) slots.push(t);
  }
  res.json({ slots });
});

app.post('/api/bookings', (req, res) => {
  const { customerName, phone, vehicle = '', serviceId, date, time, comment = '' } = req.body || {};
  const name = clean(customerName, 80), tel = clean(phone, 20), car = clean(vehicle, 60), note = clean(comment, 500);
  if (!name || !tel || !validPhone(tel) || !validDate(date) || !validTime(time)) {
    return res.status(400).json({ error: 'Проверьте имя, телефон, дату и время' });
  }
  const service = db.prepare('SELECT id,duration FROM services WHERE id=? AND active=1').get(Number(serviceId));
  if (!service) return res.status(400).json({ error: 'Услуга недоступна' });
  const settings = getSettings();
  if (toMin(time) < toMin(settings.opening || '09:00') || toMin(time) + service.duration > toMin(settings.closing || '21:00')) {
    return res.status(400).json({ error: 'Время вне графика работы' });
  }
  if (date === todayStr() && toMin(time) < nowMinutes() + 30) {
    return res.status(400).json({ error: 'На сегодня осталось слишком мало времени. Выберите более позднее время или завтра.' });
  }
  const insert = db.transaction(() => {
    const requestedStart = toMin(time), requestedEnd = requestedStart + service.duration;
    const existing = db.prepare(`
      SELECT b.booking_time, s.duration FROM bookings b JOIN services s ON s.id=b.service_id
      WHERE b.booking_date=? AND b.status!='cancelled'`).all(date);
    const conflict = existing.some(row => {
      const otherStart = toMin(row.booking_time), otherEnd = otherStart + (row.duration || 30);
      return requestedStart < otherEnd && otherStart < requestedEnd;
    });
    if (conflict) throw new Error('Это время пересекается с другой записью. Выберите другое.');
    return db.prepare(`INSERT INTO bookings(customer_name,phone,vehicle,service_id,booking_date,booking_time,comment)
      VALUES(?,?,?,?,?,?,?)`).run(name, tel, car, service.id, date, time, note).lastInsertRowid;
  });
  try {
    const id = insert();
    res.status(201).json({ ok: true, id, message: 'Заявка принята. Мы свяжемся с вами для подтверждения.' });
  } catch (e) {
    res.status(409).json({ error: e.message || 'Не удалось создать запись' });
  }
});

// ---------- Админ: вход/выход ----------
app.post('/api/admin/login', rateLimitLogin, (req, res) => {
  const password = String(req.body?.password || '');
  if (password && process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
    req.session.admin = true;
    loginAttempts.delete(req._rl.ip);
    return res.json({ ok: true });
  }
  registerFail(req._rl.ip);
  res.status(401).json({ error: 'Неверный пароль' });
});
app.post('/api/admin/logout', (req, res) => { req.session.destroy(() => res.json({ ok: true })); });
app.get('/api/admin/me', (req, res) => res.json({ authenticated: !!(req.session && req.session.admin) }));

// ---------- Админ: статистика ----------
app.get('/api/admin/stats', isAdmin, (req, res) => {
  const today = todayStr();
  const month = today.slice(0, 7);
  const s = {
    today: db.prepare("SELECT COUNT(*) n FROM bookings WHERE booking_date=? AND status!='cancelled'").get(today).n,
    todayNew: db.prepare("SELECT COUNT(*) n FROM bookings WHERE booking_date=? AND status='new'").get(today).n,
    monthCount: db.prepare("SELECT COUNT(*) n FROM bookings WHERE booking_date LIKE ? || '%' AND status!='cancelled'").get(month).n,
    monthRevenue: db.prepare("SELECT COALESCE(SUM(s.price),0) v FROM bookings b JOIN services s ON s.id=b.service_id WHERE b.booking_date LIKE ? || '%' AND b.status='completed'").get(month).v,
    inProgress: db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='in_progress'").get().n,
    awaiting: db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='new'").get().n,
    completed: db.prepare("SELECT COUNT(*) n FROM bookings WHERE status='completed'").get().n
  };
  const completedMonth = db.prepare("SELECT COUNT(*) n FROM bookings WHERE booking_date LIKE ? || '%' AND status='completed'").get(month).n;
  s.avgCheck = completedMonth ? Math.round(s.monthRevenue / completedMonth) : 0;
  const daily = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = dateFmt.format(d);
    daily.push({ date: ds, count: db.prepare("SELECT COUNT(*) n FROM bookings WHERE booking_date=? AND status!='cancelled'").get(ds).n });
  }
  s.daily = daily;
  const since = new Date(); since.setDate(since.getDate() - 30);
  const sinceStr = dateFmt.format(since);
  const pop = db.prepare(`
    SELECT s.name, COUNT(*) n FROM bookings b JOIN services s ON s.id=b.service_id
    WHERE b.booking_date>=? AND b.status!='cancelled' GROUP BY s.name ORDER BY n DESC LIMIT 6`).all(sinceStr);
  const total = pop.reduce((a, x) => a + x.n, 0);
  s.popular = pop.map(x => ({ name: x.name, count: x.n, pct: total ? Math.round(x.n / total * 100) : 0 }));
  res.json(s);
});

// ---------- Админ: заявки ----------
app.get('/api/admin/bookings', isAdmin, (req, res) => {
  const { date, status } = req.query;
  let sql = 'SELECT b.*, s.name service_name, s.price service_price FROM bookings b JOIN services s ON s.id=b.service_id';
  const where = [], args = [];
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) { where.push('b.booking_date=?'); args.push(date); }
  if (status && ['new', 'confirmed', 'in_progress', 'completed', 'cancelled'].includes(status)) { where.push('b.status=?'); args.push(status); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY b.booking_date DESC, b.booking_time DESC LIMIT 500';
  res.json(db.prepare(sql).all(...args));
});

app.patch('/api/admin/bookings/:id', isAdmin, (req, res) => {
  const allowed = ['new', 'confirmed', 'in_progress', 'completed', 'cancelled'];
  if (!allowed.includes(req.body?.status)) return res.status(400).json({ error: 'Некорректный статус' });
  const result = db.prepare('UPDATE bookings SET status=? WHERE id=?').run(req.body.status, Number(req.params.id));
  res.json({ ok: result.changes > 0 });
});

// ---------- Админ: услуги ----------
app.get('/api/admin/services', isAdmin, (req, res) => res.json(db.prepare('SELECT * FROM services ORDER BY id').all()));

app.post('/api/admin/services', isAdmin, (req, res) => {
  const { name, description = '', price, duration = 30 } = req.body || {};
  if (!clean(name, 80) || !Number.isFinite(Number(price)) || Number(price) < 0 ||
      !Number.isInteger(Number(duration)) || Number(duration) < 5 || Number(duration) > 600) {
    return res.status(400).json({ error: 'Проверьте название, цену и длительность' });
  }
  const r = db.prepare('INSERT INTO services(name,description,price,duration) VALUES(?,?,?,?)')
    .run(clean(name, 80), clean(description, 200), Math.round(Number(price)), Number(duration));
  res.json({ id: r.lastInsertRowid });
});

app.patch('/api/admin/services/:id', isAdmin, (req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM services WHERE id=?').get(id);
  if (!cur) return res.status(404).json({ error: 'Услуга не найдена' });
  const b = req.body || {};
  if (b.active !== undefined && Object.keys(b).length === 1) {
    db.prepare('UPDATE services SET active=? WHERE id=?').run(b.active ? 1 : 0, id);
    return res.json({ ok: true });
  }
  const name = clean(b.name ?? cur.name, 80), description = clean(b.description ?? cur.description, 200);
  const price = Number(b.price ?? cur.price), duration = Number(b.duration ?? cur.duration);
  if (!name || !Number.isFinite(price) || price < 0 || !Number.isInteger(duration) || duration < 5 || duration > 600) {
    return res.status(400).json({ error: 'Проверьте название, цену и длительность' });
  }
  const active = b.active === undefined ? cur.active : (b.active ? 1 : 0);
  db.prepare('UPDATE services SET name=?,description=?,price=?,duration=?,active=? WHERE id=?')
    .run(name, description, Math.round(price), duration, active, id);
  res.json({ ok: true });
});

// ---------- Админ: настройки ----------
app.get('/api/admin/settings', isAdmin, (req, res) => res.json(getSettings()));
app.put('/api/admin/settings', isAdmin, (req, res) => {
  const allowed = ['shop_name', 'address', 'phone', 'opening', 'closing'];
  const stmt = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  for (const k of allowed) {
    if (req.body?.[k] !== undefined) {
      if ((k === 'opening' || k === 'closing') && !validTimeAny(req.body[k])) {
        return res.status(400).json({ error: 'Время должно быть в формате ЧЧ:ММ' });
      }
      stmt.run(k, clean(req.body[k], 120));
    }
  }
  res.json({ ok: true, settings: getSettings() });
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'volzhskaya-57' }));

// ---------- 404 и ошибки ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Метод не найден' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Некорректный JSON' });
  console.error(err);
  if (req.path.startsWith('/api')) return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
  res.status(500).send('Внутренняя ошибка сервера');
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, '0.0.0.0', () => console.log(`ВОЛЖСКАЯ 57 запущен на порту ${port}`));
