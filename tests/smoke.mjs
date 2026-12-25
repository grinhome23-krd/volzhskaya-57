// ВОЛЖСКАЯ 57 — функциональные smoke-тесты (ТЗ §17).
// Запуск: npm run smoke (сам поднимает сервер на :3100 с тестовой БД data-smoke/).
'use strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + '/..';
const PORT = 3100;
const B = `http://localhost:${PORT}`;
const DATA = path.join(ROOT, 'data-smoke');

let passed = 0, failed = 0;
function ok(cond, name, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ FAIL: ${name}${extra ? ' — ' + extra : ''}`); }
}
async function req(method, p, body, cookie, headers = {}) {
  const res = await fetch(B + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch { /* не JSON */ }
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') };
}
const cookieOf = r => (r.setCookie || '').split(';')[0];

let serverProc = null;
function startServer() {
  serverProc = spawn('node', [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, ADMIN_PASSWORD: 'smoke-admin-pw', SESSION_SECRET: 'smoke-secret', NODE_ENV: 'development' },
    stdio: 'ignore'
  });
  return serverProc;
}
async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(B + '/api/health'); if (r.ok) return true; } catch { /* ещё не поднялся */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Сервер не поднялся');
}
const stopServer = () => new Promise(res => { if (serverProc) { serverProc.kill('SIGTERM'); serverProc.on('exit', res); serverProc = null; } else res(); });

const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
function addDaysISO(d, n) { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); }

let adminC, clientC, client2C, masterC, master2C;

async function main() {
  fs.rmSync(DATA, { recursive: true, force: true });
  startServer();
  await waitHealth();
  console.log('\n=== 1. Публичный сайт и онлайн-запись ===');
  {
    const h = await req('GET', '/api/health');
    ok(h.status === 200, 'GET /api/health отвечает');

    const pub = await req('GET', '/api/public');
    ok(pub.status === 200 && pub.json.services.length === 6, 'Главная получает услуги из БД (6 услуг)');
    ok(pub.json.services.every(s => s.duration_min > 0), 'У каждой услуги задана длительность');
    ok(pub.json.payments.length === 1 && pub.json.payments[0].code === 'cash', 'Клиенту показываются только наличные (остальные выключены)');

    const today = todayStr();
    const bal = pub.json.services.find(s => s.name.includes('Балансировка'));
    const montage = pub.json.services.find(s => s.name.includes('Монтаж'));
    const slots = await req('GET', `/api/slots?date=${today}&serviceId=${bal.id}`);
    ok(slots.status === 200 && slots.json.slots.length > 0, 'Слоты рассчитываются по длительности услуги');

    // захват свободного слота
    const S = slots.json.slots[0];
    const created = await req('POST', '/api/bookings', {
      name: 'Иван Тестов', phone: '+7 (918) 111-22-33', serviceId: bal.id, date: today, time: S, comment: '<img src=x onerror=alert(1)> тест'
    });
    ok(created.status === 201, 'Успешное создание записи');
    const bid1 = created.json.booking.id;

    const dup = await req('POST', '/api/bookings', { name: 'Второй Клиент', phone: '+79005550001', serviceId: bal.id, date: today, time: S });
    ok(dup.status === 409, 'Двойная запись на один интервал отклонена (409)');

    // пересечение: услуга 60 мин, начало на 15 минут позже
    const S15 = addMin(S, 15);
    const cross = await req('POST', '/api/bookings', { name: 'Третий', phone: '+79005550002', serviceId: montage.id, date: today, time: S15 });
    ok(cross.status === 409, 'Пересекающийся интервал отклонен (время резервируется целиком)');

    // вне графика и в прошлом
    const late = await req('POST', '/api/bookings', { name: 'X', phone: '+79005550003', serviceId: bal.id, date: today, time: '23:00' });
    ok(late.status === 400, 'Запись за пределами 09:00–21:00 отклонена');
    const past = await req('POST', '/api/bookings', { name: 'X', phone: '+79005550003', serviceId: bal.id, date: addDaysISO(today, -1), time: '10:00' });
    ok(past.status === 400, 'Запись на прошедшую дату отклонена');

    // CSRF-защита
    const noCsrf = await fetch(B + '/api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'X', phone: '+79005550004', serviceId: bal.id, date: today, time: '12:00' })
    });
    ok(noCsrf.status === 403, 'POST без CSRF-заголовка отклонён (403)');

    // админ отменяет → слот освободился
    const al = await req('POST', '/api/auth/login', { phone: 'admin', password: 'smoke-admin-pw' });
    ok(al.status === 200, 'Вход администратора по учётной записи');
    adminC = cookieOf(al);
    const cx = await req('POST', `/api/admin/bookings/${bid1}/status`, { status: 'cancelled_admin', reason: 'тест' }, adminC);
    ok(cx.status === 200, 'Отмена записи администратором');
    const slots2 = await req('GET', `/api/slots?date=${today}&serviceId=${bal.id}`);
    ok(slots2.json.slots.includes(S), 'После отмены интервал снова свободен');
  }

  console.log('\n=== 2. Клиент: регистрация, кабинет, отмена/перенос ===');
  let clientBookingId, clientBooking2;
  {
    const reg = await req('POST', '/api/auth/register', { name: 'Анна Клиентова', phone: '+79180001122', password: 'client-pw-1' });
    ok(reg.status === 201, 'Регистрация клиента по телефону');
    clientC = cookieOf(reg);
    const me = await req('GET', '/api/auth/me', undefined, clientC);
    ok(me.json.user && me.json.user.role === 'client', 'Сессия клиента сохранена');

    const wrong = await req('POST', '/api/auth/login', { phone: '+79180001122', password: 'bad' });
    ok(wrong.status === 401, 'Вход с неверным паролем отклонён');

    const today = todayStr();
    const bal = (await req('GET', '/api/public')).json.services.find(s => s.name.includes('Балансировка'));
    const slots = (await req('GET', `/api/slots?date=${today}&serviceId=${bal.id}`)).json.slots;
    const b = await req('POST', '/api/bookings', { name: 'Анна Клиентова', useProfile: true, serviceId: bal.id, date: today, time: slots[slots.length - 1] }, clientC);
    ok(b.status === 201, 'Запись от имени клиента (useProfile)');
    clientBookingId = b.json.booking.id;

    const list = await req('GET', '/api/client/bookings/upcoming', undefined, clientC);
    ok(list.json.some(x => x.id === clientBookingId), 'Клиент видит свою запись в кабинете');

    // второй клиент не должен видеть чужую запись
    const reg2 = await req('POST', '/api/auth/register', { name: 'Ольга Чужая', phone: '+79180003344', password: 'client-pw-2' });
    client2C = cookieOf(reg2);
    const foreign = await req('GET', `/api/client/bookings/${clientBookingId}`, undefined, client2C);
    ok(foreign.status === 404, 'Чужая запись недоступна (защита от подмены id)');

    // перенос
    const slotsNow = (await req('GET', `/api/slots?date=${today}&serviceId=${bal.id}`)).json.slots;
    const target = slotsNow.find(t => t !== slots[slots.length - 1]);
    const oldSlot = slots[slots.length - 1];
    const rs = await req('POST', `/api/client/bookings/${clientBookingId}/reschedule`, { date: today, time: target }, clientC);
    ok(rs.status === 200, 'Перенос записи клиентом');
    const after = (await req('GET', `/api/slots?date=${today}&serviceId=${bal.id}`)).json.slots;
    ok(after.includes(oldSlot) && !after.includes(target), 'Старый интервал освободился, новый занят');

    clientBooking2 = await req('POST', '/api/bookings', { name: 'Анна', useProfile: true, serviceId: bal.id, date: today, time: oldSlot }, clientC);
    const cn = await req('POST', `/api/client/bookings/${clientBooking2.json.booking.id}/cancel`, {}, clientC);
    ok(cn.status === 200, 'Отмена своей записи');
    const hist = await req('GET', '/api/client/bookings/history', undefined, clientC);
    ok(hist.json.some(x => x.id === clientBooking2.json.booking.id && x.status === 'cancelled_client'), 'Отменённая запись попала в историю');

    // клиент не имеет доступа к чужим API
    const a1 = await req('GET', '/api/client/bookings/upcoming');
    ok(a1.status === 401, 'API кабинета без авторизации → 401');
    const a2 = await req('GET', '/api/admin/dashboard', undefined, clientC);
    ok(a2.status === 403, 'Клиент не проходит в админ-API (403)');
    const a3 = await req('GET', '/api/master/orders', undefined, clientC);
    ok(a3.status === 403, 'Клиент не проходит в API мастера (403)');
  }

  console.log('\n=== 3. Мастер: смены, заказы, финансы (пример ТЗ: 20000/40%/1000 → 7000) ===');
  {
    const mc = await req('POST', '/api/admin/masters', { name: 'Сергей Мастеров', phone: '+79001234567', password: 'master-pw-1', ratePercent: 40, fixedPayment: 1000 }, adminC);
    ok(mc.status === 201, 'Администратор создал мастера с процентом 40 и платежом 1000');
    const ml = await req('POST', '/api/auth/login', { phone: '+79001234567', password: 'master-pw-1' });
    masterC = cookieOf(ml);
    ok(ml.status === 200, 'Мастер вошёл в кабинет');

    const fin = await req('GET', '/api/master/me', undefined, masterC);
    ok(fin.json.finance.ratePercent === 40 && fin.json.finance.fixedPayment === 1000, 'Мастер видит свои настройки (только чтение)');

    const open = await req('POST', '/api/master/shift/open', undefined, masterC);
    ok(open.status === 201, 'Начало смены');
    const open2 = await req('POST', '/api/master/shift/open', undefined, masterC);
    ok(open2.status === 409, 'Вторая открытая смена невозможна');

    // два заказа: 12000 + 8000 = 20000
    const pub = (await req('GET', '/api/public')).json;
    const svcA = pub.services.find(s => s.name.includes('Балансировка'));
    const svcB = pub.services.find(s => s.name.includes('Монтаж'));
    const svcAAdmin = await req('PUT', `/api/admin/services/${svcA.id}`, { price: 12000 }, adminC);
    const svcBAdmin = await req('PUT', `/api/admin/services/${svcB.id}`, { price: 8000 }, adminC);
    ok(svcAAdmin.status === 200 && svcBAdmin.status === 200, 'Администратор изменил цены (12000/8000)');

    const today = todayStr();
    let slotsA = (await req('GET', `/api/slots?date=${today}&serviceId=${svcA.id}`)).json.slots;
    let day = today;
    if (!slotsA.length) { day = addDaysISO(today, 1); slotsA = (await req('GET', `/api/slots?date=${day}&serviceId=${svcA.id}`)).json.slots; }
    const slotsB = (await req('GET', `/api/slots?date=${day}&serviceId=${svcB.id}`)).json.slots;
    ok(slotsB.length > 0, 'Есть свободные слоты для тестового заказа');

    const ord1 = await bookFirstFree(svcA.id, day, 'Пётр Заказов', '+79030001122');
    const ord2 = await bookFirstFree(svcB.id, day, 'Илья Второй', '+79030003344');
    ok(ord1 && ord2, 'Созданы два заказа под смену');
    if (!ord1 || !ord2) throw new Error('Не удалось создать заказы для теста смены');
    const id1 = ord1.id, id2 = ord2.id;

    // статусы
    await req('POST', `/api/master/orders/${id1}/status`, { status: 'arrived' }, masterC);
    const ip = await req('POST', `/api/master/orders/${id1}/status`, { status: 'in_progress' }, masterC);
    ok(ip.status === 200, 'Заказ взят в работу (связан со сменой)');
    const done1 = await req('POST', `/api/master/orders/${id1}/complete`, { items: [{ serviceId: svcA.id, qty: 1 }] }, masterC);
    ok(done1.status === 200 && done1.json.total === 12000, 'Заказ завершён: зафиксированы услуги и стоимость (12000)');

    await req('POST', `/api/master/orders/${id2}/status`, { status: 'arrived' }, masterC);
    await req('POST', `/api/master/orders/${id2}/status`, { status: 'in_progress' }, masterC);
    const done2 = await req('POST', `/api/master/orders/${id2}/complete`, { items: [{ serviceId: svcB.id, qty: 1 }] }, masterC);
    ok(done2.status === 200 && done2.json.total === 8000, 'Второй заказ завершён (8000)');

    // предварительный отчёт: 20000 / 8000 / 7000
    const prev = await req('GET', '/api/master/shift/preview', undefined, masterC);
    const t = prev.json.totals;
    ok(t.totalWorkCost === 20000 && t.accrued === 8000 && t.fixedPayment === 1000 && t.payout === 7000,
      `Формулы ТЗ: работы ${t.totalWorkCost} → начислено ${t.accrued} → к выплате ${t.payout} (ожидается 20000/8000/7000)`);

    // закрытие
    const close = await req('POST', '/api/master/shift/close', undefined, masterC);
    ok(close.status === 200 && close.json.report.totals.payout === 7000, 'Смена закрыта, отчёт зафиксирован (payout 7000)');
    const reportId = close.json.reportId;

    const close2 = await req('POST', '/api/master/shift/close', undefined, masterC);
    ok(close2.json.alreadyClosed === true && close2.json.reportId === reportId, 'Повторное закрытие не создаёт дубликат отчёта');

    // неизменяемость после изменения процента
    await req('POST', `/api/admin/masters/${fin.json.master.id}/rate`, { ratePercent: 50, effective_from: todayStr() }, adminC);
    const rep = await req('GET', `/api/master/shifts/${open.json.shiftId}/report`, undefined, masterC);
    ok(rep.json.report.totals.ratePercent === 40 && rep.json.report.totals.accrued === 8000 && rep.json.report.totals.payout === 7000,
      'Закрытая смена не пересчитывается после изменения процента (40% → 50%)');

    const hist = await req('GET', '/api/master/shifts/history', undefined, masterC);
    ok(hist.json.length === 1 && hist.json[0].payout === 7000, 'История закрытых смен доступна мастеру');

    // запрет закрытия смены с незавершённым заказом
    const mc2 = await req('POST', '/api/admin/masters', { name: 'Второй Мастер', phone: '+79009876543', password: 'master-pw-2', ratePercent: 30, fixedPayment: 500 }, adminC);
    const ml2 = await req('POST', '/api/auth/login', { phone: '+79009876543', password: 'master-pw-2' });
    master2C = cookieOf(ml2);
    await req('POST', '/api/master/shift/open', undefined, master2C);
    const ord3 = await req('POST', '/api/bookings', { name: 'Незавершённый', phone: '+79030005566', serviceId: svcA.id, date: day, time: slotsA[1] || slotsA[0] });
    await req('POST', `/api/master/orders/${ord3.json.booking.id}/status`, { status: 'arrived' }, master2C);
    await req('POST', `/api/master/orders/${ord3.json.booking.id}/status`, { status: 'in_progress' }, master2C);
    const closeBad = await req('POST', '/api/master/shift/close', undefined, master2C);
    ok(closeBad.status === 409 && Array.isArray(closeBad.json.problems), 'Закрытие смены с заказом «В работе» запрещено, мастер видит список проблемных заказов');
    await req('POST', `/api/master/orders/${ord3.json.booking.id}/complete`, { items: [{ serviceId: svcA.id, qty: 1 }] }, master2C);
    const closeOk = await req('POST', '/api/master/shift/close', undefined, master2C);
    ok(closeOk.status === 200, 'После завершения заказа смена закрывается');

    // мастер не видит чужие данные
    const foreignShift = await req('GET', `/api/master/shifts/${open.json.shiftId}/report`, undefined, master2C);
    ok(foreignShift.status === 404, 'Мастер не видит отчёты другого мастера');
    const adminByMaster = await req('GET', '/api/admin/dashboard', undefined, masterC);
    ok(adminByMaster.status === 403, 'Мастер не проходит в админ-API (403)');
  }

  console.log('\n=== 4. Администратор: записи, услуги, расписание, отчёты, оплата, уведомления ===');
  {
    const svc = (await req('GET', '/api/public')).json.services[0];
    const today = todayStr();
    const slots = (await req('GET', `/api/slots?date=${today}&serviceId=${svc.id}`)).json.slots;
    const ab = await req('POST', '/api/admin/bookings', { name: 'Админ Запись', phone: '+79050006677', serviceId: svc.id, date: today, time: slots[0], bindToClient: false }, adminC);
    ok(ab.status === 201, 'Администратор создал запись');
    const abId = ab.json.id;

    const edit = await req('PUT', `/api/admin/bookings/${abId}`, { name: 'Админ Запись 2' }, adminC);
    ok(edit.status === 200, 'Редактирование записи');
    const st = await req('POST', `/api/admin/bookings/${abId}/status`, { status: 'confirmed' }, adminC);
    ok(st.status === 200, 'Администратор подтвердил запись');

    // история изменений
    const det = await req('GET', `/api/admin/bookings/${abId}`, undefined, adminC);
    ok(det.json.history.some(h => h.action === 'admin_booking_status'), 'История изменений записи ведётся (журнал)');

    // услуги: добавить/скрыть
    const ns = await req('POST', '/api/admin/services', { name: 'Тестовая услуга', price: 777, duration_min: 25, price_prefix: 'exact' }, adminC);
    ok(ns.status === 201, 'Услуга добавлена');
    const nsId = ns.json.id;
    const hide = await req('PUT', `/api/admin/services/${nsId}`, { active: false }, adminC);
    const pub2 = (await req('GET', '/api/public')).json;
    ok(hide.status === 200 && !pub2.services.some(s => s.id === nsId), 'Архивная услуга скрыта с сайта');
    const del = await req('DELETE', `/api/admin/services/${svc.id}`, undefined, adminC);
    ok(del.status === 409, 'Удаление используемой услуги запрещено (предложено архивировать)');

    // расписание
    const sch = await req('PUT', '/api/admin/schedule', { work_start: '08:00', work_end: '22:00' }, adminC);
    ok(sch.status === 200 && Array.isArray(sch.json.warnings), 'Рабочие часы изменены; конфликтные записи возвращаются списком, а не удаляются');
    const exDate = addDaysISO(today, 25);
    const ex = await req('POST', '/api/admin/schedule/exceptions', { date: exDate, kind: 'closed', note: 'Праздник' }, adminC);
    ok(ex.status === 200, 'Исключение расписания добавлено');
    const closed = await req('GET', `/api/slots?date=${exDate}&serviceId=${svc.id}`);
    ok(closed.json.closed === true, 'Закрытый день недоступен для записи');
    const delEx = await req('DELETE', `/api/admin/schedule/exceptions/${ex.json.id}`, undefined, adminC);
    ok(delEx.status === 200, 'Исключение удалено');
    await req('PUT', '/api/admin/schedule', { work_start: '09:00', work_end: '21:00' }, adminC);

    // финансы
    const fin = await req('GET', '/api/admin/reports/finance?period=all', undefined, adminC);
    const sergey = fin.json.byMaster.find(m => m.master_name === 'Сергей Мастеров');
    ok(sergey && sergey.totalWorkCost === 20000 && sergey.accrued === 8000 && sergey.payout === 7000, 'Отчёт по мастеру: 20000/8000/7000');
    ok(fin.json.totals.payout >= 7000, 'Сводные показатели за период рассчитаны');
    const csv = await fetch(B + '/api/admin/reports/finance.csv?period=all', { headers: { Cookie: adminC, 'X-Requested-With': 'XMLHttpRequest' } });
    const csvText = await csv.text();
    ok(csv.status === 200 && csvText.includes('Сергей Мастеров') && csvText.includes('ИТОГО'), 'Экспорт CSV работает');

    // смены и отчёты
    const shifts = await req('GET', '/api/admin/shifts', undefined, adminC);
    ok(shifts.json.length >= 2, 'Администратор видит все смены');
    const rep = await req('GET', `/api/admin/shifts/${shifts.json.find(s => s.status === 'closed').id}/report`, undefined, adminC);
    ok(rep.status === 200 && rep.json.report.totals.ordersCount === 2, 'Отчёт закрытой смены с расшифровкой доступен администратору');

    // оплата
    const pay = await req('GET', '/api/admin/payment', undefined, adminC);
    ok(pay.json.length === 6 && pay.json.find(p => p.code === 'cash').is_enabled && !pay.json.find(p => p.code === 'yookassa').is_enabled, 'Раздел «Оплата»: наличные включены, интеграции выключены');
    const enableNoKeys = await req('PUT', '/api/admin/payment/yookassa', { is_enabled: true }, adminC);
    ok(enableNoKeys.status === 400, 'Включить ЮKassa без ключей нельзя');
    const testCash = await req('POST', '/api/admin/payment/cash/test', {}, adminC);
    ok(testCash.json.ok === true, 'Проверка наличных: без провайдера');
    const testYk = await req('POST', '/api/admin/payment/yookassa/test', {}, adminC);
    ok(testYk.json.ok === false && !testYk.json.configured, 'Проверка ЮKassa честно сообщает о неподключённом провайдере');

    // уведомления
    const nf = await req('GET', '/api/admin/notifications', undefined, adminC);
    ok(nf.json.channels.email.configured === false && nf.json.channels.telegram.configured === false, 'Каналы уведомлений показаны как «не настроены»');
    const drain = await req('POST', '/api/admin/notifications/drain', {}, adminC);
    ok(drain.json.summary.sent === 0 && drain.json.summary.no_provider > 0, 'Отправка очереди не имитирует успех: все события «нет провайдера»');

    // журнал
    const log = await req('GET', '/api/admin/log', undefined, adminC);
    ok(log.json.length > 10 && log.json.some(l => l.action === 'shift_close'), 'Журнал действий заполняется');

    // настройки сайта
    const setp = await req('PUT', '/api/admin/settings', { phone: '+7 (861) 111-22-33' }, adminC);
    ok(setp.status === 200, 'Настройки сайта сохранены');
    const pubCheck = (await req('GET', '/api/public')).json;
    ok(pubCheck.settings.phone === '+7 (861) 111-22-33', 'Телефон отображается на публичном сайте');
    await req('PUT', '/api/admin/settings', { phone: '' }, adminC);

    // настройки мастеров: история
    const masters = await req('GET', '/api/admin/masters', undefined, adminC);
    const m1 = masters.json.find(m => m.name === 'Сергей Мастеров');
    const hist = await req('GET', `/api/admin/masters/${m1.id}/settings-history`, undefined, adminC);
    ok(hist.json.rates.length === 2 && hist.json.rates[0].rate_percent === 50, 'История процентов сохраняется (40% и 50%)');
  }

  console.log('\n=== 5. Сохранение данных после перезапуска сервера ===');
  {
    await stopServer();
    startServer();
    await waitHealth();
    const me = await req('GET', '/api/auth/me', undefined, clientC);
    ok(me.json.user && me.json.user.role === 'client', 'Сессия клиента действует после перезапуска (SQLite-сессии)');
    const up = await req('GET', '/api/client/bookings/upcoming', undefined, clientC);
    ok(up.json.length >= 1, 'Записи клиента сохранились');
    const hist = await req('GET', '/api/master/shifts/history', undefined, masterC);
    ok(hist.json.length >= 1 && hist.json[0].payout === 7000, 'Финансовая история смен сохранилась');
    const svcAll = await req('GET', '/api/admin/services', undefined, adminC);
    ok(svcAll.json.length >= 7, 'Услуги сохранились (включая архивную)');
  }

  console.log(`\n========================================`);
  console.log(`ИТОГО: пройдено ${passed}, провалено ${failed}`);
  await stopServer();
  process.exit(failed ? 1 : 0);
}

function addMin(time, min) {
  const m = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + min;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

// бронирует первый реально свободный слот (перебор), возвращает booking или null
async function bookFirstFree(serviceId, date, name, phone) {
  const slots = (await req('GET', `/api/slots?date=${date}&serviceId=${serviceId}`)).json.slots;
  for (const t of slots) {
    const r = await req('POST', '/api/bookings', { name, phone, serviceId, date, time: t });
    if (r.status === 201) return r.json.booking;
  }
  return null;
}

main().catch(async e => {
  console.error('КРИТИЧЕСКАЯ ОШИБКА ТЕСТОВ:', e);
  await stopServer();
  process.exit(1);
});
