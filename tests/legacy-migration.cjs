// Тест миграции: создаёт базу СТАРОЙ версии сайта (прототипа) и проверяет,
// что новый код при первом запуске переносит все данные без ошибок.
// Запуск: node tests/legacy-migration.cjs
'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data-legacy-test');
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

let passed = 0, failed = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ FAIL: ${name}${extra ? ' — ' + extra : ''}`); }
};

// ---------- 1. База старой версии (схема прототипа 1:1) ----------
{
  const db = new Database(path.join(DATA_DIR, 'volzhskaya57.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE services (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '', price INTEGER NOT NULL, duration INTEGER NOT NULL DEFAULT 30, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE bookings (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, phone TEXT NOT NULL, vehicle TEXT DEFAULT '', service_id INTEGER NOT NULL, booking_date TEXT NOT NULL, booking_time TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new', comment TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(service_id) REFERENCES services(id));
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX idx_bookings_date ON bookings(booking_date);
    CREATE INDEX idx_bookings_status ON bookings(status);
  `);
  const svc = db.prepare('INSERT INTO services(name,description,price,duration,active) VALUES(?,?,?,?,?)');
  const oldServices = [
    ['Снятие/установка колеса', 'За 1 колесо', 300, 15, 1],
    ['Балансировка колеса', 'За 1 колесо', 350, 20, 1],
    ['Шиномонтаж R13–R14', '4 колеса', 2200, 60, 1],
    ['Шиномонтаж R15–R16', '4 колеса', 2600, 70, 1],
    ['Шиномонтаж R17–R18', '4 колеса', 3200, 80, 1],
    ['Ремонт прокола', 'Жгут', 500, 30, 1],
    ['Ремонт шины (жгут)', 'Без разбортировки', 800, 25, 1],
    ['Доп. услуги', 'Пакеты, приспуски', 300, 15, 0]
  ];
  const svcIds = oldServices.map(x => svc.run(...x).lastInsertRowid);
  const bk = db.prepare('INSERT INTO bookings(customer_name,phone,vehicle,service_id,booking_date,booking_time,status,comment,created_at) VALUES(?,?,?,?,?,?,?,?,?)');
  bk.run('Иван Старый', '79180001111', 'Kia Rio', svcIds[0], '2026-01-10', '10:00', 'completed', 'прошлый визит', '2026-01-09 12:00:00');
  bk.run('Пётр Отменён', '79180002222', '', svcIds[2], '2026-01-11', '11:30', 'cancelled', '', '2026-01-10 09:00:00');
  bk.run('Анна Будущая', '79180003333', 'Skoda Octavia', svcIds[5], '2026-12-31', '15:00', 'confirmed', 'позвонить', '2026-12-20 18:30:00');
  bk.run('Гость Новый', '79180004444', '', svcIds[3], '2026-12-31', '17:00', 'new', '', '2026-12-24 10:00:00');
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
  const st = db.prepare('INSERT INTO settings(key,value) VALUES(?,?)');
  st.run('shop_name', 'ВОЛЖСКАЯ 57');
  st.run('address', 'Краснодар, ул. Волжская, 57');
  st.run('phone', '+7 (861) 999-88-77');
  st.run('opening', '08:30');
  st.run('closing', '20:00');
  db.close();
  console.log('Создана база старой версии: 8 услуг, 4 записи, настройки');
}

// ---------- 2. Запуск нового кода: миграция должна пройти ----------
process.env.DATA_DIR = DATA_DIR;
console.log('\nЗапуск миграций v1+v2+v3...');
const { db, getSettings } = require('../db/database');
const ver = db.pragma('user_version', { simple: true });
ok(ver === 3, `Миграции применились (user_version=${ver}, ожидается 3)`);
// таблицы и колонки v3 на месте
const v3ready = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='auth_codes'").get()
  && db.prepare("SELECT COUNT(*) n FROM pragma_table_info('users') WHERE name IN ('oauth_provider','oauth_id','max_user_id')").get().n === 3;
ok(v3ready, 'Схема v3: auth_codes + oauth/max-колонки users');

// ---------- 3. Проверки переноса ----------
const svcCount = db.prepare('SELECT COUNT(*) n FROM services').get().n;
ok(svcCount === 8, `Услуги перенесены (8, в базе ${svcCount})`);
const svcFirst = db.prepare('SELECT * FROM services WHERE id=1').get();
ok(svcFirst && svcFirst.name === 'Снятие/установка колеса' && svcFirst.duration_min === 15 && svcFirst.price_prefix === 'exact',
  'Услуги сохранили id, название, цену и длительность');

const bkAll = db.prepare('SELECT * FROM bookings ORDER BY id').all();
ok(bkAll.length === 4, `Записи перенесены (4, в базе ${bkAll.length})`);
const done = bkAll.find(b => b.client_name === 'Иван Старый');
ok(done && done.status === 'done' && done.end_time === '10:15' && done.price === 300, 'Статус completed → done, end_time по длительности услуги');
const cancelled = bkAll.find(b => b.client_name === 'Пётр Отменён');
ok(cancelled && cancelled.status === 'cancelled_admin', 'Статус cancelled → cancelled_admin');
const anna = bkAll.find(b => b.client_name === 'Анна Будущая');
ok(anna && anna.status === 'confirmed' && anna.vehicle === 'Skoda Octavia', 'Активные записи и автомобиль сохранены');
const guest = bkAll.find(b => b.client_name === 'Гость Новый');
ok(guest && guest.status === 'new' && guest.source === 'site', 'Новые записи без изменений');

const s = getSettings();
ok(s.phone === '+7 (861) 999-88-77', 'Телефон из настроек старой версии');
ok(s.work_start === '08:30' && s.work_end === '20:00', 'График работы перенесён (opening/closing → work_start/work_end)');
ok(s.site_name === 'ВОЛЖСКАЯ 57' && s.address === 'Краснодар, ул. Волжская, 57', 'Название и адрес перенесены');

const legacyTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_v0'").all().map(x => x.name);
ok(legacyTables.includes('bookings_v0') && legacyTables.includes('services_v0'), 'Старые таблицы сохранены как *_v0 (данные не потеряны)');

const newTables = ['users', 'shifts', 'shift_reports', 'sessions', 'action_log', 'payment_methods', 'notifications', 'schedule_exceptions']
  .filter(t => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t));
ok(newTables.length === 8, 'Все новые таблицы созданы');

const idxNew = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_bookings_date'").get();
ok(idxNew && db.prepare("SELECT COUNT(*) n FROM bookings").get().n > 0, 'Индексы новой схемы созданы без конфликтов имён');

const svcOrder = db.prepare('SELECT COUNT(*) n FROM services WHERE active=0').get().n;
ok(svcOrder === 1, 'Скрытые услуги старого сайта остались неактивными');

// ---------- 4. Свежая база: миграция не должна ломаться повторно ----------
console.log('\nПроверка повторного запуска на той же базе...');
delete require.cache[require.resolve('../db/database')];
try {
  const db2 = require('../db/database');
  const ver2 = db2.db.pragma('user_version', { simple: true });
  ok(ver2 === 3 && db2.db.prepare('SELECT COUNT(*) n FROM services').get().n === 8, 'Повторный запуск: миграция пропускается, данные целы');
} catch (e) {
  ok(false, 'Повторный запуск прошёл без ошибок', e.message);
}

console.log(`\nИТОГО: пройдено ${passed}, провалено ${failed}`);
process.exit(failed ? 1 : 0);
