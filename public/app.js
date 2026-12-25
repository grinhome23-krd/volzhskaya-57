const $ = s => document.querySelector(s);
const rub = n => new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WHEEL_ICON = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v5M12 16v5M3 12h5M16 12h5M5.9 5.9l3.2 3.2M14.9 14.9l3.2 3.2M18.1 5.9l-3.2 3.2M9.1 14.9l-3.2 3.2"/></svg>';

function photoFor(name) {
  const n = name.toLowerCase();
  if (n.includes('снятие') || n.includes('установка')) return '/img/svc-remove.jpg';
  if (n.includes('баланс')) return '/img/svc-balance.jpg';
  if (n.includes('ремонт') || n.includes('прокол')) return '/img/svc-repair.jpg';
  if (n.includes('сезон')) return '/img/svc-season.jpg';
  if (n.includes('доп')) return '/img/svc-extra.jpg';
  if (n.includes('шиномонтаж')) return '/img/svc-montage.jpg';
  return '';
}

async function loadPublic() {
  try {
    const r = await fetch('/api/public');
    const d = await r.json();
    const s = d.services, st = d.settings || {};

    $('#servicesGrid').innerHTML = s.map(x => {
      const photo = photoFor(x.name);
      const thumb = photo
        ? `<img class="thumb" src="${photo}" alt="${esc(x.name)}" loading="lazy" width="400" height="250">`
        : `<div class="thumb-fallback">${WHEEL_ICON}</div>`;
      return `<article class="service-card">
        ${thumb}
        <div class="body">
          <h3>${esc(x.name)}</h3>
          <p class="desc">${esc(x.description || '')}</p>
          <div class="price-row">
            <div class="price">${rub(x.price)}</div>
            <div class="dur"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> ~${x.duration} мин</div>
            <a class="go" href="/booking.html?service=${x.id}" aria-label="Записаться на ${esc(x.name)}">→</a>
          </div>
        </div>
      </article>`;
    }).join('');

    // Шапка: телефон или кнопка записи
    if (st.phone) {
      const hp = $('#headerPhone');
      hp.hidden = false;
      hp.href = 'tel:' + st.phone.replace(/[^\d+]/g, '');
      $('#headerPhoneText').textContent = st.phone;
    }

    // Контакты
    $('#address').textContent = st.address || 'Краснодар, ул. Волжская, 57';
    if (st.phone) {
      $('#phoneRow').hidden = false;
      const pv = $('#phoneValue');
      pv.textContent = st.phone;
      pv.href = 'tel:' + st.phone.replace(/[^\d+]/g, '');
    }
    $('#hours').textContent = `Ежедневно ${st.opening || '09:00'} — ${st.closing || '21:00'}`;
    const route = $('#routeLink');
    route.href = 'https://yandex.ru/maps/?text=' + encodeURIComponent(st.address || 'Краснодар, ул. Волжская, 57');
  } catch (e) {
    $('#servicesGrid').innerHTML = '<p class="muted">Не удалось загрузить услуги. Обновите страницу позже.</p>';
  }
  $('#year').textContent = new Date().getFullYear();
}

// Мобильное меню
$('#burger').addEventListener('click', () => {
  const nav = $('#mainNav');
  const open = nav.classList.toggle('open');
  $('#burger').setAttribute('aria-expanded', open ? 'true' : 'false');
});
$('#mainNav').addEventListener('click', e => {
  if (e.target.tagName === 'A') $('#mainNav').classList.remove('open');
});

loadPublic();
