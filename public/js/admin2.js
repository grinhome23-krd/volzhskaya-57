// Административная панель, часть 2: мастера и настройки вознаграждения,
// смены и отчёты, финансовые отчёты + CSV, оплата, уведомления, журнал, настройки сайта.
'use strict';

/* ================================ МАСТЕРА ================================ */
A.sections.masters = async box => {
  const render = async () => {
    const rows = await api('/api/admin/masters');
    box.innerHTML = `
      <div class="cab-head"><h1>Мастера</h1><button class="btn primary" id="addMaster">+ Добавить мастера</button></div>
      ${rows.length ? `<div class="cab-grid">${rows.map(r => `
        <div class="kpi ${r.is_active ? '' : ''}" style="display:flex;flex-direction:column;gap:8px">
          <div class="flex-between"><b style="font-size:16px">${esc(r.name)}</b>
            ${r.is_active ? `<span class="tag acc">активен</span>` : `<span class="tag red">заблокирован</span>`}</div>
          <div class="muted small">${fmtPhone(r.phone)}</div>
          <div class="money-line"><span>Процент</span><span class="val">${r.ratePercent}%</span></div>
          <div class="money-line"><span>Фикс. платёж</span><span class="val">${money(r.fixedPayment)}</span></div>
          <div class="muted small">${r.open_shift_started_at ? '● Смена открыта с ' + fmtDT(r.open_shift_started_at) : 'Смена не открыта'} · заказов выполнено: ${r.orders_done} · на ${money(r.earned_total)}</div>
          <div class="btn-row">
            <button class="btn ghost small" data-rate="${r.id}" data-name="${esc(r.name)}">Процент</button>
            <button class="btn ghost small" data-pay="${r.id}" data-name="${esc(r.name)}">Платёж</button>
            <button class="btn ghost small" data-hist="${r.id}" data-name="${esc(r.name)}">История</button>
            <button class="btn ghost small" data-edit="${r.id}" data-name="${esc(r.name)}" data-phone="${esc(r.phone)}" data-active="${r.is_active}">✎</button>
            <button class="btn ghost small" data-reset="${r.id}" data-name="${esc(r.name)}">Пароль</button>
          </div>
        </div>`).join('')}</div>` : `<div class="empty">Мастеров нет. Добавьте первого сотрудника.</div>`}`;
    el('addMaster').addEventListener('click', addMasterModal);
    box.querySelectorAll('[data-rate]').forEach(b => b.addEventListener('click', () => rateModal(Number(b.dataset.rate), b.dataset.name, render)));
    box.querySelectorAll('[data-pay]').forEach(b => b.addEventListener('click', () => paymentModal(Number(b.dataset.pay), b.dataset.name, render)));
    box.querySelectorAll('[data-hist]').forEach(b => b.addEventListener('click', () => settingsHistoryModal(Number(b.dataset.hist), b.dataset.name)));
    box.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => masterEditModal(b.dataset, render)));
    box.querySelectorAll('[data-reset]').forEach(b => b.addEventListener('click', () => masterResetModal(Number(b.dataset.reset), b.dataset.name)));
  };
  await render();
};

function addMasterModal() {
  const m = openModal(`
    <h3>Новый мастер</h3>
    <div class="form-grid">
      <label class="field">Имя<input id="mName" maxlength="80"></label>
      <label class="field">Телефон<input id="mPhone" inputmode="tel" maxlength="20" placeholder="+7 (___) ___-__-__"></label>
      <label class="field">Пароль (от 6 символов)<input id="mPass" maxlength="100"></label>
      <label class="field">Процент, %<input id="mRate" type="number" min="0" max="100" step="1" value="40"></label>
      <label class="field">Фиксированный платёж, ₽<input id="mPay" type="number" min="0" step="100" value="0"></label>
    </div>
    <p class="muted small mt">Процент и платёж записываются в историю с датой начала действия «сегодня» — историю можно менять позже.</p>
    <p class="form-error" id="mErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="mOk">Создать</button></div>`);
  initPhoneMask(m.el.querySelector('#mPhone'));
  m.el.querySelector('#mOk').addEventListener('click', async () => {
    try {
      await api('/api/admin/masters', { method: 'POST', body: {
        name: m.el.querySelector('#mName').value.trim(),
        phone: m.el.querySelector('#mPhone').value.trim(),
        password: m.el.querySelector('#mPass').value,
        ratePercent: m.el.querySelector('#mRate').value === '' ? null : Number(m.el.querySelector('#mRate').value),
        fixedPayment: m.el.querySelector('#mPay').value === '' ? null : Number(m.el.querySelector('#mPay').value)
      } });
      m.close(); toast('Мастер создан. Передайте ему логин и пароль.'); A.route();
    } catch (e) { m.el.querySelector('#mErr').textContent = e.message; }
  });
}

function rateModal(id, name, after) {
  const m = openModal(`
    <h3>Процент вознаграждения — ${esc(name)}</h3>
    <p class="modal-sub">Значение записывается в историю с датой начала действия. Закрытые смены не пересчитываются.</p>
    <div class="form-grid">
      <label class="field">Процент, %<input id="rVal" type="number" min="0" max="100" step="1"></label>
      <label class="field">Действует с даты<input type="date" id="rFrom" value="${todayStr()}"></label>
    </div>
    <p class="form-error" id="rErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="rOk">Применить</button></div>`);
  m.el.querySelector('#rOk').addEventListener('click', async () => {
    try {
      await api(`/api/admin/masters/${id}/rate`, { method: 'POST', body: { ratePercent: Number(m.el.querySelector('#rVal').value), effective_from: m.el.querySelector('#rFrom').value } });
      m.close(); toast('Процент сохранён в истории.'); after();
    } catch (e) { m.el.querySelector('#rErr').textContent = e.message; }
  });
}

