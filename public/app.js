const $ = s => document.querySelector(s);
const rub = n => new Intl.NumberFormat('ru-RU').format(n) + ' ₽';
let services=[];
async function loadPublic(){
 const r=await fetch('/api/public'); const d=await r.json(); services=d.services;
 $('#servicesGrid').innerHTML=services.map(s=>`<article class="service"><h3>${esc(s.name)}</h3><p>${esc(s.description||'')}</p><div class="price">${rub(s.price)}</div></article>`).join('');
 $('#serviceSelect').innerHTML=services.map(s=>`<option value="${s.id}">${esc(s.name)} — ${rub(s.price)}</option>`).join('');
 $('#address').textContent=d.settings.address||'Краснодар, ул. Волжская, 57';
 $('#year').textContent=new Date().getFullYear();
 if(d.settings.phone){$('#headerPhone').textContent=d.settings.phone;$('#headerPhone').href='tel:'+d.settings.phone.replace(/[^\d+]/g,'');}
}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function slots(){
 const date=$('#dateInput').value,serviceId=$('#serviceSelect').value;
 if(!date||!serviceId)return;
 const r=await fetch(`/api/slots?date=${encodeURIComponent(date)}&serviceId=${serviceId}`),d=await r.json();
 $('#timeSelect').innerHTML=d.slots?.length?d.slots.map(t=>`<option>${t}</option>`).join(''):'<option value="">Свободного времени нет</option>';
}
$('#dateInput').min=new Date().toISOString().slice(0,10);
$('#dateInput').addEventListener('change',slots);$('#serviceSelect').addEventListener('change',slots);
$('#bookingForm').addEventListener('submit',async e=>{
 e.preventDefault();const data=Object.fromEntries(new FormData(e.target).entries());
 $('#formMessage').textContent='Отправляем заявку…';
 const r=await fetch('/api/bookings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}),d=await r.json();
 $('#formMessage').textContent=d.message||d.error||'Ошибка отправки';
 if(r.ok)e.target.reset();
});
loadPublic().then(slots);
