// Кабинет мастера: смена, заказы, статусы, завершение заказов, финансы с расшифровкой,
// закрытие смены с проверками и неизменяемый отчёт.
'use strict';

initHeader();

let me = null;

(async () => {
  const r = await api('/api/auth/me').catch(() => ({ user: null }));
  if (r.user && r.user.role === 'master') enterCab(r.user);
  else showAuth();
})();

function showAuth() {
  el('authSection').classList.remove('hidden');
  el('cabSection').classList.add('hidden');
  el('logoutBtn').classList.add('hidden');
}
el('loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  el('loginErr').textContent = '';
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: { phone: el('loginPhone').value.trim(), password: el('loginPassword').value } });
    if (r.user.role !== 'master') { el('loginErr').textContent = 'Это кабинет мастеров.'; return; }
    enterCab(r.user);
  } catch (err) { el('loginErr').textContent = err.message; }
});
el('logoutBtn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  me = null;
  showAuth();
});

function enterCab(user) {
  me = user;
  el('authSection').classList.add('hidden');
  el('cabSection').classList.remove('hidden');
  el('logoutBtn').classList.remove('hidden');
  el('whoBox').hidden = false;
  el('whoName').textContent = user.name;
  refresh();
}

async function refresh() {
  const data = await api('/api/master/orders');
  const info = await api('/api/master/me');
  renderHead(info);
  renderTop(data);
  renderFinance(data.summary);
  renderActions(data);
  renderOrders(data);
  loadSchedule();
  loadHistory();
}

el('newOrder').addEventListener('click', () => newOrderModal());

