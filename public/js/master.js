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
  loadHistory();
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
      <div class="o-head">
        <div>
          <div class="o-title">№${o.id} · ${esc(o.client_name)}</div>
          <div class="o-meta">
            <span>📅 ${fmtDate(o.date)}, ${o.start_time}–${o.end_time}</span>
            <span>🔧 ${esc(o.service_name)} (~${o.duration_min} мин)</span>
            <span>💰 ${o.items_total ? money(o.items_total) : `${money(o.price)}`}</span>
            <span>📞 ${fmtPhone(o.client_phone)}</span>
            ${o.vehicle ? `<span>🚗 ${esc(o.vehicle)}</span>` : ''}
          </div>
        </div>
        <div class="btn-row">${statusBadge(o.status)}</div>
      </div>
      ${o.items_text ? `<div class="o-comment">Выполнено: ${esc(o.items_text)}</div>` : ''}
      ${o.comment ? `<div class="o-comment">Комментарий клиента: ${esc(o.comment)}</div>` : ''}
      <div class="order-actions">
        ${canArrive && o.date === data.today ? `<button class="btn ghost small" data-arrive="${o.id}">Клиент прибыл</button>` : ''}
        ${canStart ? `<button class="btn primary small" data-start="${o.id}">▶ Взять в работу</button>` : ''}
        ${canComplete ? `<button class="btn primary small" data-complete="${o.id}">✓ Завершить заказ</button>` : ''}
        ${canTake && o.date === data.today ? `<button class="btn ghost small" data-noshow="${o.id}">Неявка</button>` : ''}
      </div>
    </div>`;
  }).join('');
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
