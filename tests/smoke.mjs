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

    // Обзор: метрики дня реагируют на выполненные заказы (в т.ч. занятость поста после завершения)
    const dash = await req('GET', '/api/admin/dashboard', undefined, adminC);
    ok(dash.status === 200 && dash.json.totalBookings >= 2 && dash.json.totalDone >= 2, 'Обзор: «записей в системе» и «выполнено» считаются по всем данным');
    const ordToday = day === todayStr();
    ok(!ordToday || (dash.json.doneToday >= 2 && dash.json.revenueToday >= 20000), 'Обзор: выполнено сегодня + выручка за сегодня считаются');
    ok(!ordToday || (dash.json.busyMinutes >= 100 && dash.json.postLoadPercent > 0), `Обзор: занятость поста не обнуляется после выполнения (${dash.json?.busyMinutes} мин, ${dash.json?.postLoadPercent}%)`);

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

  console.log('\n=== 3b. Запись на будущую дату, выполненная сегодня: доход в день выполнения ===');
  {
    const mc = await req('POST', '/api/admin/masters', { name: 'Фёдор Будущих', phone: '+79001234599', password: 'master-pw-f' }, adminC);
    ok(mc.status === 201, 'Создан третий мастер');
    const m3C = cookieOf(await req('POST', '/api/auth/login', { phone: '+79001234599', password: 'master-pw-f' }));
    ok(m3C, 'Третий мастер вошёл');

    const open = await req('POST', '/api/master/shift/open', undefined, m3C);
    ok(open.status === 201, 'Третий мастер открыл смену');
    const pub = (await req('GET', '/api/public')).json;
    const svc = pub.services.find(s => s.name.includes('Снятие'));
    const future = addDaysISO(todayStr(), 2);
    const ord = await req('POST', '/api/master/bookings', { name: 'Вера Будущая', phone: '+79030009988', serviceIds: [svc.id], date: future, time: '11:00', channel: 'phone' }, m3C);
    ok(ord.status === 201 && ord.json.booking.date === future, `Мастер создал запись на будущую дату ${future}`, `статус ${ord.status}: ${JSON.stringify(ord.json).slice(0, 220)}`);
    // ещё одна активная запись на завтра — для проверки подсказки «записи на будущие даты»
    const ord2 = await req('POST', '/api/master/bookings', { name: 'Ольга Активная', phone: '+79030007766', serviceIds: [svc.id], date: addDaysISO(todayStr(), 1), time: '12:00', channel: 'phone' }, m3C);
    ok(ord2.status === 201, 'Вторая запись на завтра остаётся активной');
    await req('POST', `/api/master/orders/${ord.json.booking.id}/status`, { status: 'arrived' }, m3C);
    await req('POST', `/api/master/orders/${ord.json.booking.id}/status`, { status: 'in_progress' }, m3C);
    const doneF = await req('POST', `/api/master/orders/${ord.json.booking.id}/complete`, { items: [{ serviceId: svc.id, qty: 1 }] }, m3C);
    ok(doneF.status === 200, `Заказ выполнен сегодня, сумма ${doneF.json?.total} (запись была на ${future})`);

    const dash = await req('GET', '/api/admin/dashboard', undefined, adminC);
    ok(dash.json.doneToday >= 1 && dash.json.revenueToday >= (doneF.json.total || 0), 'Обзор: «выполнено сегодня» и «выручка за сегодня» считают по дню выполнения');
    const an = await req('GET', '/api/admin/analytics?days=30', undefined, adminC);
    const pt = an.json.series.find(s => s.date === todayStr());
    ok(pt && pt.revenue >= (doneF.json.total || 0), `График: доход за сегодня ${pt?.revenue} ₽ виден, хотя запись была на ${future}`);
    ok(an.json.futureBookings >= 1 && an.json.nearestFuture, `Аналитика отдаёт активные записи на будущие даты (${an.json.futureBookings}, ближайшая ${an.json.nearestFuture})`);

    const cl = await req('POST', '/api/master/shift/close', undefined, m3C);
    ok(cl.status === 200, 'Смена третьего мастера закрыта');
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
    const rep = await req('GET', `/api/admin/shifts/${shifts.json.find(s => s.status === 'closed' && s.master_name === 'Сергей Мастеров').id}/report`, undefined, adminC);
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

  console.log('\n=== 5. График мастеров: смены, привязка заказов, заказы мастера, маска +7 ===');
  {
    const today = todayStr();
    const monday = d => { const dt = new Date(d + 'T00:00:00Z'); return addDaysISO(d, -((dt.getUTCDay() + 6) % 7)); };
    const svc = (await req('GET', '/api/public')).json.services[0]; // 30 мин
    const masters = await req('GET', '/api/admin/masters', undefined, adminC);
    const m1 = masters.json.find(m => m.name === 'Сергей Мастеров');

    // --- маска телефона на сервере: ведущая 8 → +7, 10 цифр → +7, мусор отклоняется ---
    const maskDate = addDaysISO(today, 26);
    const mask1 = await req('POST', '/api/bookings', { name: 'Маска Восемь', phone: '89181234567', serviceId: svc.id, date: maskDate, time: '09:00' });
    ok(mask1.status === 201 && mask1.json.booking.client_phone === '79181234567', 'Телефон «8918…» нормализуется в +7 (7918…)');
    const mask2 = await req('POST', '/api/admin/bookings', { name: 'Маска Десять', phone: '918 123 45 67', serviceId: svc.id, date: maskDate, time: '09:30', bindToClient: false }, adminC);
    ok(mask2.status === 201, 'Телефон из 10 цифр дополняется кодом +7');
    const badPhone = await req('POST', '/api/bookings', { name: 'X', phone: '12345', serviceId: svc.id, date: maskDate, time: '09:30' });
    ok(badPhone.status === 400, 'Некорректный телефон отклонён');

    // --- график мастеров: гибкая смена и выходной ---
    const day = addDaysISO(today, 20);
    const setShift = await req('POST', '/api/admin/master-schedule', { masterId: m1.id, date: day, start_time: '10:00', end_time: '18:00', note: 'гибкая смена' }, adminC);
    ok(setShift.status === 200, 'Администратор задал гибкую смену мастера 10:00–18:00');
    const week = await req('GET', `/api/admin/master-schedule?from=${day}`, undefined, adminC);
    ok(week.json.entries.some(e => e.master_id === m1.id && e.date === day && e.start_time === '10:00' && e.end_time === '18:00'), 'Смена видна в сетке недели');
    const setOff = await req('POST', '/api/admin/master-schedule', { masterId: m1.id, date: addDaysISO(day, 1), is_day_off: true }, adminC);
    ok(setOff.status === 200, 'Администратор отметил выходной день');
    const badShift = await req('POST', '/api/admin/master-schedule', { masterId: m1.id, date: day, start_time: '18:00', end_time: '10:00' }, adminC);
    ok(badShift.status === 400, 'Смена с началом позже конца отклонена');

    // --- слоты ограничиваются сменой из графика ---
    const slots = (await req('GET', `/api/slots?date=${day}&serviceId=${svc.id}`)).json.slots;
    ok(slots.length > 0 && slots[0] === '10:00' && addMin(slots[slots.length - 1], svc.duration_min) <= '18:00',
      'Слоты на день рассчитываются в границах запланированной смены (10:00–18:00)');
    ok(!slots.includes('09:45') && !slots.includes('18:00'), 'Интервалы вне смены не предлагаются');

    // --- заказ с сайта автоматически привязывается к смене мастера ---
    const t0 = slots[0];
    const auto = await req('POST', '/api/bookings', { name: 'График Клиент', phone: '+7 (905) 123-45-67', serviceId: svc.id, date: day, time: t0 });
    ok(auto.status === 201 && auto.json.booking.master_id === m1.id && auto.json.booking.master_schedule_id,
      'Заказ закреплён за мастером по графику (master_id + смена)');
    const outside = await req('POST', '/api/bookings', { name: 'Вне Смены', phone: '+79050000001', serviceId: svc.id, date: day, time: '20:00' });
    ok(outside.status === 409, 'Запись вне запланированных смен отклонена (409)', `статус ${outside.status}: ${JSON.stringify(outside.json)}`);

    // --- копирование недели графика ---
    const cp = await req('POST', '/api/admin/master-schedule/copy-week', { from: monday(day), to: addDaysISO(monday(day), 7) }, adminC);
    ok(cp.status === 200 && cp.json.copied >= 1, `Копирование недели: ${cp.json.copied} записей перенесено`);
    const week2 = await req('GET', `/api/admin/master-schedule?from=${addDaysISO(monday(day), 7)}`, undefined, adminC);
    ok(week2.json.entries.some(e => e.master_id === m1.id && e.date === addDaysISO(day, 7) && e.start_time === '10:00'), 'Смена появилась и на следующей неделе');

    // --- мастер видит свой график (кабинет показывает 14 дней) ---
    const nearDay = addDaysISO(today, 5);
    const near = await req('POST', '/api/admin/master-schedule', { masterId: m1.id, date: nearDay, start_time: '09:00', end_time: '15:00', note: 'обычная смена' }, adminC);
    ok(near.status === 200, 'Администратор задал смену в пределах двух недель');
    const mySched = await req('GET', '/api/master/schedule', undefined, masterC);
    ok(mySched.status === 200 && mySched.json.entries.some(e => e.date === nearDay && !e.is_day_off && e.start_time === '09:00'),
      'Мастер видит свои смены в кабинете');

    // --- мастер создаёт заказ по телефону ---
    const phoneDay = addDaysISO(today, 22);
    const ord = await req('POST', '/api/master/bookings', { channel: 'phone', name: 'Позвонил Клиент', phone: '89187776655', serviceId: svc.id, date: phoneDay, time: '11:00', comment: 'звонок', vehicle: 'Lada Vesta' }, masterC);
    ok(ord.status === 201 && ord.json.booking.source === 'phone' && ord.json.booking.master_id === m1.id && ord.json.booking.status === 'confirmed',
      'Мастер создал заказ по телефону (источник «phone», статус «Подтверждена», закреплён за ним)');
    const conflictOrd = await req('POST', '/api/master/bookings', { channel: 'phone', name: 'Второй', phone: '+79187776655', serviceId: svc.id, date: phoneDay, time: '11:15' }, masterC);
    ok(conflictOrd.status === 409, 'Пересекающийся заказ мастера отклоняется (409)');

    // --- заказ «лично, сейчас» (без времени) ---
    const walkin = await req('POST', '/api/master/bookings', { channel: 'walkin', name: 'Пришёл Сам', phone: '+79081112233', serviceId: svc.id, date: addDaysISO(today, 23) }, masterC);
    ok(walkin.status === 201 && walkin.json.booking.source === 'walkin' && /^\d{2}:\d{2}$/.test(walkin.json.booking.start_time),
      `Заказ «лично» создан со временем «сейчас» (${walkin.json?.booking?.start_time})`);

    // --- мастер видит свои заказы, включая привязанные графиком ---
    const myOrders = await req('GET', '/api/master/orders', undefined, masterC);
    ok(myOrders.json.orders.some(o => o.id === ord.json.booking.id) && myOrders.json.orders.some(o => o.id === auto.json.booking.id),
      'В списке заказов мастера: созданный им заказ и заказ, закреплённый графиком');

    // --- дни без графика работают по-старому (без привязки) ---
    const freeDay = addDaysISO(today, 24);
    const fb = await req('POST', '/api/bookings', { name: 'Без графика', phone: '+79050000002', serviceId: svc.id, date: freeDay, time: '09:00' });
    ok(fb.status === 201 && fb.json.booking.master_id === null, 'День без графика: пост работает по общим часам, заказ без мастера');

    // --- перенос записи пересчитывает привязку к мастеру ---
    await req('POST', '/api/admin/master-schedule', { masterId: m1.id, date: addDaysISO(day, 7), start_time: '12:00', end_time: '19:00' }, adminC);
    const rs = await req('POST', `/api/admin/bookings/${fb.json.booking.id}/reschedule`, { date: addDaysISO(day, 7), time: '13:00' }, adminC);
    const rsAfter = await req('GET', `/api/admin/bookings/${fb.json.booking.id}`, undefined, adminC);
    ok(rs.status === 200 && rsAfter.json.master_id === m1.id, 'После переноса заказ закрепился за мастером по графику новой даты');

    // --- отмена очищает привязку ---
    const cx = await req('POST', `/api/admin/bookings/${auto.json.booking.id}/status`, { status: 'cancelled_admin', reason: 'тест графика' }, adminC);
    const cxAfter = await req('GET', `/api/admin/bookings/${auto.json.booking.id}`, undefined, adminC);
    ok(cx.status === 200 && cxAfter.json.master_id === null && cxAfter.json.master_schedule_id === null, 'Отмена записи освобождает и мастера, и смену графика');

    // --- редактирование телефона записи с 8 ---
    const phEdit = await req('PUT', `/api/admin/bookings/${mask2.json.id}`, { phone: '89051112233' }, adminC);
    const phAfter = await req('GET', `/api/admin/bookings/${mask2.json.id}`, undefined, adminC);
    ok(phEdit.status === 200 && phAfter.json.client_phone === '79051112233', 'Редактирование телефона с ведущей 8 нормализуется');
  }

  console.log('\n=== 6. SMS-код, OAuth-сервисы, MAX/SMS-уведомления, редактирование заказа мастером ===');
  {
    const today = todayStr();

    // --- OAuth: без env-ключей провайдеры честно отключены ---
    const provs = await req('GET', '/api/auth/oauth/providers');
    ok(provs.status === 200 && provs.json.providers.length === 3 && provs.json.providers.every(p => !p.configured),
      'VK ID / Yandex ID / Госуслуги: 3 провайдера, без ключей — не настроены');
    const oaStart = await req('GET', '/api/auth/oauth/vkid/start');
    ok(oaStart.status === 503, 'Вход через VK ID без ключей отклоняется (503)');
    const oaBad = await req('GET', '/api/auth/oauth/unknown/start');
    ok(oaBad.status === 404, 'Неизвестный провайдер — 404');

    // --- SMS-код: выдача, неверный код, вход с созданием кабинета ---
    const rc1 = await req('POST', '/api/auth/request-code', { phone: '+7 (905) 000-00-10' });
    ok(rc1.status === 200 && /^\d{6}$/.test(rc1.json.dev_code || ''), 'Код входа выдан (dev-режим: код в ответе с пометкой)');
    const badCode = await req('POST', '/api/auth/login-code', { phone: '+79050000010', code: '000000' });
    ok(badCode.status === 401, 'Неверный код отклоняется (401)');
    const smsLogin = await req('POST', '/api/auth/login-code', { phone: '+79050000010', code: rc1.json.dev_code, name: 'Смс Клиент' });
    ok(smsLogin.status === 201 && smsLogin.json.user.role === 'client' && smsLogin.json.created === true,
      'Вход по коду: новый телефон автоматически создал кабинет клиента');
    const smsC = cookieOf(smsLogin);
    const meSms = await req('GET', '/api/auth/me', undefined, smsC);
    ok(meSms.json.user?.name === 'Смс Клиент' && meSms.json.user?.phone === '79050000010', 'Сессия после входа по SMS-коду активна');
    const rc2 = await req('POST', '/api/auth/request-code', { phone: '89050000010' });
    ok(rc2.status === 200 && rc2.json.dev_code, 'Повторный запрос кода (номер с ведущей 8 нормализуется)');
    const again = await req('POST', '/api/auth/login-code', { phone: '+79050000010', code: rc2.json.dev_code });
    ok(again.status === 200 && again.json.created === false, 'Повторный вход по коду не создаёт дубль кабинета');
    const rc3 = await req('POST', '/api/auth/login-code', { phone: '+79050000010', code: '12345' });
    ok(rc3.status === 400, 'Код не из 6 цифр отклоняется');
    // лимит: 5 запросов за 15 минут на IP+телефон, успех счётчик не сбрасывает
    let lastRc = null;
    for (let i = 0; i < 5; i++) lastRc = await req('POST', '/api/auth/request-code', { phone: '+79050000020' });
    ok(lastRc.status === 200, 'Пять запросов кода проходят');
    const rc6 = await req('POST', '/api/auth/request-code', { phone: '+79050000020' });
    ok(rc6.status === 429, `Шестой запрос кода ограничен (429, защита от расхода SMS)`);

    // --- MAX: привязка через вебхук бота ---
    await req('PUT', '/api/admin/notifications/settings', { notify_max_enabled: '1', notify_max_bot_link: 'https://max.ru/demo-bot' }, adminC);
    const nfCfg = await req('GET', '/api/admin/notifications', undefined, adminC);
    const secret = nfCfg.json.settings.notify_max_webhook_secret;
    ok(secret && secret.length >= 16, 'Секрет вебхука MAX сгенерирован');
    const link = await req('POST', '/api/client/max/link', undefined, smsC);
    ok(link.status === 200 && /^[A-F0-9]{6}$/.test(link.json.code || '') && link.json.bot_link === 'https://max.ru/demo-bot', 'Код привязки MAX выдан с ссылкой на бота');
    const wh = await req('POST', `/api/integrations/max/${secret}/webhook`, { update_type: 'message_created', payload: { message: { sender: { user_id: 777 }, text: '/start ' + link.json.code } } });
    ok(wh.status === 200 && wh.json.ok, 'Вебхук MAX подтвердил привязку');
    const whBad = await req('POST', '/api/integrations/max/wrong-secret/webhook', { payload: { message: { sender: { user_id: 1 }, text: '/start X' } } });
    ok(whBad.status === 404, 'Вебхук с неверным секретом не отвечает (404)');
    const maxSt = await req('GET', '/api/client/max/status', undefined, smsC);
    ok(maxSt.json.linked && maxSt.json.maxUserId === '777', 'MAX привязан к кабинету клиента');

    // --- уведомление клиенту о заказе: канал auto (MAX приоритетнее SMS), честный статус ---
    const svc = (await req('GET', '/api/public')).json.services[0]; // 30 мин
    const farDay = addDaysISO(today, 29); // дата без графика и заказов (в горизонте 30 дней)
    const book = await req('POST', '/api/bookings', { name: 'Смс Клиент', useProfile: true, serviceId: svc.id, date: farDay, time: '10:00' }, smsC);
    ok(book.status === 201 && book.json.booking.user_id === smsLogin.json.user.id, 'Клиент из SMS-кабинета записался через сайт', `статус ${book.status}: ${JSON.stringify(book.json).slice(0, 200)}`);
    const nf1 = await req('GET', '/api/admin/notifications', undefined, adminC);
    const autoRow = nf1.json.rows.find(r => r.channel === 'auto' && String(r.related_id) === String(book.json.booking.id));
    ok(Boolean(autoRow) && autoRow.target_user_id === smsLogin.json.user.id, 'Уведомление о записи поставлено в очередь (auto: MAX, иначе SMS)');
    const drain = await req('POST', '/api/admin/notifications/drain', undefined, adminC);
    ok(drain.status === 200 && drain.json.summary.no_provider >= 1, `Очередь обработана: без провайдера ${drain.json.summary.no_provider}, ошибок ${drain.json.summary.failed}`);
    const nf2 = await req('GET', '/api/admin/notifications', undefined, adminC);
    const autoRow2 = nf2.json.rows.find(r => r.channel === 'auto' && String(r.related_id) === String(book.json.booking.id));
    ok(autoRow2 && autoRow2.status === 'no_provider' && /MAX|SMS/i.test(autoRow2.error || ''),
      `Честный статус уведомления: «${(autoRow2?.error || '').slice(0, 70)}»`);

    // --- мастер: детали заказа и редактирование (услуги/время) ---
    const ordDay = addDaysISO(today, 28);
    const ord = await req('POST', '/api/master/bookings', { channel: 'phone', name: 'Редакт Клиент', phone: '+79060000001', serviceId: svc.id, date: ordDay, time: '11:00' }, masterC);
    ok(ord.status === 201, 'Мастер создал заказ для редактирования');
    const ordId = ord.json.booking.id;
    const det = await req('GET', `/api/master/orders/${ordId}`, undefined, masterC);
    ok(det.status === 200 && det.json.booking.id === ordId && det.json.canEdit === true && det.json.transitions.includes('arrived'),
      'Провал в заказ: детали, признак редактируемости и допустимые переходы статуса');
    const editTime = await req('PUT', `/api/master/orders/${ordId}`, { time: '12:00' }, masterC);
    ok(editTime.status === 200 && editTime.json.booking.start_time === '12:00' && editTime.json.booking.end_time === '12:30', 'Мастер изменил время записи');
    const svc2 = (await req('GET', '/api/public')).json.services[1]; // «Монтаж и демонтаж шин», 60 мин
    const editSvc = await req('PUT', `/api/master/orders/${ordId}`, { serviceId: svc2.id }, masterC);
    ok(editSvc.status === 200 && editSvc.json.booking.service_id === svc2.id && editSvc.json.booking.end_time === '13:00' && editSvc.json.booking.price === svc2.price,
      'Мастер изменил набор услуг: длительность, конец интервала и цена пересчитаны');
    const editItems = await req('PUT', `/api/master/orders/${ordId}/items`, { items: [{ serviceId: svc.id, qty: 2 }] }, masterC);
    ok(editItems.status === 200 && editItems.json.items.length === 1 && editItems.json.items[0].qty === 2, 'Мастер добавил дополнительные работы');
    // конфликт при переносе на занятое время
    await req('POST', '/api/master/bookings', { channel: 'walkin', name: 'Второй На Дату', phone: '+79060000002', serviceId: svc.id, date: ordDay, time: '14:00' }, masterC);
    const editConflict = await req('PUT', `/api/master/orders/${ordId}`, { time: '14:00' }, masterC);
    ok(editConflict.status === 409, 'Перенос на пересекающийся интервал отклонён (409)');
    // чужой заказ недоступен
    const alienGet = await req('GET', `/api/master/orders/${ordId}`, undefined, master2C);
    ok(alienGet.status === 404, 'Мастер не видит чужой заказ (404)');
    const alienPut = await req('PUT', `/api/master/orders/${ordId}`, { time: '15:00' }, master2C);
    ok(alienPut.status === 404, 'Мастер не может редактировать чужой заказ (404)');
    // итоговый статус не редактируется
    await req('POST', `/api/master/orders/${ordId}/status`, { status: 'arrived' }, masterC);
    const noshow = await req('POST', `/api/master/orders/${ordId}/status`, { status: 'no_show' }, masterC);
    ok(noshow.status === 200, 'Мастер перевёл заказ в неявку');
    const editTerminal = await req('PUT', `/api/master/orders/${ordId}`, { time: '15:00' }, masterC);
    ok(editTerminal.status === 409, 'Заказ в итоговом статусе не редактируется (409)');
  }

  console.log('\n=== 6.5 Несколько услуг в заказе и график аналитики ===');
  {
    const pub = (await req('GET', '/api/public')).json;
    const svcA = pub.services.find(s => s.name.includes('Снятие')); // 30 мин
    const svcB = pub.services.find(s => s.name.includes('Балансировка')); // 40 мин
    const priceSum = svcA.price + svcB.price;
    const farDay = addDaysISO(todayStr(), 26);
    const day27 = addDaysISO(todayStr(), 27);

    // слоты по набору услуг и по явной длительности
    const slotsMulti = await req('GET', `/api/slots?date=${farDay}&serviceIds=${svcA.id},${svcB.id}`);
    ok(slotsMulti.status === 200 && slotsMulti.json.duration_min === 70, 'Слоты считаются по сумме длительностей выбранных услуг (70 мин)');
    const slotsDur = await req('GET', `/api/slots?date=${farDay}&duration=45`);
    ok(slotsDur.status === 200 && slotsDur.json.duration_min === 45, 'Слоты по явной длительности (duration=45)');

    // мультизаказ с сайта: цена/длительность = суммы, состав в order_items
    const mb = await req('POST', '/api/bookings', { name: 'Мульти Клиент', useProfile: true, serviceIds: [svcA.id, svcB.id], date: farDay, time: '10:00' }, clientC);
    ok(mb.status === 201 && mb.json.booking.price === priceSum && mb.json.booking.duration_min === 70,
      `Мультизаказ с сайта: цена ${mb.json?.booking?.price} (ожидается ${priceSum}) и длительность ${mb.json?.booking?.duration_min} (ожидается 70)`);
    ok(Array.isArray(mb.json.booking.items) && mb.json.booking.items.length === 2, 'Состав мультизаказа: две позиции в order_items');
    const mbId = mb.json.booking.id;

    const cross = await req('POST', '/api/bookings', { name: 'Пересечение Клиент', phone: '+79050000778', serviceId: svcA.id, date: farDay, time: addMin('10:00', 15) });
    ok(cross.status === 409, 'Пересечение с мультизаказом по суммарному интервалу отклонено (409)');

    // кабинет клиента: состав виден, перенос сохраняет суммарную длительность
    const upRow = (await req('GET', '/api/client/bookings/upcoming', undefined, clientC)).json.find(x => x.id === mbId);
    ok(upRow && upRow.items_count === 2 && (upRow.items_text || '').includes(';'), 'Клиентский кабинет показывает состав мультизаказа');
    const rs = await req('POST', `/api/client/bookings/${mbId}/reschedule`, { date: farDay, time: '12:00' }, clientC);
    ok(rs.status === 200 && rs.json.booking.duration_min === 70 && rs.json.booking.end_time === '13:10', 'Перенос мультизаказа сохраняет суммарную длительность (12:00–13:10)');

    // мастер: заказ из двух услуг, затем правка состава.
    // На day27 действует смена мастера 12:00–19:00 (из секции 5) — заказ в её границах.
    const ord = await req('POST', '/api/master/bookings', { channel: 'phone', name: 'Мульти От Мастера', phone: '+79050000779', serviceIds: [svcB.id, svcA.id], date: day27, time: '14:00' }, masterC);
    ok(ord.status === 201 && ord.json.booking.price === priceSum && ord.json.booking.duration_min === 70 && ord.json.booking.items.length === 2,
      'Мастер создал заказ из двух услуг (цена/длительность — суммы, состав записан)');
    const editSet = await req('PUT', `/api/master/orders/${ord.json.booking.id}`, { serviceIds: [svcA.id] }, masterC);
    ok(editSet.status === 200 && editSet.json.booking.price === svcA.price && editSet.json.booking.duration_min === 30 && editSet.json.booking.end_time === '14:30',
      'Мастер изменил состав: цена/длительность/конец интервала пересчитаны',
      `статус ${editSet.status}: ${JSON.stringify(editSet.json).slice(0, 180)}`);
    const editEmpty = await req('PUT', `/api/master/orders/${ord.json.booking.id}`, { serviceIds: [] }, masterC);
    ok(editEmpty.status === 400, 'Пустой набор услуг отклоняется (400)');

    // админ: мультизаказ, правка со схлопыванием дублей
    const aMulti = await req('POST', '/api/admin/bookings', { name: 'Админ Мульти', phone: '+79050000780', serviceIds: [svcA.id, svcB.id], date: addDaysISO(todayStr(), 28), time: '09:00', bindToClient: false }, adminC);
    ok(aMulti.status === 201 && aMulti.json.price === priceSum && aMulti.json.duration_min === 70, 'Админ создал запись из двух услуг');
    const aEdit = await req('PUT', `/api/admin/bookings/${aMulti.json.id}`, { serviceIds: [svcB.id, svcA.id, svcA.id] }, adminC);
    ok(aEdit.status === 200, 'Админ изменил состав записи');
    const aAfter = await req('GET', `/api/admin/bookings/${aMulti.json.id}`, undefined, adminC);
    ok(aAfter.json.items.length === 2 && aAfter.json.duration_min === 70, 'Дубли услуг в составе схлопываются (2 уникальных позиции)');

    // аналитика: серии по дням и итоги
    const an = await req('GET', '/api/admin/analytics?days=30', undefined, adminC);
    ok(an.status === 200 && an.json.series.length === 30 && an.json.totals.orders >= 1 && an.json.totals.revenue > 0,
      `Аналитика: 30 дней, заказов ${an.json?.totals?.orders}, доход ${an.json?.totals?.revenue} ₽`);
    ok(an.json.totals.done > 0 && an.json.avgCheck > 0, 'Аналитика: выполненные заказы и средний чек считаются');
    const an7 = await req('GET', '/api/admin/analytics?days=7', undefined, adminC);
    ok(an7.status === 200 && an7.json.series.length === 7, 'Аналитика: период 7 дней');
    const anBad = await req('GET', '/api/admin/analytics?days=999', undefined, adminC);
    ok(anBad.status === 200 && anBad.json.days === 30, 'Некорректный период аналитики → значение по умолчанию (30)');
    const anAnon = await req('GET', '/api/admin/analytics?days=30');
    ok(anAnon.status === 401, 'Аналитика недоступна без авторизации');
  }

  console.log('\n=== 7. Сохранение данных после перезапуска сервера ===');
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
