// Smoke-тест: поднимает сервер и проверяет ключевые сценарии API.
// Запуск: node scripts/smoke.js  (NODE_ENV не задаём — сессии без secure-cookie)
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3111;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_PASSWORD = 'smoke-test-pass';

let cookie = '';
let failed = 0;

function check(name, cond, extra = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

async function req(method, url, body, useCookie = false) {
  const headers = { 'Content-Type': 'application/json' };
  if (useCookie && cookie) headers.Cookie = cookie;
  const r = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (sc.length) cookie = sc.map(c => c.split(';')[0]).join('; ');
  let data = null;
  try { data = await r.json(); } catch { try { data = await r.text(); } catch {} }
  return { status: r.status, data };
}

function moscowDate(offset = 0) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' });
  const d = new Date(); d.setDate(d.getDate() + offset);
  return fmt.format(d);
}

async function waitHealth(retries = 40) {
  for (let i = 0; i < retries; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return true; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), ADMIN_PASSWORD, SESSION_SECRET: 'smoke-secret', TZ_TIMEZONE: 'Europe/Moscow' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stderr.on('data', d => process.stderr.write('[server] ' + d));

  try {
    check('Сервер поднялся', await waitHealth());

    // Публичные эндпоинты
    let r = await req('GET', '/api/public');
    check('GET /api/public → 200', r.status === 200);
    check('Услуг в прайсе ≥ 5', (r.data.services || []).length >= 5, `got ${(r.data.services || []).length}`);
    const svc = r.data.services[0];
    check('Настройки содержат адрес', (r.data.settings.address || '').includes('Волжская'));

    r = await req('GET', `/api/slots?date=${moscowDate(1)}&serviceId=${svc.id}`);
    check('Слоты на завтра есть', r.status === 200 && r.data.slots.length > 0, `got ${JSON.stringify(r.data)}`);
    const slot = r.data.slots[0];

    r = await req('GET', '/api/slots?date=bad-date&serviceId=' + svc.id);
    check('Некорректная дата → 400', r.status === 400);

    // Создание записи
    r = await req('POST', '/api/bookings', {
      customerName: 'Тест Тестов', phone: '+7 (900) 123-45-67', vehicle: 'Lada Vesta',
      serviceId: svc.id, date: moscowDate(1), time: slot, comment: 'смок-тест'
    });
    check('POST /api/bookings → 201', r.status === 201, JSON.stringify(r.data));
    const bookingId = r.data.id;

    // Пересечение — та же дата/время
    r = await req('POST', '/api/bookings', {
      customerName: 'Второй Клиент', phone: '89001234567', serviceId: svc.id, date: moscowDate(1), time: slot
    });
    check('Пересечение слотов → 409', r.status === 409, `got ${r.status}`);

    // Невалидный телефон
    r = await req('POST', '/api/bookings', { customerName: 'X', phone: '123', serviceId: svc.id, date: moscowDate(1), time: slot });
    check('Невалидный телефон → 400', r.status === 400);

    // Админ без входа
    r = await req('GET', '/api/admin/bookings');
    check('Админ-API без входа → 401', r.status === 401);

    // Логин
    r = await req('POST', '/api/admin/login', { password: 'wrong' });
    check('Неверный пароль → 401', r.status === 401);
    r = await req('POST', '/api/admin/login', { password: ADMIN_PASSWORD }, true);
    check('Вход администратора', r.status === 200 && r.data.ok === true);
    check('Сессионная cookie установлена', cookie.includes('v57.sid'));

    // Статистика
    r = await req('GET', '/api/admin/stats', null, true);
    check('GET /api/admin/stats', r.status === 200 && Array.isArray(r.data.daily) && r.data.daily.length === 14);

    // Заявки с фильтром
    r = await req('GET', `/api/admin/bookings?date=${moscowDate(1)}&status=new`, null, true);
    check('Список заявок с фильтром', r.status === 200 && r.data.some(x => x.id === bookingId));

    // Смена статуса
    r = await req('PATCH', `/api/admin/bookings/${bookingId}`, { status: 'confirmed' }, true);
    check('PATCH статуса заявки', r.status === 200 && r.data.ok === true);
    r = await req('PATCH', `/api/admin/bookings/${bookingId}`, { status: 'hacked' }, true);
    check('Недопустимый статус → 400', r.status === 400);

    // Услуги: добавить, изменить, скрыть
    r = await req('POST', '/api/admin/services', { name: 'Тестовая услуга', price: 999, duration: 45, description: 'смок' }, true);
    check('Добавление услуги', r.status === 200 && r.data.id > 0);
    const newSvcId = r.data.id;
    r = await req('PATCH', `/api/admin/services/${newSvcId}`, { price: 1111 }, true);
    check('Изменение услуги', r.status === 200 && r.data.ok === true);
    r = await req('PATCH', `/api/admin/services/${newSvcId}`, { active: false }, true);
    check('Скрытие услуги (active=false)', r.status === 200);
    r = await req('GET', '/api/public');
    check('Скрытая услуга не отдаётся публично', !(r.data.services || []).some(x => x.id === newSvcId));

    // Настройки
    r = await req('PUT', '/api/admin/settings', { phone: '+7 (900) 000-00-00' }, true);
    check('Сохранение настроек', r.status === 200 && r.data.settings.phone === '+7 (900) 000-00-00');
    r = await req('PUT', '/api/admin/settings', { opening: '25:00' }, true);
    check('Некорректное время графика → 400', r.status === 400);

    // Статика
    for (const [u, name] of [['/', 'index.html'], ['/booking.html', 'booking.html'], ['/admin.html', 'admin.html'], ['/404.html', '404.html'], ['/style.css', 'style.css'], ['/app.js', 'app.js'], ['/booking.js', 'booking.js'], ['/admin.js', 'admin.js'], ['/favicon.svg', 'favicon.svg'], ['/robots.txt', 'robots.txt']]) {
      const res = await fetch(BASE + u);
      check(`Статика ${name} → 200`, res.status === 200);
    }
    const font = await fetch(BASE + '/fonts/manrope-cyrillic-700.woff2');
    check('Шрифт Manrope → 200', font.status === 200);

    // CSP-заголовки
    const home = await fetch(BASE + '/');
    check('CSP заголовок присутствует', (home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    check('X-Frame-Options DENY', home.headers.get('x-frame-options') === 'DENY');

    // 404
    r = await req('GET', '/api/nonexistent');
    check('Неизвестный API → 404 JSON', r.status === 404 && typeof r.data === 'object');
    r = await req('GET', '/no-such-page');
    check('Неизвестная страница → 404 HTML', r.status === 404);

    // Rate-limit логина: 5 попыток → 429
    for (let i = 0; i < 5; i++) await req('POST', '/api/admin/login', { password: 'nope' });
    r = await req('POST', '/api/admin/login', { password: ADMIN_PASSWORD });
    check('Rate-limit после 5 неудачных попыток → 429', r.status === 429, `got ${r.status}`);

    console.log(failed === 0 ? '\nSMOKE: ВСЕ ПРОВЕРКИ ПРОЙДЕНЫ ✓' : `\nSMOKE: ПРОВАЛЕНО ПРОВЕРОК: ${failed}`);
    process.exitCode = failed === 0 ? 0 : 1;
  } catch (e) {
    console.error('SMOKE ERROR:', e);
    process.exitCode = 1;
  } finally {
    server.kill('SIGTERM');
  }
})();
