// ВОЛЖСКАЯ 57 — база данных: подключение, миграции, сиды.
// Схема хранится в PRAGMA user_version. Миграции выполняются последовательно.
'use strict';
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'volzhskaya57.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const STATUSES = ['new', 'confirmed', 'arrived', 'in_progress', 'done', 'cancelled_client', 'cancelled_admin', 'no_show'];
// Статусы, при которых запись занимает рабочий интервал поста
const BUSY_STATUSES = ['new', 'confirmed', 'arrived', 'in_progress'];

// ---------------------------------------------------------------- миграции
const MIGRATIONS = [
  {
    v: 1,
    fn() {
      // ---------- Перенос из старой упрощённой версии (прототип), если она была ----------
      const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('bookings','services','settings')").all().map(x => x.name);
      let legacyBookings = [], legacyServices = [], legacySettings = [];
      if (legacy.includes('bookings')) {
        const cols = db.prepare('PRAGMA table_info(bookings)').all().map(c => c.name);
        if (cols.includes('customer_name')) { // структура прототипа
          legacyBookings = db.prepare('SELECT * FROM bookings').all();
          legacyServices = db.prepare('SELECT * FROM services').all();
          legacySettings = db.prepare('SELECT * FROM settings').all();
          db.exec('ALTER TABLE bookings RENAME TO bookings_v0; ALTER TABLE services RENAME TO services_v0; ALTER TABLE settings RENAME TO settings_v0;');
        }
      }

      // ---------- Основная схема ----------
      // индексы старой версии сохраняют имена после RENAME таблиц — освобождаем их
      db.exec('DROP INDEX IF EXISTS idx_bookings_date; DROP INDEX IF EXISTS idx_bookings_status;');
      db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL CHECK (role IN ('client','master','admin')),
        phone TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE services (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL DEFAULT 0,
        duration_min INTEGER NOT NULL DEFAULT 30,
        price_prefix TEXT NOT NULL DEFAULT 'exact' CHECK (price_prefix IN ('exact','from')),
        active INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 100
      );

      CREATE TABLE bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        client_name TEXT NOT NULL,
        client_phone TEXT NOT NULL,
        vehicle TEXT NOT NULL DEFAULT '',
        service_id INTEGER NOT NULL REFERENCES services(id),
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_min INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','arrived','in_progress','done','cancelled_client','cancelled_admin','no_show')),
        comment TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'site' CHECK (source IN ('site','admin')),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
        master_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        cancel_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_bookings_date ON bookings(date);
      CREATE INDEX idx_bookings_shift ON bookings(shift_id);
      CREATE INDEX idx_bookings_user ON bookings(user_id);

      CREATE TABLE order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
        service_id INTEGER REFERENCES services(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        price INTEGER NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE shifts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        master_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        closed_at TEXT,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
        rate_percent REAL,
        fixed_payment INTEGER,
        rate_start REAL,
        payment_start INTEGER
      );
      CREATE INDEX idx_shifts_master ON shifts(master_id);

      CREATE TABLE shift_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shift_id INTEGER NOT NULL UNIQUE REFERENCES shifts(id) ON DELETE CASCADE,
        master_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        closed_at TEXT NOT NULL,
        total_work_cost INTEGER NOT NULL,
        orders_count INTEGER NOT NULL,
        accrued INTEGER NOT NULL,
        fixed_payment INTEGER NOT NULL,
        payout INTEGER NOT NULL,
        payload TEXT NOT NULL
      );

      CREATE TABLE rate_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        master_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        rate_percent REAL NOT NULL,
        effective_from TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE TABLE payment_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        master_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        effective_from TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE TABLE schedule_exceptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('closed','break','custom')),
        start_time TEXT,
        end_time TEXT,
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_exceptions_date ON schedule_exceptions(date);

      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE action_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        role TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        entity TEXT NOT NULL DEFAULT '',
        entity_id TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_log_created ON action_log(created_at DESC);

      CREATE TABLE payment_methods (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        is_enabled INTEGER NOT NULL DEFAULT 0,
        is_configured INTEGER NOT NULL DEFAULT 0,
        config TEXT NOT NULL DEFAULT '{}',
        sort INTEGER NOT NULL DEFAULT 100
      );

      CREATE TABLE notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel TEXT NOT NULL,
        event TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','no_provider')),
        error TEXT NOT NULL DEFAULT '',
        related_type TEXT NOT NULL DEFAULT '',
        related_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        sent_at TEXT
      );
      `);

      // ---------- Перенос данных прототипа ----------
      if (legacyServices.length) {
        const insSvc = db.prepare("INSERT INTO services(id,name,description,price,duration_min,price_prefix,active,sort_order) VALUES(?,?,?,?,?,'exact',?,?)");
        for (const s of legacyServices) insSvc.run(s.id, s.name, s.description || '', s.price, s.duration ?? 30, s.active ?? 1, s.id * 10);
      }
      if (legacyBookings.length) {
        const map = { completed: 'done', cancelled: 'cancelled_admin' };
        const durById = Object.fromEntries(legacyServices.map(s => [s.id, s.duration ?? 30]));
        const priceById = Object.fromEntries(legacyServices.map(s => [s.id, s.price ?? 0]));
        const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
        const toTime = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
        const insB = db.prepare(`INSERT INTO bookings(id,user_id,client_name,client_phone,vehicle,service_id,date,start_time,end_time,duration_min,status,comment,price,source,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const b of legacyBookings) {
          const st = map[b.status] || (STATUSES.includes(b.status) ? b.status : 'new');
          const d = durById[b.service_id] || 30;
          const comment = [b.comment || '', b.vehicle ? `Авто: ${b.vehicle}` : ''].filter(Boolean).join(' · ');
          insB.run(b.id, null, b.customer_name, b.phone, b.vehicle || '', b.service_id, b.booking_date, b.booking_time,
            toTime(toMin(b.booking_time) + d), d, st, comment, priceById[b.service_id] || 0, 'site', b.created_at || null);
        }
        // выравниваем счётчик автоинкремента
        const mx = db.prepare('SELECT MAX(id) m FROM bookings').get().m || 0;
        db.exec(`DELETE FROM sqlite_sequence WHERE name='bookings'`);
        if (mx) db.exec(`INSERT INTO sqlite_sequence(name,seq) VALUES('bookings',${mx})`);
      }

      // ---------- Сиды ----------
      const insSet = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
      [
        ['site_name', 'ВОЛЖСКАЯ 57'],
        ['address', 'Краснодар, ул. Волжская, 57'],
        ['phone', ''],                    // задаётся администратором в настройках
        ['work_start', '09:00'],
        ['work_end', '21:00'],
        ['slot_step', '15'],
        ['advance_days', '30'],
        ['min_before', '30'],             // минимальный запас до ближайшего слота сегодня
        ['notify_email_enabled', '0'],
        ['notify_email_host', ''], ['notify_email_port', ''], ['notify_email_user', ''], ['notify_email_pass', ''],
        ['notify_email_from', ''], ['notify_email_to', ''],
        ['notify_telegram_enabled', '0'], ['notify_telegram_token', ''], ['notify_telegram_chat', '']
      ].forEach(([k, v]) => insSet.run(k, v));

      if (!db.prepare('SELECT COUNT(*) n FROM services').get().n) {
        const s = db.prepare('INSERT INTO services(name,description,price,duration_min,price_prefix,active,sort_order) VALUES(?,?,?,?,?,?,?)');
        [
          ['Снятие и установка колёс', 'Комплект — аккуратное снятие и установка колёс', 600, 30, 'exact', 1, 10],
          ['Монтаж и демонтаж шин', 'Комплект 4 колеса: бортировка шин на диски', 1600, 60, 'from', 1, 20],
          ['Балансировка', 'Комплект 4 колеса, точность до 1 грамма', 1200, 40, 'from', 1, 30],
          ['Ремонт проколов', 'Жгут или заплатка по результату осмотра', 500, 30, 'from', 1, 40],
          ['Ремонт шин', 'Локальный ремонт боковых порезов и грыж', 1000, 60, 'from', 1, 50],
          ['Дополнительные работы', 'Приспуски, утилизация, пакеты, чистка дисков', 300, 15, 'from', 1, 60]
        ].forEach(x => s.run(...x));
      }

      const pm = db.prepare('INSERT OR IGNORE INTO payment_methods(code,name,description,is_enabled,config,sort) VALUES(?,?,?,?,?,?)');
      pm.run('cash', 'Наличные', 'Оплата на месте после выполнения работ', 1, '{}', 10);
      pm.run('card', 'Банковские карты', 'Терминал или онлайн-оплата картой', 0, '{}', 20);
      pm.run('sbp', 'СБП', 'Оплата по QR-коду через Систему быстрых платежей', 0, '{}', 30);
      pm.run('yookassa', 'ЮKassa', 'Онлайн-оплата через ЮKassa', 0, '{}', 40);
      pm.run('yandex_pay', 'Яндекс Пэй', 'Оплата через Яндекс Пэй', 0, '{}', 50);
      pm.run('sberpay', 'СберПэй', 'Оплата через СберПэй', 0, '{}', 60);

      if (legacySettings.length) {
        const upd = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
        const mapKeys = { phone: 'phone', address: 'address', opening: 'work_start', closing: 'work_end', shop_name: 'site_name' };
        for (const { key, value } of legacySettings) if (mapKeys[key]) upd.run(mapKeys[key], value);
      }
    }
  },
  {
    // v2: график мастеров (смены, в том числе гибкие) + расширение источников заказа
    // (телефон/лично — заказ создаёт мастер). Пересоздание bookings меняет CHECK(source),
    // чего SQLite не умеет через ALTER — данные переносятся полностью.
    v: 2,
    pre() { db.pragma('foreign_keys = OFF'); },
    post() { db.pragma('foreign_keys = ON'); },
    fn() {
      db.exec(`
      CREATE TABLE master_schedule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        master_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        start_time TEXT,
        end_time TEXT,
        is_day_off INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(master_id, date)
      );
      CREATE INDEX idx_mschedule_date ON master_schedule(date);
      CREATE INDEX idx_mschedule_master ON master_schedule(master_id);
      `);
      db.exec(`
      CREATE TABLE bookings_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        client_name TEXT NOT NULL,
        client_phone TEXT NOT NULL,
        vehicle TEXT NOT NULL DEFAULT '',
        service_id INTEGER NOT NULL REFERENCES services(id),
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_min INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','arrived','in_progress','done','cancelled_client','cancelled_admin','no_show')),
        comment TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'site' CHECK (source IN ('site','admin','phone','walkin')),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        shift_id INTEGER REFERENCES shifts(id) ON DELETE SET NULL,
        master_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        master_schedule_id INTEGER REFERENCES master_schedule(id) ON DELETE SET NULL,
        cancel_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO bookings_v2(id,user_id,client_name,client_phone,vehicle,service_id,date,start_time,end_time,
        duration_min,status,comment,price,source,created_by,shift_id,master_id,cancel_reason,created_at,updated_at)
        SELECT id,user_id,client_name,client_phone,vehicle,service_id,date,start_time,end_time,
        duration_min,status,comment,price,source,created_by,shift_id,master_id,cancel_reason,created_at,updated_at FROM bookings;
      DROP TABLE bookings;
      ALTER TABLE bookings_v2 RENAME TO bookings;
      CREATE INDEX idx_bookings_date ON bookings(date);
      CREATE INDEX idx_bookings_shift ON bookings(shift_id);
      CREATE INDEX idx_bookings_user ON bookings(user_id);
      CREATE INDEX idx_bookings_master ON bookings(master_id);
      CREATE INDEX idx_bookings_mschedule ON bookings(master_schedule_id);
      `);
    }
  },
  {
    // v3: вход по SMS-коду и через российские сервисы (OAuth: VK ID / Yandex ID / Госуслуги),
    // привязка мессенджера MAX — уведомления клиенту уходят в MAX, а если клиент
    // MAX не привязал — по SMS на его номер.
    v: 3,
    fn() {
      db.exec(`
      ALTER TABLE users ADD COLUMN oauth_provider TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN oauth_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE users ADD COLUMN max_user_id TEXT NOT NULL DEFAULT '';
      CREATE UNIQUE INDEX idx_users_oauth ON users(oauth_provider, oauth_id) WHERE oauth_provider != '';
      ALTER TABLE notifications ADD COLUMN target_user_id INTEGER;
      ALTER TABLE notifications ADD COLUMN target_phone TEXT NOT NULL DEFAULT '';
      CREATE TABLE auth_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'login',
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_auth_codes_phone ON auth_codes(phone, purpose);
      `);
    }
  },
  {
    // v4: дата выполнения заказа (done_date). Выручка, «выполнено» и график считаются
    // по дню, когда работа фактически выполнена, — даже если запись была на будущую дату
    // и мастер закрыл её раньше этого дня (запись на послезавтра, выполнена сегодня).
    v: 4,
    fn() {
      db.exec(`
      ALTER TABLE bookings ADD COLUMN done_date TEXT;
      UPDATE bookings SET done_date = date WHERE status='done' AND done_date IS NULL;
      CREATE INDEX idx_bookings_done_date ON bookings(done_date);
      `);
    }
  }
];

