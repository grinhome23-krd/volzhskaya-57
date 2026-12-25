// Демо-данные для локальной проверки интерфейсов (ТОЛЬКО для разработки и скриншотов).
// Использование: npm run demo-data  (выполнять при запущенном сервере на :3000).
// Не запускать на производственной базе!
'use strict';
const BASE = process.env.DEMO_URL || 'http://localhost:3000';

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(token ? { Cookie: token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const setCookie = res.headers.get('set-cookie');
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${data && data.error}`);
  return { data, cookie: setCookie ? setCookie.split(';')[0] : token };
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

(async () => {
  console.log('Создание демо-данных на', BASE);
  const pub = await api('/api/public');
  const services = pub.data.services;
  if (!services.length) throw new Error('Нет услуг — сначала запустите сервер (он создаёт базовые услуги)');

  // администратор
  const adminPw = 'Admin-demo-2026';
  const adminLogin = await api('/api/auth/login', { method: 'POST', body: { phone: 'admin', password: adminPw } })
    .catch(() => null);
  let adminCookie;
  if (adminLogin) adminCookie = adminLogin.cookie;
  else {
    console.log('Админ не найден — создаю через bootstrap (ADMIN_PASSWORD). Задайте ADMIN_PASSWORD=' + adminPw + ' и перезапустите сервер, затем повторите.');
    process.exit(1);
  }

  // клиент
  await api('/api/auth/register', { method: 'POST', body: { name: 'Анна Тестовая', phone: '+7 (918) 555-11-22', password: 'demo1234' } }).catch(() => {});
  const client = await api('/api/auth/login', { method: 'POST', body: { phone: '+79185551122', password: 'demo1234' } });

  // мастер
  await api('/api/admin/masters', { method: 'POST', token: adminCookie, body: { name: 'Сергей Мастер', phone: '+7 (900) 111-22-33', password: 'master123', ratePercent: 40, fixedPayment: 1000 } }).catch(() => {});
  const master = await api('/api/auth/login', { method: 'POST', body: { phone: '+79001112233', password: 'master123' } });

  // записи: завтра две услуги + сегодня одна
  const t = today();
  const slots = await api(`/api/slots?date=${t}&serviceId=${services[2].id}`);
  const slot = slots.data.slots[3] || slots.data.slots[0];
  const b1 = await api('/api/bookings', { method: 'POST', token: client.cookie, body: { name: 'Анна Тестовая', useProfile: true, serviceId: services[2].id, date: t, time: slot, comment: 'Kia Rio, R16, стучит правое переднее' } });
  const b2 = await api('/api/bookings', { method: 'POST', body: { name: 'Дмитрий Гость', phone: '+7 (903) 444-55-66', serviceId: services[0].id, date: t, time: slots.data.slots[0] } });

  // смена мастера: открыть, взять b1 в работу, завершить
  await api('/api/master/shift/open', { method: 'POST', token: master.cookie });
  await api(`/api/master/orders/${b1.data.booking.id}/status`, { method: 'POST', token: master.cookie, body: { status: 'arrived' } });
  await api(`/api/master/orders/${b1.data.booking.id}/status`, { method: 'POST', token: master.cookie, body: { status: 'in_progress' } });
  await api(`/api/master/orders/${b1.data.booking.id}/complete`, { method: 'POST', token: master.cookie, body: { items: [{ serviceId: services[2].id, qty: 1 }, { serviceId: services[5].id, qty: 2 }] } });
  // b2: подтвердить как прибыл
  await api(`/api/master/orders/${b2.data.booking.id}/status`, { method: 'POST', token: master.cookie, body: { status: 'arrived' } });

  console.log('Демо-данные готовы:');
  console.log('  Клиент: +7 (918) 555-11-22 / demo1234');
  console.log('  Мастер: +7 (900) 111-22-33 / master123');
  console.log('  Админ:  admin /', adminPw, '(если задан в ADMIN_PASSWORD)');
})().catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