/* ---------- Мой график (смены задаёт администратор) ---------- */
const addDaysM = (ds, n) => { const [y, m, d] = ds.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
async function loadSchedule() {
  const box = el('mySchedule');
  try {
    const d = await api('/api/master/schedule');
    const byDate = Object.fromEntries(d.entries.map(e => [e.date, e]));
    const chips = [...Array(14)].map((_, i) => addDaysM(d.from, i)).map(ds => {
      const e = byDate[ds];
      const [, mm, dd] = ds.split('-');
      const label = `${WD[new Date(ds + 'T00:00:00Z').getUTCDay()]} ${Number(dd)}.${mm}`;
      const isToday = ds === d.from;
      if (e && !e.is_day_off) return `<span class="date-chip static acc${isToday ? ' selected' : ''}"><b>${label}</b><span>${e.start_time.slice(0, 5)}–${e.end_time.slice(0, 5)}${e.note ? ' · ' + esc(e.note) : ''}</span></span>`;
      if (e) return `<span class="date-chip static off${isToday ? ' selected' : ''}"><b>${label}</b><span>выходной</span></span>`;
      return `<span class="date-chip static${isToday ? ' selected' : ''}"><b>${label}</b><span>не задана</span></span>`;
    }).join('');
    box.innerHTML = chips + `<span class="muted small" style="align-self:center;max-width:280px">Смены задаёт администратор. В запланированную смену заказы закрепляются за вами автоматически.</span>`;
  } catch {
    box.innerHTML = `<p class="muted">График временно недоступен.</p>`;
  }
}

/* ---------- Создание заказа мастером (телефон / лично) ---------- */
async function newOrderModal() {
  let services;
  try { services = (await api('/api/public')).services; }
  catch { services = []; }
  const today = todayStr();
  const m = openModal(`
    <h3>Новый заказ</h3>
    <p class="modal-sub">Заказ, поступивший по телефону или от клиента в мастерской. Он сразу закрепляется за вами; проверяется занятость поста.</p>
    <div class="form-grid one">
      <label class="field">Источник заказа<select id="noChan"><option value="phone">📞 Заказ по телефону</option><option value="walkin">🚗 Клиент пришёл лично</option></select></label>
      <div class="field">Услуги (можно выбрать несколько)
        ${svcMultiList(services, [], 'noSvc')}
      </div>
      <label class="field">Дата<input type="date" id="noDate" value="${today}" min="${today}"></label>
      <label class="field">Время (пусто = «сейчас»)<input type="time" id="noTime" step="300"></label>
      <label class="field">Имя клиента<input id="noName" maxlength="80"></label>
      <label class="field">Телефон<input id="noPhone" inputmode="tel" maxlength="20" placeholder="+7 (___) ___-__-__"></label>
      <label class="field">Авто<input id="noVehicle" maxlength="60"></label>
      <label class="field">Комментарий<textarea id="noComment" rows="2" maxlength="500"></textarea></label>
    </div>
    <p class="form-error" id="noErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="noOk">Создать заказ</button></div>`);
  initPhoneMask(m.el.querySelector('#noPhone'));
  const getSelected = wireSvcMultiList(m.el, 'noSvc');
  m.el.querySelector('#noOk').addEventListener('click', async () => {
    const ids = getSelected();
    if (!ids.length) { m.el.querySelector('#noErr').textContent = 'Выберите хотя бы одну услугу'; return; }
    try {
      const r = await api('/api/master/bookings', { method: 'POST', body: {
        channel: m.el.querySelector('#noChan').value,
        serviceIds: ids,
        date: m.el.querySelector('#noDate').value,
        time: m.el.querySelector('#noTime').value.slice(0, 5),
        name: m.el.querySelector('#noName').value.trim(),
        phone: m.el.querySelector('#noPhone').value.trim(),
        vehicle: m.el.querySelector('#noVehicle').value.trim(),
        comment: m.el.querySelector('#noComment').value.trim()
      } });
      m.close();
      toast(`Заказ №${r.booking.id} создан. ${r.message}`);
      refresh();
    } catch (e) { m.el.querySelector('#noErr').textContent = e.message; }
  });
}

/* ---------- Шапка и карточка смены ---------- */
function renderHead(info) {
  el('masterName').textContent = info.master.name;
  el('masterFinance').textContent = `Ваш процент: ${info.finance.ratePercent}% · фиксированный платёж: ${money(info.finance.fixedPayment)} (изменяется администратором)`;
}

function renderTop(data) {
  const s = data.summary;
  const box = el('topCards');
  if (!s) {
    el('shiftBtnBox').innerHTML = `<button class="btn primary" id="openShift">▶ Начать смену</button>`;
    el('openShift').addEventListener('click', openShift);
    box.innerHTML = `
      <div class="kpi accent"><div class="kpi-label">Смена</div><div class="kpi-value">Не начата</div>
      <div class="kpi-sub">Нажмите «Начать смену» перед первым заказом</div></div>
      <div class="kpi"><div class="kpi-label">Заказов на сегодня</div><div class="kpi-value">${data.orders.filter(o => o.date === data.today).length}</div></div>`;
    return;
  }
  el('shiftBtnBox').innerHTML = `<button class="btn danger" id="closeShift">■ Закрыть смену</button>`;
  el('closeShift').addEventListener('click', closeShift);
  box.innerHTML = `
    <div class="kpi accent"><div class="kpi-label">Смена открыта</div><div class="kpi-value">${s.startedAt.slice(11)}</div>
      <div class="kpi-sub">Начало: ${fmtDT(s.startedAt)} · Настройки на момент начала: ${s.rateStart}% / ${money(s.paymentStart)}</div></div>
    <div class="kpi"><div class="kpi-label">Выполнено заказов</div><div class="kpi-value">${s.ordersDone}</div></div>
    <div class="kpi"><div class="kpi-label">Стоимость работ</div><div class="kpi-value">${money(s.totalWork)}</div></div>
    <div class="kpi"><div class="kpi-label">К выплате (предварительно)</div><div class="kpi-value acc">${money(s.payout)}</div>
      <div class="kpi-sub">${s.ratePercent}% от работ минус фиксированный платёж</div></div>`;
}

/* ---------- Финансовый блок: каждый показатель отдельно (ТЗ 7.4/16.2) ---------- */
function renderFinance(s) {
  const box = el('moneyLines');
  if (!s) { box.innerHTML = `<p class="muted">Смена не начата — финансы появятся после начала смены.</p>`; return; }
  const rateLabel = s.status === 'closed' ? 'Применённый процент' : 'Действующий процент';
  box.innerHTML = `
    <div class="money-line"><span>1. Общая стоимость выполненных работ</span><span class="val">${money(s.totalWork)}</span></div>
    <div class="money-line"><span>2. ${rateLabel}</span><span class="val">${s.ratePercent}%</span></div>
    <div class="money-line"><span>3. Начисленное вознаграждение (${s.ratePercent}% × ${money(s.totalWork)})</span><span class="val">${money(s.accrued)}</span></div>
    <div class="money-line"><span>4. Фиксированный платёж</span><span class="val">−${money(s.fixedPayment)}</span></div>
    <div class="money-line hl"><span>5. Итог к выплате «на руки»</span><span class="val">${money(s.payout)}</span></div>`;
}

function renderActions(data) {
  const box = el('actionBtns');
  if (!data.summary) { box.innerHTML = ''; return; }
  box.innerHTML = `
    <button class="btn ghost" id="previewBtn">Просмотреть отчёт</button>
    <button class="btn ghost" id="refreshBtn">Обновить</button>`;
  el('previewBtn').addEventListener('click', previewReport);
  el('refreshBtn').addEventListener('click', refresh);
}

/* ---------- Заказы ---------- */
function renderOrders(data) {
  const box = el('ordersList');
  if (!data.orders.length) { box.innerHTML = `<div class="empty">Заказов пока нет. Записи клиентов появятся здесь автоматически.</div>`; return; }
  box.innerHTML = data.orders.map(o => {
    const canTake = ['new', 'confirmed'].includes(o.status);
    const canArrive = canTake;
    const canStart = o.status === 'arrived';
    const canComplete = o.status === 'in_progress';
    return `
    <div class="order-row">
      <div class="o-head" data-open="${o.id}" style="cursor:pointer" title="Открыть детали заказа">
        <div>
          <div class="o-title">№${o.id} · ${esc(o.client_name)}</div>
          <div class="o-meta">
            <span>📅 ${fmtDate(o.date)}, ${o.start_time}–${o.end_time}</span>
            <span>🔧 ${esc(o.service_name)} (~${o.duration_min} мин)</span>
            <span>💰 ${o.items_total ? money(o.items_total) : `${money(o.price)}`}</span>
            <span>📞 ${fmtPhone(o.client_phone)}</span>
            ${o.vehicle ? `<span>🚗 ${esc(o.vehicle)}</span>` : ''}
            <span>${sourceTag(o.source)}</span>
          </div>
        </div>
        <div class="btn-row">${statusBadge(o.status)}</div>
      </div>
      ${o.items_text ? `<div class="o-comment">Выполнено: ${esc(o.items_text)}</div>` : ''}
      ${o.comment ? `<div class="o-comment">Комментарий клиента: ${esc(o.comment)}</div>` : ''}
      <div class="order-actions">
        <button class="btn ghost small" data-details="${o.id}">Детали заказа</button>
        ${canArrive && o.date === data.today ? `<button class="btn ghost small" data-arrive="${o.id}">Клиент прибыл</button>` : ''}
        ${canStart ? `<button class="btn primary small" data-start="${o.id}">▶ Взять в работу</button>` : ''}
        ${canComplete ? `<button class="btn primary small" data-complete="${o.id}">✓ Завершить заказ</button>` : ''}
        ${canTake && o.date === data.today ? `<button class="btn ghost small" data-noshow="${o.id}">Неявка</button>` : ''}
      </div>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-open], [data-details]').forEach(b => b.addEventListener('click', () => orderDetailsModal(Number(b.dataset.open ?? b.dataset.details))));
  box.querySelectorAll('[data-arrive]').forEach(b => b.addEventListener('click', () => setStatus(Number(b.dataset.arrive), 'arrived')));
  box.querySelectorAll('[data-start]').forEach(b => b.addEventListener('click', () => setStatus(Number(b.dataset.start), 'in_progress')));
  box.querySelectorAll('[data-noshow]').forEach(b => b.addEventListener('click', async () => {
    if (await confirmModal('Отметить неявку?', 'Клиент не прибыл в назначенное время. Интервал освобождается.', { okLabel: 'Неявка', danger: true }))
      setStatus(Number(b.dataset.noshow), 'no_show');
  }));
  box.querySelectorAll('[data-complete]').forEach(b => b.addEventListener('click', () => completeModal(Number(b.dataset.complete))));
}

async function setStatus(id, status) {
  try {
    await api(`/api/master/orders/${id}/status`, { method: 'POST', body: { status } });
    if (status === 'in_progress') toast('Заказ в работе — он привязан к вашей смене.');
    refresh();
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- Завершение заказа: подтверждение фактически выполненных услуг ---------- */
async function completeModal(id) {
  let services;
  try { services = (await api('/api/public')).services; }
  catch { services = []; }
  const m = openModal(`
    <h3>Завершение заказа №${id}</h3>
    <p class="modal-sub">Подтвердите фактически выполненные услуги — они зафиксируются в заказе с текущими ценами.</p>
    <div id="mItems">${services.map(s => `
      <div class="checkline" style="padding:8px 0;border-bottom:1px dashed var(--line)">
        <input type="checkbox" id="chk${s.id}" data-sid="${s.id}" data-price="${s.price}">
        <label for="chk${s.id}" style="flex:1"><b>${esc(s.name)}</b> — ${money(s.price)}</label>
        <input type="number" id="qty${s.id}" min="1" max="50" value="1" style="width:70px" data-qty="${s.id}" disabled>
      </div>`).join('')}</div>
    <div class="money-line hl mt"><span>Итого заказа</span><span class="val" id="mTotal">0 ₽</span></div>
    <p class="form-error" id="mErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="mOk">Завершить заказ</button></div>`);
  const recount = () => {
    let total = 0;
    m.el.querySelectorAll('[data-sid]').forEach(chk => {
      const qtyIn = m.el.querySelector(`[data-qty="${chk.dataset.sid}"]`);
      qtyIn.disabled = !chk.checked;
      if (chk.checked) total += Number(chk.dataset.price) * Math.max(1, Number(qtyIn.value) || 1);
    });
    m.el.querySelector('#mTotal').textContent = money(total);
  };
  m.el.querySelectorAll('[data-sid]').forEach(chk => chk.addEventListener('change', recount));
  m.el.querySelectorAll('[data-qty]').forEach(q => q.addEventListener('input', recount));
  m.el.querySelector('#mOk').addEventListener('click', async () => {
    const items = [];
    m.el.querySelectorAll('[data-sid]:checked').forEach(chk => {
      items.push({ serviceId: Number(chk.dataset.sid), qty: Math.max(1, Number(m.el.querySelector(`[data-qty="${chk.dataset.sid}"]`).value) || 1) });
    });
    if (!items.length) { m.el.querySelector('#mErr').textContent = 'Отметьте хотя бы одну услугу'; return; }
    try {
      const r = await api(`/api/master/orders/${id}/complete`, { method: 'POST', body: { items } });
      m.close();
      toast(`Заказ завершён. Итог: ${money(r.total)}`);
      refresh();
    } catch (e) { m.el.querySelector('#mErr').textContent = e.message; }
  });
}

/* ---------- Детали заказа: редактирование услуг/времени, состав работ, статусы ---------- */
async function orderDetailsModal(id, keepOpen) {
  let d, services = [];
  try {
    [d] = await Promise.all([api(`/api/master/orders/${id}`)]);
    try { services = (await api('/api/public')).services; } catch { /* услуги не критичны */ }
  } catch (e) { toast(e.message, 'err'); return; }
  const bk = d.booking;
  const ru = s => STATUS[s]?.ru || s;
  const editable = d.canEdit;
  const itemsHtml = d.items.length
    ? d.items.map(i => `<div class="flex-between" style="padding:6px 0;border-bottom:1px dashed var(--line)">
        <span>${esc(i.name)} × ${i.qty}</span>
        <span class="btn-row"><b>${money(i.price * i.qty)}</b>
        ${d.canEditItems && services.length ? `<button class="btn ghost small" data-rmitem="${i.id}">×</button>` : ''}</span></div>`).join('')
    : `<p class="muted small">Состав заказа — основная услуга «${esc(bk.service_name)}».</p>`;
  // для правки: активные услуги + уже входящие в заказ (даже архивные)
  const editSvcs = mergeServices(services, d.items);
  const preIds = d.items.length ? d.items.map(i => i.service_id) : [bk.service_id];
  const m = openModal(`
    <h3>Заказ №${bk.id} ${statusBadge(bk.status)}</h3>
    <p class="modal-sub">${sourceTag(bk.source)} · создан ${fmtDT(bk.created_at)}${bk.master_name ? ' · мастер: ' + esc(bk.master_name) : ''}</p>

    <div class="money-lines" style="margin-bottom:14px">
      <div class="money-line"><span>Клиент</span><span class="val">${esc(bk.client_name)} · ${fmtPhone(bk.client_phone)}</span></div>
      <div class="money-line"><span>Время</span><span class="val">${fmtDate(bk.date)}, ${bk.start_time}–${bk.end_time}</span></div>
      <div class="money-line"><span>Состав заказа</span><span class="val">${esc(d.items.map(i => i.name + (i.qty > 1 ? ' × ' + i.qty : '')).join(' + ') || bk.service_name)} · ${money(bk.price)}</span></div>
      ${bk.vehicle ? `<div class="money-line"><span>Авто</span><span class="val">${esc(bk.vehicle)}</span></div>` : ''}
      ${bk.comment ? `<div class="money-line"><span>Комментарий</span><span class="val">${esc(bk.comment)}</span></div>` : ''}
    </div>

    ${editable ? `
    <div class="eyebrow" style="margin-bottom:8px">Изменить запись (клиент передумал / опоздал)</div>
    <div class="form-grid one">
      <div class="field">Услуги заказа (отметьте нужный набор — время и цена пересчитаются)
        ${svcMultiList(editSvcs, preIds, 'odSvc')}
      </div>
      <div class="filters">
        <label class="field">Дата<input type="date" id="odDate" value="${bk.date}" min="${todayStr()}"></label>
        <label class="field">Время<input type="time" id="odTime" value="${bk.start_time}" step="300"></label>
      </div>
      <label class="field">Авто<input id="odVehicle" maxlength="60" value="${esc(bk.vehicle)}"></label>
      <label class="field">Комментарий<input id="odComment" maxlength="500" value="${esc(bk.comment)}"></label>
    </div>
    <div class="btn-row mt"><button class="btn primary small" id="odSave">Сохранить изменения</button></div>
    <p class="muted small">При изменении времени и состава проверяется занятость поста и график мастеров; заказ останется закреплён за вами, если график не назначит другой смены.</p>` : `<p class="muted small">Заказ в итоговом статусе — редактирование недоступно.</p>`}

    <div class="eyebrow" style="margin:16px 0 8px">Дополнительные работы${d.canEditItems && services.length ? ' (можно менять до завершения)' : ''}</div>
    <div id="odItems">${itemsHtml}</div>
    ${d.canEditItems && services.length ? `
    <div class="filters mt">
      <label class="field">Добавить работу<select id="odNewItem">${services.map(s => `<option value="${s.id}">${esc(s.name)} — ${money(s.price)}</option>`).join('')}</select></label>
      <label class="field">Кол-во<input type="number" id="odNewQty" min="1" max="50" value="1" style="width:80px"></label>
      <button class="btn ghost small" id="odAddItem" style="align-self:flex-end">+ Добавить</button>
    </div>` : ''}

    <div class="eyebrow" style="margin:16px 0 8px">Статус</div>
    <div class="btn-row" id="odTransitions">
      ${d.transitions.length ? d.transitions.map(s => `<button class="btn ${s === 'in_progress' ? 'primary' : 'ghost'} small" data-tr="${s}">${ru(s)}</button>`).join('') : `<p class="muted small">${bk.status === 'in_progress' ? 'Завершение — через «Завершить заказ»: подтверждение состава работ попадёт в отчёт смены.' : 'Итоговый статус — переходы недоступны.'}</p>`}
      ${bk.status === 'in_progress' ? `<button class="btn primary small" data-complete="${bk.id}">✓ Завершить заказ</button>` : ''}
    </div>
    <p class="form-error" id="odErr"></p>`, { wide: true });

  const refreshModal = () => { m.close(); orderDetailsModal(id, true); refresh(); };
  if (editable) {
    const getSel = wireSvcMultiList(m.el, 'odSvc');
    m.el.querySelector('#odSave').addEventListener('click', async () => {
      const ids = getSel();
      if (!ids.length) { m.el.querySelector('#odErr').textContent = 'Выберите хотя бы одну услугу'; return; }
      try {
        await api(`/api/master/orders/${id}`, { method: 'PUT', body: {
          serviceIds: ids,
          date: m.el.querySelector('#odDate')?.value || bk.date,
          time: m.el.querySelector('#odTime')?.value.slice(0, 5) || bk.start_time,
          vehicle: m.el.querySelector('#odVehicle')?.value.trim() ?? '',
          comment: m.el.querySelector('#odComment')?.value.trim() ?? ''
        } });
        toast('Заказ обновлён. Клиенту отправлено уведомление об изменении.');
        refreshModal();
      } catch (e) { m.el.querySelector('#odErr').textContent = e.message; }
    });
  }
  m.el.querySelectorAll('[data-rmitem]').forEach(b => b.addEventListener('click', async () => {
    try {
      const rest = d.items.filter(i => i.id !== Number(b.dataset.rmitem)).map(i => ({ serviceId: i.service_id, qty: i.qty }));
      await api(`/api/master/orders/${id}/items`, { method: 'PUT', body: { items: rest } });
      toast('Работа убрана из заказа');
      refreshModal();
    } catch (e) { m.el.querySelector('#odErr').textContent = e.message; }
  }));
  const addBtn = m.el.querySelector('#odAddItem');
  if (addBtn) addBtn.addEventListener('click', async () => {
    try {
      const sid = Number(m.el.querySelector('#odNewItem').value);
      const qty = Math.max(1, Number(m.el.querySelector('#odNewQty').value) || 1);
      const rest = d.items.map(i => ({ serviceId: i.service_id, qty: i.qty }));
      rest.push({ serviceId: sid, qty });
      await api(`/api/master/orders/${id}/items`, { method: 'PUT', body: { items: rest } });
      toast('Работа добавлена в заказ');
      refreshModal();
    } catch (e) { m.el.querySelector('#odErr').textContent = e.message; }
  });
  m.el.querySelectorAll('[data-tr]').forEach(b => b.addEventListener('click', async () => {
    try {
      await api(`/api/master/orders/${id}/status`, { method: 'POST', body: { status: b.dataset.tr } });
      toast('Статус обновлён: ' + (STATUS[b.dataset.tr]?.ru || b.dataset.tr));
      refreshModal();
    } catch (e) { m.el.querySelector('#odErr').textContent = e.message; }
  }));
  const compBtn = m.el.querySelector('[data-complete]');
  if (compBtn) compBtn.addEventListener('click', () => { m.close(); completeModal(id); });
}

/* ---------- Смена ---------- */
async function openShift() {
  try {
    await api('/api/master/shift/open', { method: 'POST' });
    toast('Смена открыта. Хорошей работы!');
    refresh();
  } catch (e) { toast(e.message, 'err'); }
}

async function closeShift() {
  const ok = await confirmModal('Закрыть смену?',
    'Система проверит незавершённые заказы. После закрытия сформируется неизменяемый отчёт с расшифровкой выплат.',
    { okLabel: 'Закрыть смену', danger: true });
  if (!ok) return;
  try {
    const r = await api('/api/master/shift/close', { method: 'POST' });
    if (r.alreadyClosed) { toast('Смена уже была закрыта ранее — показан сохранённый отчёт.'); }
    else toast('Смена закрыта. Отчёт сформирован.');
    reportModal(r.report, r.reportId);
    refresh();
  } catch (e) {
    if (e.data && e.data.problems && e.data.problems.length) {
      const list = e.data.problems.map(p => `<li>№${p.id} · ${esc(p.client_name)} · ${fmtDate(p.date)} ${p.start_time} · ${esc(p.service_name)} — «${esc(STATUS[p.status]?.ru || p.status)}»</li>`).join('');
      openModal(`<h3>Смену нельзя закрыть</h3><p class="modal-sub">${esc(e.message)}:</p><ul style="padding-left:18px;color:var(--muted);font-size:13.5px">${list}</ul>`);
    } else toast(e.message, 'err');
    refresh();
  }
}

async function previewReport() {
  try {
    const r = await api('/api/master/shift/preview');
    reportModal(r, null, true);
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- Отчёт (неизменяемый, с полной расшифровкой) ---------- */
function reportModal(rep, reportId, isPreview = false) {
  if (!rep) return;
  const orders = rep.orders.map(o => `
    <tr><td>№${o.id}</td><td>${o.time}</td><td>${esc(o.client)}</td><td>${o.items.map(i => esc(i.name) + (i.qty > 1 ? ` × ${i.qty}` : '')).join('; ')}</td><td class="num">${money(o.total)}</td></tr>`).join('');
  const cancelled = rep.cancelled.length ? `<h4>Отменённые заказы смены</h4><table><tr><th>№</th><th>Время</th><th>Клиент</th><th>Услуга</th><th>Статус</th></tr>
    ${rep.cancelled.map(o => `<tr><td>№${o.id}</td><td>${o.time}</td><td>${esc(o.client)}</td><td>${esc(o.service)}</td><td>${esc(o.status)}</td></tr>`).join('')}</table>` : '';
  const unfinished = rep.unfinished && rep.unfinished.length ? `<h4>Незавершённые (в момент отчёта)</h4><table><tr><th>№</th><th>Время</th><th>Клиент</th><th>Услуга</th><th>Статус</th></tr>
    ${rep.unfinished.map(o => `<tr><td>№${o.id}</td><td>${o.time}</td><td>${esc(o.client)}</td><td>${esc(o.service)}</td><td>${esc(o.status)}</td></tr>`).join('')}</table>` : '';
  const m = openModal(`
    <h3>${isPreview ? 'Предварительный отчёт' : 'Отчёт о закрытии смены'}${reportId ? ` · №${reportId}` : ''}</h3>
    <p class="modal-sub">${esc(rep.master.name)} · смена ${fmtDate(rep.date)} · ${rep.startedAt.slice(11)}–${rep.closedAt ? rep.closedAt.slice(11) : '…'} · продолжительность ${Math.floor(rep.durationMin / 60)} ч ${rep.durationMin % 60} мин</p>
    <div class="report-box">
      <h4>Заказы смены (${rep.totals.ordersCount})</h4>
      ${orders ? `<table><tr><th>№</th><th>Время</th><th>Клиент</th><th>Услуги</th><th>Стоимость</th></tr>${orders}</table>` : '<p class="muted">Выполненных заказов нет.</p>'}
      ${cancelled}${unfinished}
      <h4>Финансовая расшифровка</h4>
      <div class="r-total"><span>Общая стоимость выполненных работ</span><b>${money(rep.totals.totalWorkCost)}</b></div>
      <div class="r-total"><span>Процент вознаграждения</span><b>${rep.totals.ratePercent}%</b></div>
      <div class="r-total"><span>Начислено мастеру</span><b>${money(rep.totals.accrued)}</b></div>
      <div class="r-total"><span>Фиксированный платёж</span><b>−${money(rep.totals.fixedPayment)}</b></div>
      <div class="r-total"><span>Итог к выплате</span><b>${money(rep.totals.payout)}</b></div>
      ${isPreview ? '<p class="muted small mt">Это предварительный расчёт. При закрытии смены применяются настройки, действующие на момент закрытия.</p>' : '<p class="muted small mt">Отчёт зафиксирован в базе и не пересчитывается при изменении ставок.</p>'}
    </div>`, { wide: true });
  return m;
}

/* ---------- История закрытых смен ---------- */
async function loadHistory() {
  try {
    const rows = await api('/api/master/shifts/history');
    const box = el('shiftHistory');
    if (!rows.length) { box.innerHTML = `<div class="empty">Закрытых смен пока нет.</div>`; return; }
    box.innerHTML = `<div class="table-wrap"><table class="tbl">
      <thead><tr><th>Дата</th><th>Время</th><th>Заказов</th><th>Работы</th><th>Процент</th><th>Начислено</th><th>Фикс.</th><th>К выплате</th><th></th></tr></thead>
      <tbody>${rows.map(r => `
        <tr>
          <td>${fmtDate(r.started_at.slice(0, 10))}</td>
          <td>${r.started_at.slice(11)}–${r.closed_at ? r.closed_at.slice(11) : '…'}</td>
          <td>${r.orders_count ?? '—'}</td>
          <td class="num">${r.total_work_cost != null ? money(r.total_work_cost) : '—'}</td>
          <td>${r.rate_percent != null ? r.rate_percent + '%' : '—'}</td>
          <td>${r.accrued != null ? money(r.accrued) : '—'}</td>
          <td>${r.fixed_payment != null ? money(r.fixed_payment) : '—'}</td>
          <td class="num" style="color:var(--accent)">${r.payout != null ? money(r.payout) : '—'}</td>
          <td><button class="btn ghost small" data-rep="${r.id}">Отчёт</button></td>
        </tr>`).join('')}</tbody>
    </table></div>`;
    box.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', async () => {
      try {
        const r = await api(`/api/master/shifts/${b.dataset.rep}/report`);
        reportModal(r.report, r.id);
      } catch (e) { toast(e.message, 'err'); }
    }));
  } catch (e) { /* не критично */ }
}