function paymentModal(id, name, after) {
  const m = openModal(`
    <h3>Фиксированный платёж — ${esc(name)}</h3>
    <p class="modal-sub">Индивидуальная сумма за расходы. Смена фиксирует платёж, действующий на момент закрытия.</p>
    <div class="form-grid">
      <label class="field">Сумма, ₽<input id="pVal" type="number" min="0" step="100"></label>
      <label class="field">Действует с даты<input type="date" id="pFrom" value="${todayStr()}"></label>
    </div>
    <p class="form-error" id="pErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="pOk">Применить</button></div>`);
  m.el.querySelector('#pOk').addEventListener('click', async () => {
    try {
      await api(`/api/admin/masters/${id}/fixed-payment`, { method: 'POST', body: { amount: Number(m.el.querySelector('#pVal').value), effective_from: m.el.querySelector('#pFrom').value } });
      m.close(); toast('Платёж сохранён в истории.'); after();
    } catch (e) { m.el.querySelector('#pErr').textContent = e.message; }
  });
}

async function settingsHistoryModal(id, name) {
  const h = await api(`/api/admin/masters/${id}/settings-history`);
  openModal(`
    <h3>История настроек — ${esc(name)}</h3>
    <h4 style="color:var(--accent);margin-top:14px">Проценты</h4>
    ${h.rates.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Процент</th><th>Действует с</th><th>Задано</th><th>Кем</th></tr></thead>
      <tbody>${h.rates.map(r => `<tr><td class="num">${r.rate_percent}%</td><td>${fmtDate(r.effective_from)}</td><td class="muted small">${fmtDT(r.created_at)}</td><td>${esc(r.set_by || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Не задавался</p>'}
    <h4 style="color:var(--accent);margin-top:16px">Фиксированные платежи</h4>
    ${h.payments.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Сумма</th><th>Действует с</th><th>Задано</th><th>Кем</th></tr></thead>
      <tbody>${h.payments.map(r => `<tr><td class="num">${money(r.amount)}</td><td>${fmtDate(r.effective_from)}</td><td class="muted small">${fmtDT(r.created_at)}</td><td>${esc(r.set_by || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Не задавался</p>'}
    <div class="btn-row mt"><a class="btn ghost small" href="#shifts" onclick="location.hash='#shifts';return false">Смены мастера →</a></div>`, { wide: true });
}

function masterEditModal(d, after) {
  const m = openModal(`
    <h3>Мастер — ${esc(d.name)}</h3>
    <div class="form-grid one">
      <label class="field">Имя<input id="meName" value="${esc(d.name)}" maxlength="80"></label>
      <label class="field">Телефон<input id="mePhone" value="${esc(fmtPhone(d.phone))}" inputmode="tel" maxlength="20"></label>
      <label class="checkline"><input type="checkbox" id="meActive" ${d.active === '1' || d.active === 1 || d.active === true ? 'checked' : ''}><span>Учётная запись активна (снятие блокирует вход и все сессии)</span></label>
    </div>
    <p class="form-error" id="meErr"></p>
    <div class="btn-row mt"><button class="btn primary" id="meOk">Сохранить</button></div>`);
  initPhoneMask(m.el.querySelector('#mePhone'));
  m.el.querySelector('#meOk').addEventListener('click', async () => {
    try {
      await api(`/api/admin/masters/${d.edit}`, { method: 'PUT', body: {
        name: m.el.querySelector('#meName').value.trim(),
        phone: m.el.querySelector('#mePhone').value.trim(),
        is_active: m.el.querySelector('#meActive').checked
      } });
      m.close(); toast('Профиль мастера обновлён.'); after();
    } catch (e) { m.el.querySelector('#meErr').textContent = e.message; }
  });
}

function masterResetModal(id, name) {
  const m = openModal(`
    <h3>Сброс пароля — ${esc(name)}</h3>
    <p class="modal-sub">Новый пароль нужно передать мастеру лично. Все текущие сессии будут завершены.</p>
    <label class="field">Новый пароль<input id="rpVal" maxlength="100"></label>
    <p class="form-error" id="rpErr"></p>
    <div class="btn-row mt"><button class="btn danger" id="rpOk">Сбросить пароль</button></div>`);
  m.el.querySelector('#rpOk').addEventListener('click', async () => {
    try {
      await api(`/api/admin/masters/${id}/reset-password`, { method: 'POST', body: { password: m.el.querySelector('#rpVal').value } });
      m.close(); toast('Пароль сброшен.');
    } catch (e) { m.el.querySelector('#rpErr').textContent = e.message; }
  });
}

/* ================================ СМЕНЫ И ОТЧЁТЫ ================================ */
A.sections.shifts = async box => {
  const masters = await api('/api/admin/masters');
  const render = async () => {
    const p = new URLSearchParams();
    const mi = el('shMaster')?.value; if (mi) p.set('masterId', mi);
    const stv = el('shStatus')?.value; if (stv) p.set('status', stv);
    const rows = await api('/api/admin/shifts?' + p.toString());
    box.innerHTML = `
      <div class="cab-head"><h1>Смены и отчёты</h1>
        <div class="filters">
          <label class="field">Мастер<select id="shMaster"><option value="">Все</option>${masters.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select></label>
          <label class="field">Статус<select id="shStatus"><option value="">Все</option><option value="open">Открытые</option><option value="closed">Закрытые</option></select></label>
          <button class="btn ghost" id="shApply">Применить</button>
        </div>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Мастер</th><th>Начало</th><th>Закрытие</th><th>Статус</th><th>Заказов</th><th>Работы</th><th>Процент</th><th>Начислено</th><th>Фикс.</th><th>К выплате</th><th></th></tr></thead>
        <tbody>${rows.map(r => `
          <tr>
            <td><b>${esc(r.master_name)}</b></td>
            <td>${fmtDT(r.started_at)}</td>
            <td>${r.closed_at ? fmtDT(r.closed_at) : '—'}</td>
            <td>${r.status === 'open' ? '<span class="tag acc">открыта</span>' : '<span class="tag">закрыта</span>'}</td>
            <td>${r.orders_count ?? '—'}</td>
            <td class="num">${r.total_work_cost != null ? money(r.total_work_cost) : '—'}</td>
            <td>${r.rate_percent != null ? r.rate_percent + '%' : '—'}</td>
            <td>${r.accrued != null ? money(r.accrued) : '—'}</td>
            <td>${r.fixed_payment != null ? money(r.fixed_payment) : '—'}</td>
            <td class="num" style="color:var(--accent)">${r.payout != null ? money(r.payout) : '—'}</td>
            <td>${r.status === 'closed' ? `<button class="btn ghost small" data-rep="${r.id}">Отчёт</button>` : ''}</td>
          </tr>`).join('')}</tbody></table></div>` : `<div class="empty">Смен нет.</div>`}`;
    el('shApply').addEventListener('click', render);
    box.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', async () => {
      try {
        const r = await api(`/api/admin/shifts/${b.dataset.rep}/report`);
        shiftReportModal(r);
      } catch (e) { toast(e.message, 'err'); }
    }));
  };
  await render();
};

function shiftReportModal(r) {
  const rep = r.report;
  const orders = rep.orders.map(o => `<tr><td>№${o.id}</td><td>${o.time}</td><td>${esc(o.client)}</td><td>${o.items.map(i => esc(i.name) + (i.qty > 1 ? ` × ${i.qty}` : '')).join('; ')}</td><td class="num">${money(o.total)}</td></tr>`).join('');
  const cancelled = rep.cancelled.length ? `<h4>Отменённые заказы</h4><table><tr><th>№</th><th>Время</th><th>Клиент</th><th>Услуга</th><th>Статус</th></tr>${rep.cancelled.map(o => `<tr><td>№${o.id}</td><td>${o.time}</td><td>${esc(o.client)}</td><td>${esc(o.service)}</td><td>${esc(o.status)}</td></tr>`).join('')}</table>` : '';
  openModal(`
    <h3>Отчёт смены №${r.id} — ${esc(r.masterName)}</h3>
    <p class="modal-sub">Смена ${fmtDate(rep.date)} · ${rep.startedAt.slice(11)}–${rep.closedAt ? rep.closedAt.slice(11) : '…'} · продолжительность ${Math.floor(rep.durationMin / 60)} ч ${rep.durationMin % 60} мин · зафиксирован: ${fmtDT(r.closedAt)}</p>
    <div class="report-box">
      <h4>Заказы смены (${rep.totals.ordersCount})</h4>
      ${orders ? `<table><tr><th>№</th><th>Время</th><th>Клиент</th><th>Услуги</th><th>Стоимость</th></tr>${orders}</table>` : '<p class="muted">Выполненных заказов нет.</p>'}
      ${cancelled}
      <h4>Финансовая расшифровка</h4>
      <div class="r-total"><span>Общая стоимость выполненных работ</span><b>${money(rep.totals.totalWorkCost)}</b></div>
      <div class="r-total"><span>Процент вознаграждения</span><b>${rep.totals.ratePercent}%</b></div>
      <div class="r-total"><span>Начислено мастеру</span><b>${money(rep.totals.accrued)}</b></div>
      <div class="r-total"><span>Фиксированный платёж</span><b>−${money(rep.totals.fixedPayment)}</b></div>
      <div class="r-total"><span>Итог к выплате</span><b>${money(rep.totals.payout)}</b></div>
      <p class="muted small mt">Отчёт зафиксирован в базе и не меняется при изменении цен и ставок.</p>
    </div>`, { wide: true });
}

/* ================================ ФИНАНСОВЫЕ ОТЧЁТЫ ================================ */
A.sections.finance = async box => {
  const masters = await api('/api/admin/masters');
  const render = async () => {
    const p = new URLSearchParams();
    const period = el('foPeriod')?.value || 'month';
    p.set('period', period);
    if (period === 'day' && el('foDate')?.value) p.set('date', el('foDate').value);
    if (period === 'range') {
      if (el('foFrom')?.value) p.set('from', el('foFrom').value);
      if (el('foTo')?.value) p.set('to', el('foTo').value);
    }
    if (el('foMaster')?.value) p.set('masterId', el('foMaster').value);
    const d = await api('/api/admin/reports/finance?' + p.toString());
    const csvQ = new URLSearchParams();
    csvQ.set('from', d.from); csvQ.set('to', d.to);
    if (el('foMaster')?.value) csvQ.set('masterId', el('foMaster').value);
    box.innerHTML = `
      <div class="cab-head"><h1>Финансовые отчёты</h1>
        <a class="btn primary" href="/api/admin/reports/finance.csv?${csvQ.toString()}" download>⬇ Экспорт CSV</a>
      </div>
      <div class="filters">
        <label class="field">Период<select id="foPeriod">
          <option value="day" ${period === 'day' ? 'selected' : ''}>День</option>
          <option value="week" ${period === 'week' ? 'selected' : ''}>Последние 7 дней</option>
          <option value="month" ${period === 'month' ? 'selected' : ''}>Текущий месяц</option>
          <option value="range" ${period === 'range' ? 'selected' : ''}>Произвольный период</option>
          <option value="all" ${period === 'all' ? 'selected' : ''}>За всё время</option>
        </select></label>
        <label class="field" id="foDateWrap" ${period === 'day' ? '' : 'hidden'}>Дата<input type="date" id="foDate" value="${d.from}"></label>
        <label class="field" id="foFromWrap" ${period === 'range' ? '' : 'hidden'}>С<input type="date" id="foFrom" value="${d.from}"></label>
        <label class="field" id="foToWrap" ${period === 'range' ? '' : 'hidden'}>По<input type="date" id="foTo" value="${d.to}"></label>
        <label class="field">Мастер<select id="foMaster"><option value="">Все мастера</option>${masters.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}</select></label>
        <button class="btn ghost" id="foApply">Показать</button>
      </div>
      <div class="cab-grid">
        <div class="kpi accent"><div class="kpi-label">Стоимость выполненных работ</div><div class="kpi-value">${money(d.totals.totalWorkCost)}</div><div class="kpi-sub">${d.from} — ${d.to}</div></div>
        <div class="kpi"><div class="kpi-label">Заказов выполнено</div><div class="kpi-value">${d.totals.ordersCount}</div></div>
        <div class="kpi"><div class="kpi-label">Начислено мастерам</div><div class="kpi-value">${money(d.totals.accrued)}</div></div>
        <div class="kpi"><div class="kpi-label">Фиксированные платежи</div><div class="kpi-value">${money(d.totals.fixedPayments)}</div></div>
        <div class="kpi"><div class="kpi-label">Итого к выплате</div><div class="kpi-value acc">${money(d.totals.payout)}</div></div>
      </div>
      <div class="panel mb"><div class="eyebrow">Сводка по мастерам</div>
        ${d.byMaster.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Мастер</th><th>Смен</th><th>Заказов</th><th>Работы</th><th>Начислено</th><th>Фикс.</th><th>К выплате</th></tr></thead><tbody>
          ${d.byMaster.map(m => `<tr><td><b>${esc(m.master_name)}</b></td><td>${m.shifts}</td><td>${m.ordersCount}</td><td class="num">${money(m.totalWorkCost)}</td><td>${money(m.accrued)}</td><td>${money(m.fixedPayments)}</td><td class="num" style="color:var(--accent)">${money(m.payout)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Нет закрытых смен за период.</p>'}
      </div>
      <div class="panel mb"><div class="eyebrow">Закрытые смены периода</div>
        ${d.shifts.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Закрыта</th><th>Мастер</th><th>Заказов</th><th>Работы</th><th>Начислено</th><th>Фикс.</th><th>К выплате</th></tr></thead><tbody>
          ${d.shifts.map(s => `<tr><td>${fmtDT(s.closed_at)}</td><td>${esc(s.master_name)}</td><td>${s.orders_count}</td><td class="num">${money(s.total_work_cost)}</td><td>${money(s.accrued)}</td><td>${money(s.fixed_payment)}</td><td class="num" style="color:var(--accent)">${money(s.payout)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Нет данных.</p>'}
      </div>
      <div class="panel"><div class="eyebrow">Выполненные заказы периода</div>
        ${d.orders.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Дата</th><th>№</th><th>Клиент</th><th>Услуга</th><th>Мастер</th><th>Стоимость</th></tr></thead><tbody>
          ${d.orders.map(o => `<tr><td>${fmtDate(o.date)} ${o.start_time}</td><td>${o.id}</td><td>${esc(o.client_name)}</td><td>${esc(o.service_name)}</td><td>${o.master_name ? esc(o.master_name) : '—'}</td><td class="num">${money(o.price)}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Нет выполненных заказов.</p>'}
      </div>`;
    el('foApply').addEventListener('click', render);
    el('foPeriod').addEventListener('change', () => { render(); });
  };
  await render();
};

/* ================================ ОПЛАТА ================================ */
A.sections.payment = async box => {
  const render = async () => {
    const rows = await api('/api/admin/payment');
    box.innerHTML = `
      <div class="cab-head"><h1>Способы оплаты</h1></div>
      <p class="muted small mb">Доступен только способ с реальным подключением. На старте работает наличная оплата; остальные включаются после подписания договора с провайдером и заполнения ключей. Система не имитирует работающие кнопки оплаты.</p>
      <div class="cab-grid">${rows.map(p => `
        <div class="kpi" style="display:flex;flex-direction:column;gap:8px">
          <div class="flex-between"><b style="font-size:16px">${esc(p.name)}</b>
            ${p.code === 'cash' ? '<span class="tag acc">доступен клиенту</span>'
              : p.is_configured ? '<span class="tag acc">подключён</span>'
              : p.is_enabled ? '<span class="tag">включён без проверки</span>'
              : '<span class="tag red">выключен</span>'}</div>
          <div class="muted small">${esc(p.description)}</div>
          <label class="field">Статус включения<select id="pmEnable_${p.code}">
            <option value="0" ${!p.is_enabled ? 'selected' : ''}>Выключен</option>
            <option value="1" ${p.is_enabled ? 'selected' : ''}>Включён</option>
          </select></label>
          <div id="pmFields_${p.code}">${(p.requiredFields || []).map(f => `<label class="field">${f}<input data-cfg="${p.code}.${f}" value="${esc(p.config[f] || '')}" placeholder="${/key|token|secret|pass/i.test(f) ? 'значение хранится скрыто' : ''}"></label>`).join('') || '<p class="muted small">Ключи не требуются</p>'}</div>
          <div class="btn-row">
            <button class="btn primary small" data-save="${p.code}">Сохранить</button>
            <button class="btn ghost small" data-test="${p.code}">Проверить</button>
          </div>
          <div class="small" id="pmResult_${p.code}"></div>
        </div>`).join('')}</div>`;
    box.querySelectorAll('[data-save]').forEach(b => b.addEventListener('click', async () => {
      const code = b.dataset.save;
      const config = {};
      box.querySelectorAll(`[data-cfg^="${code}."]`).forEach(inp => { config[inp.dataset.cfg.split('.')[1]] = inp.value.trim(); });
      try {
        const r = await api(`/api/admin/payment/${code}`, { method: 'PUT', body: { is_enabled: el(`pmEnable_${code}`).value === '1', config } });
        toast(r.ok ? 'Сохранено.' : 'Сохранено.');
        render();
      } catch (e) { el(`pmResult_${code}`).innerHTML = `<span style="color:var(--danger)">${esc(e.message)}</span>`; }
    }));
    box.querySelectorAll('[data-test]').forEach(b => b.addEventListener('click', async () => {
      const code = b.dataset.test;
      el(`pmResult_${code}`).textContent = 'Проверка…';
      try {
        const r = await api(`/api/admin/payment/${code}/test`, { method: 'POST' });
        el(`pmResult_${code}`).innerHTML = r.ok
          ? `<span style="color:var(--accent)">✓ ${esc(r.message)}</span>`
          : `<span style="color:var(--danger)">✕ ${esc(r.message)}</span>`;
      } catch (e) { el(`pmResult_${code}`).innerHTML = `<span style="color:var(--danger)">${esc(e.message)}</span>`; }
    }));
  };
  await render();
};

/* ================================ УВЕДОМЛЕНИЯ ================================ */
A.sections.notify = async box => {
  const render = async () => {
    const d = await api('/api/admin/notifications');
    const webhookUrl = d.settings.notify_max_webhook_secret
      ? `${location.origin}/api/integrations/max/${d.settings.notify_max_webhook_secret}/webhook` : '';
    box.innerHTML = `
      <div class="cab-head"><h1>Уведомления</h1>
        <div class="btn-row">
          <button class="btn ghost" id="nfTestEmail">Тест Email</button>
          <button class="btn ghost" id="nfTestTg">Тест Telegram</button>
          <button class="btn ghost" id="nfTestSms">Тест SMS</button>
          <button class="btn ghost" id="nfTestMax">Тест MAX</button>
          <button class="btn primary" id="nfDrain">Отправить очередь</button>
        </div>
      </div>
      <p class="muted small mb">Канал «авто» для клиента выбирает доставку сам: <b>MAX</b>, если клиент привязал мессенджер, иначе <b>SMS</b> на его номер. Пока провайдер не настроен, отправка честно помечается «нет провайдера».</p>
      <div class="cab-grid">
        <div class="kpi"><div class="kpi-label">Канал Email (SMTP)</div>
          <div class="kpi-value" style="font-size:18px">${d.channels.email.configured ? 'настроен' : 'не настроен'}</div>
          <div class="kpi-sub">Честный режим: без реального провайдера отправка не выполняется и «успех» не показывается.</div>
          <div class="form-grid one mt">
            <label class="checkline"><input type="checkbox" id="nfEmailEn" ${d.settings.notify_email_enabled === '1' ? 'checked' : ''}><span>Включить канал</span></label>
            <label class="field">SMTP-хост<input id="nfEmailHost" value="${esc(d.settings.notify_email_host || '')}" placeholder="smtp.example.com"></label>
            <label class="field">Порт<input id="nfEmailPort" value="${esc(d.settings.notify_email_port || '')}" placeholder="587"></label>
            <label class="field">Логин<input id="nfEmailUser" value="${esc(d.settings.notify_email_user || '')}"></label>
            <label class="field">Пароль<input id="nfEmailPass" type="password" value="" placeholder="оставьте пустым, чтобы не менять"></label>
            <label class="field">От кого<input id="nfEmailFrom" value="${esc(d.settings.notify_email_from || '')}" placeholder="noreply@volzhskaya57.ru"></label>
            <label class="field">Получатель отчётов<input id="nfEmailTo" value="${esc(d.settings.notify_email_to || '')}"></label>
          </div>
        </div>
        <div class="kpi"><div class="kpi-label">Канал Telegram</div>
          <div class="kpi-value" style="font-size:18px">${d.channels.telegram.configured ? 'настроен' : 'не настроен'}</div>
          <div class="form-grid one mt">
            <label class="checkline"><input type="checkbox" id="nfTgEn" ${d.settings.notify_telegram_enabled === '1' ? 'checked' : ''}><span>Включить канал</span></label>
            <label class="field">Токен бота<input id="nfTgToken" value="${esc(d.settings.notify_telegram_token || '')}" placeholder="123456:ABC-DEF…"></label>
            <label class="field">ID чата<input id="nfTgChat" value="${esc(d.settings.notify_telegram_chat || '')}" placeholder="-100123456789"></label>
          </div>
        </div>
        <div class="kpi"><div class="kpi-label">Канал SMS (SMS.ru / SMSC.ru) — коды входа и уведомления</div>
          <div class="kpi-value" style="font-size:18px">${d.channels.sms.configured ? 'настроен' : 'не настроен'}</div>
          <div class="form-grid one mt">
            <label class="checkline"><input type="checkbox" id="nfSmsEn" ${d.settings.notify_sms_enabled === '1' ? 'checked' : ''}><span>Включить канал</span></label>
            <label class="field">Провайдер<select id="nfSmsProvider">
              <option value="smsru" ${d.settings.notify_sms_provider !== 'smsc' ? 'selected' : ''}>SMS.ru</option>
              <option value="smsc" ${d.settings.notify_sms_provider === 'smsc' ? 'selected' : ''}>SMSC.ru</option>
            </select></label>
            <label class="field">API-ключ<input id="nfSmsKey" type="password" value="" placeholder="оставьте пустым, чтобы не менять"></label>
            <label class="field">Логин (SMSC)<input id="nfSmsLogin" value="${esc(d.settings.notify_sms_login || '')}"></label>
            <label class="field">Отправитель (подпись)<input id="nfSmsSender" value="${esc(d.settings.notify_sms_sender || '')}" placeholder="VOLZH57"></label>
            <label class="field">Телефон для теста<input id="nfSmsTestPhone" inputmode="tel" maxlength="20" value="${esc(d.settings.notify_sms_test_phone || '')}"></label>
          </div>
        </div>
        <div class="kpi"><div class="kpi-label">Канал MAX (мессенджер, Bot API)</div>
          <div class="kpi-value" style="font-size:18px">${d.channels.max.configured ? 'настроен' : 'не настроен'}</div>
          <div class="form-grid one mt">
            <label class="checkline"><input type="checkbox" id="nfMaxEn" ${d.settings.notify_max_enabled === '1' ? 'checked' : ''}><span>Включить канал</span></label>
            <label class="field">Токен бота MAX<input id="nfMaxToken" type="password" value="" placeholder="оставьте пустым, чтобы не менять"></label>
            <label class="field">Ссылка на бота<input id="nfMaxBotLink" value="${esc(d.settings.notify_max_bot_link || '')}" placeholder="https://max.ru/ваш-бот"></label>
            <label class="field">ID пользователя MAX для теста<input id="nfMaxTestUser" value="${esc(d.settings.notify_max_test_user_id || '')}"></label>
          </div>
          <p class="muted small" style="margin-top:8px">Вебхук бота (укажите его в настройках бота MAX):</p>
          <div class="report-box" style="word-break:break-all;font-size:12px">${webhookUrl ? esc(webhookUrl) : 'Секрет появится после первого сохранения настроек.'}</div>
        </div>
      </div>
      <div class="btn-row mb"><button class="btn primary" id="nfSave">Сохранить настройки каналов</button></div>
      <div id="nfMsg"></div>
      <div class="panel">
        <div class="eyebrow">Очередь и история уведомлений · в очереди: ${d.counts.queued || 0}, отправлено: ${d.counts.sent || 0}, без провайдера: ${d.counts.no_provider || 0}, ошибки: ${d.counts.failed || 0}</div>
        ${d.rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Канал</th><th>Событие</th><th>Статус</th><th>Ошибка</th><th>Создано</th></tr></thead><tbody>
          ${d.rows.map(n => `<tr>
            <td><span class="tag">${n.channel === 'email' ? 'Email' : n.channel === 'telegram' ? 'Telegram' : esc(n.channel)}</span></td>
            <td class="small">${esc(n.subject)}</td>
            <td>${n.status === 'sent' ? '<span class="tag acc">отправлено</span>' : n.status === 'queued' ? '<span class="tag">в очереди</span>' : n.status === 'no_provider' ? '<span class="tag red">нет провайдера</span>' : '<span class="tag red">ошибка</span>'}</td>
            <td class="muted small">${esc(n.error || '')}</td>
            <td class="muted small">${fmtDT(n.created_at)}</td>
          </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Событий пока нет.</p>'}
      </div>`;
    initPhoneMask(el('nfSmsTestPhone'));
    el('nfSave').addEventListener('click', async () => {
      try {
        await api('/api/admin/notifications/settings', { method: 'PUT', body: {
          notify_email_enabled: el('nfEmailEn').checked ? '1' : '0',
          notify_email_host: el('nfEmailHost').value.trim(),
          notify_email_port: el('nfEmailPort').value.trim(),
          notify_email_user: el('nfEmailUser').value.trim(),
          notify_email_pass: el('nfEmailPass').value,
          notify_email_from: el('nfEmailFrom').value.trim(),
          notify_email_to: el('nfEmailTo').value.trim(),
          notify_telegram_enabled: el('nfTgEn').checked ? '1' : '0',
          notify_telegram_token: el('nfTgToken').value.trim(),
          notify_telegram_chat: el('nfTgChat').value.trim(),
          notify_sms_enabled: el('nfSmsEn').checked ? '1' : '0',
          notify_sms_provider: el('nfSmsProvider').value,
          notify_sms_api_key: el('nfSmsKey').value,
          notify_sms_login: el('nfSmsLogin').value.trim(),
          notify_sms_sender: el('nfSmsSender').value.trim(),
          notify_sms_test_phone: el('nfSmsTestPhone').value.trim(),
          notify_max_enabled: el('nfMaxEn').checked ? '1' : '0',
          notify_max_token: el('nfMaxToken').value,
          notify_max_bot_link: el('nfMaxBotLink').value.trim(),
          notify_max_test_user_id: el('nfMaxTestUser').value.trim()
        } });
        el('nfMsg').innerHTML = `<p style="color:var(--accent)">Настройки сохранены.</p>`;
        render();
      } catch (e) { el('nfMsg').innerHTML = `<p style="color:var(--danger)">${esc(e.message)}</p>`; }
    });
    el('nfTestEmail').addEventListener('click', () => testNotify('email', box));
    el('nfTestTg').addEventListener('click', () => testNotify('telegram', box));
    el('nfTestSms').addEventListener('click', () => testNotify('sms', box));
    el('nfTestMax').addEventListener('click', () => testNotify('max', box));
    el('nfDrain').addEventListener('click', async () => {
      try {
        const r = await api('/api/admin/notifications/drain', { method: 'POST' });
        const s = r.summary;
        toast(`Очередь: отправлено ${s.sent}, без провайдера ${s.no_provider}, ошибок ${s.failed}.`);
        render();
      } catch (e) { toast(e.message, 'err'); }
    });
  };
  await render();
};

async function testNotify(channel, box) {
  const msg = box.querySelector('#nfMsg');
  msg.innerHTML = `<p class="muted">Отправка тестового сообщения…</p>`;
  try {
    const r = await api('/api/admin/notifications/test', { method: 'POST', body: { channel } });
    msg.innerHTML = r.ok ? `<p style="color:var(--accent)">✓ ${esc(r.message)}</p>` : `<p style="color:var(--danger)">✕ ${esc(r.message)}</p>`;
  } catch (e) { msg.innerHTML = `<p style="color:var(--danger)">${esc(e.message)}</p>`; }
}

/* ================================ ЖУРНАЛ ================================ */
A.sections.log = async box => {
  const rows = await api('/api/admin/log');
  box.innerHTML = `
    <div class="cab-head"><h1>Журнал действий</h1><span class="muted small">Последние ${rows.length} событий</span></div>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Время</th><th>Пользователь</th><th>Роль</th><th>Действие</th><th>Объект</th><th>Детали</th></tr></thead><tbody>
      ${rows.map(l => `<tr>
        <td class="muted small">${fmtDT(l.created_at)}</td>
        <td>${esc(l.user_name || '—')}</td>
        <td><span class="tag">${esc(l.role)}</span></td>
        <td>${esc(l.action)}</td>
        <td class="muted small">${esc(l.entity)}${l.entity_id ? ' #' + esc(l.entity_id) : ''}</td>
        <td class="muted small" style="max-width:340px;overflow:hidden;text-overflow:ellipsis">${esc(l.details)}</td>
      </tr>`).join('')}</tbody></table></div>`;
};

/* ================================ ГРАФИК МАСТЕРОВ ================================ */
// Понедельник недели с датой и сдвиг даты (клиентские помощники)
function mondayOfC(ds) { const d = new Date(ds + 'T00:00:00Z'); return addDaysC(ds, -((d.getUTCDay() + 6) % 7)); }
function addDaysC(ds, n) { const [y, m, d] = ds.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }

A.sections.mschedule = async box => {
  let weekStart = mondayOfC(todayStr());
  const render = async () => {
    const d = await api(`/api/admin/master-schedule?from=${weekStart}`);
    const days = [...Array(7)].map((_, i) => addDaysC(d.from, i));
    const byKey = {};
    d.entries.forEach(e => { byKey[e.master_id + '|' + e.date] = e; });
    box.innerHTML = `
      <div class="cab-head"><h1>График мастеров</h1>
        <div class="btn-row">
          <button class="btn ghost small" id="msPrev">← Предыдущая</button>
          <span class="muted small" style="align-self:center">${fmtDate(d.from)} — ${fmtDate(d.to)}</span>
          <button class="btn ghost small" id="msToday">Текущая</button>
          <button class="btn ghost small" id="msNext">Следующая →</button>
          <button class="btn primary small" id="msCopy">⧉ Копировать предыдущую неделю</button>
        </div>
      </div>
      <p class="muted small mb">Клик по ячейке — задать смену (время любое: гибкий график) или выходной. Если на дату запланирован хотя бы один мастер, онлайн-запись ограничивается сменами, и заказ автоматически закрепляется за мастером. Если смены на дату не заданы — пост работает по общим часам без привязки.</p>
      ${d.masters.length ? `<div class="table-wrap"><table class="tbl msched">
        <thead><tr><th style="min-width:150px">Мастер</th>${days.map(ds => {
          const [, mm, dd] = ds.split('-');
          const wd = new Date(ds + 'T00:00:00Z').getUTCDay();
          const todayCls = ds === todayStr() ? ' today' : '';
          return `<th class="msched-th${todayCls}">${WD[wd]}<br><span class="muted small">${dd}.${mm}</span></th>`;
        }).join('')}</tr></thead>
        <tbody>${d.masters.map(m => `
          <tr class="${m.is_active ? '' : 'msched-inactive'}">
            <td><b>${esc(m.name)}</b>${m.is_active ? '' : ' <span class="tag red">заблокирован</span>'}</td>
            ${days.map(ds => {
              const e = byKey[m.id + '|' + ds];
              return `<td class="msched-cell${e ? (e.is_day_off ? ' off' : ' work') : ''}${ds === todayStr() ? ' today' : ''}" data-master="${m.id}" data-name="${esc(m.name)}" data-date="${ds}" tabindex="0" role="button">
                ${e ? (e.is_day_off ? '<span class="tag red">выходной</span>' : `<b>${e.start_time.slice(0, 5)}</b><br><span class="muted small">${e.end_time.slice(0, 5)}</span>${e.note ? `<br><span class="muted small">✎ ${esc(e.note)}</span>` : ''}`) : '<span class="muted">—</span>'}
              </td>`;
            }).join('')}
          </tr>`).join('')}</tbody></table></div>`
        : `<div class="empty">Мастеров пока нет. Добавьте их в разделе «Мастера» — и стройте график здесь.</div>`}
      <div class="panel" style="margin-top:16px">
        <div class="eyebrow">Легенда</div>
        <p class="muted small"><b>10:00–18:00</b> — запланированная смена (гибкая: время своё на каждый день) · <span class="tag red">выходной</span> — день не для работы · «—» — смена не задана (день работает по общим часам поста, без привязки к мастеру).</p>
      </div>`;
    el('msPrev').addEventListener('click', () => { weekStart = addDaysC(weekStart, -7); render(); });
    el('msNext').addEventListener('click', () => { weekStart = addDaysC(weekStart, 7); render(); });
    el('msToday').addEventListener('click', () => { weekStart = mondayOfC(todayStr()); render(); });
    el('msCopy').addEventListener('click', async () => {
      if (!(await confirmModal('Копировать неделю графика?', `Смены с ${fmtDate(addDaysC(weekStart, -7))} по ${fmtDate(addDaysC(weekStart, -1))} будут перенесены на текущую неделю (с перезаписью её графика).`, { okLabel: 'Копировать' }))) return;
      try {
        const r = await api('/api/admin/master-schedule/copy-week', { method: 'POST', body: { from: addDaysC(weekStart, -7), to: weekStart } });
        toast(r.message); render();
      } catch (e) { toast(e.message, 'err'); }
    });
    box.querySelectorAll('.msched-cell').forEach(cell => cell.addEventListener('click', () => cellModal(cell.dataset, render)));
  };
  await render();
};

// Модал смены: работа/выходной, время, заметка, удаление
async function cellModal(data, after) {
  const d = await api(`/api/admin/master-schedule?from=${data.date}`);
  const e = d.entries.find(x => String(x.master_id) === data.master && x.date === data.date);
  const m = openModal(`
    <h3>${esc(data.name)} · ${fmtDateHuman(data.date)}</h3>
    <p class="modal-sub">Гибкий график: время смены задаётся отдельно на каждый день. Выходной запрещает запись и снимает слоты мастера на эту дату.</p>
    <label class="checkline"><input type="radio" name="msMode" value="work" ${!e || !e.is_day_off ? 'checked' : ''}><span>Рабочая смена</span></label>
    <div class="filters" style="margin:10px 0 0">
      <label class="field">С<input type="time" id="msStart" value="${e && !e.is_day_off ? e.start_time : d.work_start}" ${e && e.is_day_off ? 'disabled' : ''}></label>
      <label class="field">До<input type="time" id="msEnd" value="${e && !e.is_day_off ? e.end_time : d.work_end}" ${e && e.is_day_off ? 'disabled' : ''}></label>
    </div>
    <label class="checkline mt"><input type="radio" name="msMode" value="off" ${e && e.is_day_off ? 'checked' : ''}><span>Выходной день</span></label>
    <label class="field mt">Заметка<input id="msNote" maxlength="200" value="${esc(e?.note || '')}" placeholder="Например: совмещение с соседней сменой"></label>
    <div id="msWarn"></div>
    <p class="form-error" id="msErr"></p>
    <div class="btn-row mt">
      <button class="btn primary" id="msSave">Сохранить</button>
      ${e ? '<button class="btn danger" id="msDel">Удалить запись графика</button>' : ''}
    </div>`);
  const modeOff = () => m.el.querySelector('input[name="msMode"]:checked').value === 'off';
  m.el.querySelectorAll('input[name="msMode"]').forEach(r => r.addEventListener('change', () => {
    m.el.querySelector('#msStart').disabled = modeOff();
    m.el.querySelector('#msEnd').disabled = modeOff();
  }));
  m.el.querySelector('#msSave').addEventListener('click', async () => {
    try {
      const r = await api('/api/admin/master-schedule', { method: 'POST', body: {
        masterId: Number(data.master), date: data.date,
        is_day_off: modeOff(),
        start_time: m.el.querySelector('#msStart').value.slice(0, 5),
        end_time: m.el.querySelector('#msEnd').value.slice(0, 5),
        note: m.el.querySelector('#msNote').value.trim()
      } });
      m.close();
      toast(r.message);
      if (r.conflicts?.length) {
        openModal(`<h3>Требуется внимание</h3><p class="modal-sub">${esc(r.message)}</p>
          <div class="table-wrap"><table class="tbl"><thead><tr><th>№</th><th>Клиент</th><th>Время</th></tr></thead><tbody>
          ${r.conflicts.map(c => `<tr><td>№${c.id}</td><td>${esc(c.client_name)}</td><td>${c.start_time}–${c.end_time}</td></tr>`).join('')}</tbody></table></div>`, { wide: true });
      }
      after();
    } catch (e2) { m.el.querySelector('#msErr').textContent = e2.message; }
  });
  const del = m.el.querySelector('#msDel');
  if (del) del.addEventListener('click', async () => {
    if (!(await confirmModal('Удалить запись графика?', 'День снова станет «не заданным»: пост будет работать по общим часам без привязки к мастеру.', { okLabel: 'Удалить', danger: true }))) return;
    try {
      await api(`/api/admin/master-schedule/${e.id}`, { method: 'DELETE' });
      m.close(); toast('Запись графика удалена.'); after();
    } catch (e2) { m.el.querySelector('#msErr').textContent = e2.message; }
  });
}

/* ================================ НАСТРОЙКИ ================================ */
A.sections.settings = async box => {
  const s = await api('/api/admin/settings');
  box.innerHTML = `
    <div class="cab-head"><h1>Настройки сайта</h1></div>
    <div class="panel mb" style="max-width:640px">
      <div class="form-grid one">
        <label class="field">Название<input id="stName" value="${esc(s.site_name)}" maxlength="120"></label>
        <label class="field">Адрес<input id="stAddr" value="${esc(s.address)}" maxlength="200"></label>
        <label class="field">Телефон (показывается на сайте)<input id="stPhone" value="${esc(s.phone)}" maxlength="30" placeholder="+7 (861) 000-00-00"></label>
        <label class="field">Шаг слотов, мин<input id="stStep" type="number" min="5" max="120" value="${esc(s.slot_step)}"></label>
        <label class="field">Горизонт записи, дней<input id="stAdvance" type="number" min="1" max="365" value="${esc(s.advance_days)}"></label>
        <label class="field">Минимальный запас перед сегодняшним слотом, мин<input id="stMinBefore" type="number" min="0" max="240" value="${esc(s.min_before)}"></label>
      </div>
      <div class="btn-row mt"><button class="btn primary" id="stSave">Сохранить</button></div>
      <p class="muted small mt">Телефон, адрес и режим работы сразу отражаются на главной странице и в записи. Рабочие часы меняются в разделе «Расписание».</p>
    </div>`;
  el('stSave').addEventListener('click', async () => {
    try {
      await api('/api/admin/settings', { method: 'PUT', body: {
        site_name: el('stName').value.trim(),
        address: el('stAddr').value.trim(),
        phone: el('stPhone').value.trim(),
        slot_step: Number(el('stStep').value),
        advance_days: Number(el('stAdvance').value),
        min_before: Number(el('stMinBefore').value)
      } });
      toast('Настройки сохранены.');
    } catch (e) { toast(e.message, 'err'); }
  });
};