function migrate() {
  const current = db.pragma('user_version', { simple: true });
  for (const m of MIGRATIONS) {
    if (m.v > current) {
      if (m.pre) m.pre(); // готовящиеся pragma (вне транзакции, например foreign_keys OFF)
      const run = db.transaction(() => { m.fn(); db.pragma(`user_version = ${m.v}`); });
      run();
      if (m.post) m.post();
      console.log(`Миграция БД применена: v${m.v}`);
    }
  }
}
migrate();

// ---------------------------------------------------------------- утилиты БД
const getSettings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
const setSetting = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');

function logAction(userId, role, action, entity, entityId, details, ip) {
  db.prepare('INSERT INTO action_log(user_id,role,action,entity,entity_id,details,ip) VALUES(?,?,?,?,?,?,?)')
    .run(userId ?? null, role || '', action, entity || '', String(entityId ?? ''), typeof details === 'string' ? details : JSON.stringify(details || {}), ip || '');
}

// Действующие финансовые настройки мастера на дату (история значений, append-only)
function effectiveRate(masterId, dateStr) {
  const row = db.prepare('SELECT rate_percent FROM rate_history WHERE master_id=? AND effective_from<=? ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1').get(masterId, dateStr);
  if (row) return row.rate_percent;
  const any = db.prepare('SELECT rate_percent FROM rate_history WHERE master_id=? ORDER BY effective_from ASC, id ASC LIMIT 1').get(masterId);
  return any ? any.rate_percent : 0;
}
function effectivePayment(masterId, dateStr) {
  const row = db.prepare('SELECT amount FROM payment_history WHERE master_id=? AND effective_from<=? ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1').get(masterId, dateStr);
  if (row) return row.amount;
  const any = db.prepare('SELECT amount FROM payment_history WHERE master_id=? ORDER BY effective_from ASC, id ASC LIMIT 1').get(masterId);
  return any ? any.amount : 0;
}

module.exports = { db, getSettings, setSetting, logAction, effectiveRate, effectivePayment, STATUSES, BUSY_STATUSES, DATA_DIR };
