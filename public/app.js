// Çiftlik paneli — istemci mantığı (vanilla JS).
const api = {
  async get(url) { const r = await fetch(url); if (!r.ok) throw new Error((await r.json()).error || r.statusText); return r.json(); },
  async send(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = r.status === 204 ? null : await r.json();
    if (!r.ok) throw new Error((data && data.error) || r.statusText);
    return data;
  },
};

let CONFIG = { dropThresholdPercent: 15, lookbackDays: 7, aiEnabled: false };
let selectedCowId = null;
let chart = null;
const today = () => new Date().toISOString().slice(0, 10);

// ---- Başlangıç ----
init();
async function init() {
  CONFIG = await api.get('/api/config');
  document.getElementById('configLine').textContent =
    `%${CONFIG.dropThresholdPercent} üzeri düşüşte otomatik uyarı · Yapay zeka: ${CONFIG.aiEnabled ? 'aktif (' + CONFIG.model + ')' : 'devre dışı'}`;
  document.getElementById('addCowBtn').onclick = openAddCow;
  document.getElementById('feedBtn').onclick = openFeedRation;
  await loadCows();
}

// ---- İnek listesi ----
async function loadCows() {
  const cows = await api.get('/api/cows');
  const list = document.getElementById('cowList');
  if (!cows.length) {
    list.innerHTML = '<p class="text-slate-400 text-sm p-4 bg-white rounded-xl">Henüz inek eklenmedi.</p>';
    return;
  }
  list.innerHTML = cows.map(cowCard).join('');
  cows.forEach((c) => {
    document.getElementById('cow-' + c.id).onclick = () => selectCow(c.id);
  });
}

function cowCard(c) {
  const healthBadge = healthTag(c.health_status);
  const alertBadge = c.open_alerts
    ? `<span class="ml-auto bg-red-100 text-red-700 text-xs px-2 py-0.5 rounded-full font-semibold">⚠ ${c.open_alerts} uyarı</span>`
    : '';
  const active = c.id === selectedCowId ? 'ring-2 ring-emerald-500' : '';
  return `
    <div id="cow-${c.id}" class="bg-white rounded-xl p-3 cursor-pointer hover:shadow transition ${active}">
      <div class="flex items-center gap-2">
        <span class="font-semibold">${c.tag_number}</span>
        ${c.name ? `<span class="text-slate-500 text-sm">${esc(c.name)}</span>` : ''}
        ${alertBadge}
      </div>
      <div class="flex items-center gap-2 mt-1 text-sm text-slate-500 flex-wrap">
        ${healthBadge}
        ${genderTag(c.gender)}
        ${breedTypeTag(c.breed_type)}
        <span>Son süt: <b>${c.last_milk != null ? c.last_milk + ' L' : '—'}</b></span>
      </div>
    </div>`;
}

// ---- İnek detayı ----
async function selectCow(id) {
  selectedCowId = id;
  await loadCows();
  const cow = await api.get('/api/cows/' + id);
  document.getElementById('detailEmpty').classList.add('hidden');
  const detail = document.getElementById('detail');
  detail.classList.remove('hidden');

  detail.innerHTML = `
    <div class="bg-white rounded-xl p-5">
      <div class="flex items-start justify-between">
        <div>
          <h2 class="text-2xl font-bold">${cow.tag_number} ${cow.name ? '· ' + esc(cow.name) : ''}</h2>
          <p class="text-slate-500 text-sm mt-1">${cow.breed ? esc(cow.breed) + ' · ' : ''}${cow.current_weight ? cow.current_weight + ' kg · ' : ''}${healthTag(cow.health_status)} ${genderTag(cow.gender)} ${breedTypeTag(cow.breed_type)}</p>
        </div>
        <button onclick="openDailyEntry(${cow.id})" class="bg-emerald-600 text-white text-sm px-3 py-2 rounded-lg hover:bg-emerald-700">+ Günlük Veri</button>
      </div>
    </div>

    <div class="bg-white rounded-xl p-5">
      <h3 class="font-semibold mb-3">Süt Verimi Eğilimi</h3>
      <canvas id="milkChart" height="110"></canvas>
    </div>

    <div id="alertsBox"></div>

    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">🌾 Günlük Yem İhtiyacı</h3>
        <button onclick="openFeedRation()" class="text-emerald-700 text-sm hover:underline">Rasyonu düzenle</button>
      </div>
      <div id="feedBox"><p class="text-slate-400 text-sm">Hesaplanıyor…</p></div>
    </div>

    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">Sağlık Geçmişi</h3>
        <button onclick="openHealth(${cow.id})" class="text-emerald-700 text-sm hover:underline">+ Kayıt Ekle</button>
      </div>
      ${cow.health.length ? cow.health.map(healthRow).join('') : '<p class="text-slate-400 text-sm">Kayıt yok.</p>'}
    </div>

    <div class="bg-white rounded-xl p-5">
      <h3 class="font-semibold mb-3">Günlük Kayıtlar</h3>
      ${recordsTable(cow.records)}
    </div>`;

  renderChart(cow.records);
  renderAlerts(cow.alerts);
  renderFeedPlan(cow.id);
}

// ---- Yem planı (inek detayı) ----
async function renderFeedPlan(cowId) {
  const box = document.getElementById('feedBox');
  const { plan } = await api.get('/api/feed/cow/' + cowId);
  if (!plan) {
    box.innerHTML = '<p class="text-amber-700 text-sm">Yem hesabı için ineğin kilosu gerekli. Günlük veri girişinde kilo girin.</p>';
    return;
  }
  const milkNote = plan.milk_liters != null
    ? `son süt verimi ${plan.milk_liters} L olduğu için`
    : 'süt verisi olmadığı için orta değer olan';
  box.innerHTML = `
    <div class="grid grid-cols-3 gap-3 mb-4 text-center">
      <div class="bg-slate-50 rounded-lg p-3"><div class="text-xs text-slate-500">Canlı ağırlık</div><div class="text-lg font-bold">${plan.weight_kg} kg</div></div>
      <div class="bg-emerald-50 rounded-lg p-3"><div class="text-xs text-emerald-700">Kuru madde hedefi</div><div class="text-lg font-bold text-emerald-700">${plan.dm_target_kg} kg</div></div>
      <div class="bg-amber-50 rounded-lg p-3"><div class="text-xs text-amber-700">Toplam yaş yem</div><div class="text-lg font-bold text-amber-700">${plan.total_fresh_kg} kg</div></div>
    </div>
    <p class="text-sm text-slate-600 mb-3">
      Bu inek günde <b>${plan.dm_min_kg}–${plan.dm_max_kg} kg</b> kuru madde tüketmeli (kilonun %2,5–3,5'i).
      ${milkNote} <b>%${plan.dm_percent}</b> esas alındı.
    </p>
    ${feedItemsTable(plan.items)}`;
}

function feedItemsTable(items) {
  const rows = items.map((i) => `
    <tr class="border-t">
      <td class="py-1.5 pr-3 font-medium">${esc(i.name)}</td>
      <td class="py-1.5 pr-3 text-slate-500">%${i.ration_percent}</td>
      <td class="py-1.5 pr-3">${i.dm_kg} kg</td>
      <td class="py-1.5 font-bold text-amber-700">${i.fresh_kg} kg</td>
    </tr>`).join('');
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="text-left text-slate-400"><th class="pb-1">Besin</th><th>Karışım payı</th><th>Kuru madde</th><th>Konulacak (yaş)</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

// ---- Yem rasyonu (karışım düzenleme + sürü planı) ----
let rationRows = [];

async function openFeedRation() {
  const { ingredients } = await api.get('/api/feed/ingredients');
  rationRows = ingredients.map((i) => ({ name: i.name, dry_matter_percent: i.dry_matter_percent, ration_percent: i.ration_percent }));
  showModal('🌾 Yem Rasyonu', `
    <p class="text-sm text-slate-600 mb-3">
      Karışımdaki besinleri ve paylarını girin. <b>Karışım payı kuru madde bazındadır</b> ve toplamı %100 olmalı.
      <b>Kuru madde %</b> besinin içindeki su dışı oranıdır (silaj ≈ %30–35, arpa/buğday/süt yemi ≈ %88–90).
      Her ineğe ne kadar konulacağı kilosuna göre otomatik hesaplanır.
    </p>
    <div class="overflow-x-auto"><table class="w-full text-sm mb-2">
      <thead><tr class="text-left text-slate-400"><th class="pb-1">Besin</th><th>Kuru madde %</th><th>Karışım payı %</th><th></th></tr></thead>
      <tbody id="rationBody"></tbody>
    </table></div>
    <div class="flex items-center justify-between mb-2">
      <button id="addRationRow" class="text-emerald-700 text-sm hover:underline">+ Besin ekle</button>
      <span id="rationTotal" class="text-sm font-semibold"></span>
    </div>
    ${btn('Rasyonu Kaydet', 'saveRation')}
    <div id="herdPlan" class="mt-6"></div>
  `, true);
  renderRationRows();
  document.getElementById('addRationRow').onclick = () => {
    rationRows.push({ name: '', dry_matter_percent: 88, ration_percent: 0 });
    renderRationRows();
  };
  document.getElementById('saveRation').onclick = async () => {
    try {
      await api.send('PUT', '/api/feed/ingredients', { ingredients: rationRows });
      await renderHerdPlan();
      if (selectedCowId) renderFeedPlan(selectedCowId);
      flash('saveRation', 'Kaydedildi ✓');
    } catch (e) { alert(e.message); }
  };
  renderHerdPlan();
}

function renderRationRows() {
  const input = (idx, key, type, extra = '') =>
    `<input data-idx="${idx}" data-key="${key}" type="${type}" value="${esc(rationRows[idx][key])}" ${extra}
      class="ration-input w-full border border-slate-300 rounded px-2 py-1">`;
  document.getElementById('rationBody').innerHTML = rationRows.map((r, idx) => `
    <tr>
      <td class="py-1 pr-2">${input(idx, 'name', 'text', 'placeholder="ör. Arpa"')}</td>
      <td class="py-1 pr-2 w-28">${input(idx, 'dry_matter_percent', 'number', 'min="1" max="100" step="0.1"')}</td>
      <td class="py-1 pr-2 w-28">${input(idx, 'ration_percent', 'number', 'min="0" max="100" step="0.1"')}</td>
      <td class="py-1 w-8 text-center"><button data-del="${idx}" class="text-red-400 hover:text-red-700" title="Sil">✕</button></td>
    </tr>`).join('');
  document.querySelectorAll('.ration-input').forEach((el) => {
    el.oninput = () => {
      const r = rationRows[el.dataset.idx];
      r[el.dataset.key] = el.type === 'number' ? Number(el.value) : el.value;
      updateRationTotal();
    };
  });
  document.querySelectorAll('[data-del]').forEach((el) => {
    el.onclick = () => { rationRows.splice(Number(el.dataset.del), 1); renderRationRows(); };
  });
  updateRationTotal();
}

function updateRationTotal() {
  const total = Math.round(rationRows.reduce((s, r) => s + (Number(r.ration_percent) || 0), 0) * 10) / 10;
  const el = document.getElementById('rationTotal');
  const ok = Math.abs(total - 100) <= 0.5;
  el.textContent = `Toplam: %${total}${ok ? ' ✓' : ' (100 olmalı)'}`;
  el.className = 'text-sm font-semibold ' + (ok ? 'text-emerald-700' : 'text-red-600');
}

async function renderHerdPlan() {
  const { cows, totals } = await api.get('/api/feed/plan');
  const box = document.getElementById('herdPlan');
  if (!box) return;
  if (!cows.length) { box.innerHTML = ''; return; }
  const names = totals.map((t) => t.name);
  const head = names.map((n) => `<th class="pr-2">${esc(n)}</th>`).join('');
  const rows = cows.map((c) => `
    <tr class="border-t">
      <td class="py-1.5 pr-2 font-medium">${c.tag_number}${c.name ? ' · ' + esc(c.name) : ''}</td>
      ${c.plan
        ? `<td class="pr-2">${c.plan.weight_kg} kg</td>` + c.plan.items.map((i) => `<td class="pr-2">${i.fresh_kg}</td>`).join('') + `<td class="font-semibold">${c.plan.total_fresh_kg}</td>`
        : `<td colspan="${names.length + 2}" class="text-amber-700">Kilo girilmemiş</td>`}
    </tr>`).join('');
  const totalRow = `<tr class="border-t-2 font-bold">
    <td class="py-1.5 pr-2">Sürü toplamı</td><td></td>
    ${totals.map((t) => `<td class="pr-2 text-amber-700">${t.fresh_kg}</td>`).join('')}
    <td class="text-amber-700">${Math.round(totals.reduce((s, t) => s + t.fresh_kg, 0) * 10) / 10}</td></tr>`;
  box.innerHTML = `
    <h4 class="font-semibold mb-2">Sürü Günlük Yem Planı <span class="text-slate-400 font-normal text-sm">(kg yaş, tartıda konulacak)</span></h4>
    <div class="overflow-x-auto"><table class="w-full text-sm">
      <thead><tr class="text-left text-slate-400"><th class="pb-1 pr-2">İnek</th><th class="pr-2">Kilo</th>${head}<th>Toplam</th></tr></thead>
      <tbody>${rows}${totalRow}</tbody></table></div>`;
}

function flash(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  const old = el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = old; }, 1500);
}

function renderChart(records) {
  const ctx = document.getElementById('milkChart');
  if (chart) chart.destroy();
  chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: records.map((r) => r.record_date),
      datasets: [
        { label: 'Süt (L)', data: records.map((r) => r.milk_liters), borderColor: '#059669', backgroundColor: '#05966922', tension: 0.3, fill: true },
      ],
    },
    options: {
      responsive: true,
      scales: {
        y: { title: { display: true, text: 'Süt (L)' } },
      },
    },
  });
}

function renderAlerts(alerts) {
  const box = document.getElementById('alertsBox');
  const open = alerts.filter((a) => !a.is_read);
  if (!open.length) { box.innerHTML = ''; return; }
  box.innerHTML = open.map(alertCard).join('');
  open.forEach((a) => { if (a.ai_status === 'bekliyor') pollAlert(a.id); });
}

function alertCard(a) {
  let report;
  if (a.ai_status === 'bekliyor') report = `<p class="text-amber-700 text-sm mt-2 animate-pulse">🧠 Yapay zeka analizi hazırlanıyor…</p>`;
  else if (a.ai_status === 'hata') report = `<p class="text-red-600 text-sm mt-2">${esc(a.ai_report || 'Rapor üretilemedi')}</p>`;
  else report = `<div class="prose prose-sm max-w-none mt-3 bg-white/70 rounded-lg p-3">${marked.parse(a.ai_report || '')}</div>`;

  return `
    <div id="alert-${a.id}" class="bg-red-50 border border-red-200 rounded-xl p-5">
      <div class="flex items-start justify-between">
        <div>
          <span class="font-bold text-red-700">⚠ Süt Verimi Düşüşü — %${a.drop_percent}</span>
          <p class="text-sm text-red-600 mt-1">${a.record_date}: ${a.current_milk} L (önceki ort. ${a.avg_previous} L)</p>
        </div>
        <button onclick="dismissAlert(${a.id})" class="text-red-400 hover:text-red-700 text-sm">Kapat</button>
      </div>
      ${report}
    </div>`;
}

// AI raporu hazır olana kadar yokla
async function pollAlert(id) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const a = await api.get('/api/daily/alerts/' + id);
    if (a.ai_status !== 'bekliyor') {
      const el = document.getElementById('alert-' + id);
      if (el) el.outerHTML = alertCard(a);
      return;
    }
  }
}

async function dismissAlert(id) {
  await api.send('PUT', '/api/daily/alerts/' + id + '/read');
  selectCow(selectedCowId);
}

// ---- Formlar / modallar ----
let OPTIONS = null; // ırk grupları + cinsiyetler (sunucudan bir kez alınır)

async function openAddCow() {
  if (!OPTIONS) OPTIONS = await api.get('/api/cows/options');
  const breedSelect = `<label class="block mb-3"><span class="text-sm text-slate-600">Irk</span>
    <select id="f_breed" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2">
      <option value="">— Seçiniz —</option>
      ${OPTIONS.breedGroups.map((g) => `<optgroup label="${esc(g.label)}">
        ${g.breeds.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}
      </optgroup>`).join('')}
    </select>
    <span id="breedInfo" class="block text-xs text-slate-500 mt-1"></span></label>`;
  showModal('Yeni İnek Ekle', `
    ${field('Küpe No *', 'tag_number', 'text', true)}
    ${field('İsim', 'name')}
    ${selectField('Cinsiyet *', 'gender', [['', '— Seçiniz —'], ...OPTIONS.genders.map((g) => [g.value, g.label])])}
    ${breedSelect}
    ${field('Doğum Tarihi', 'birth_date', 'date')}
    ${field('Kilo (kg)', 'current_weight', 'number')}
    ${selectField('Sağlık Durumu', 'health_status', [['saglikli','Sağlıklı'],['hasta','Hasta'],['tedavi','Tedavide']])}
    ${btn('Kaydet', 'saveCow')}
  `);
  // Seçilen ırkın grubu ve kısa açıklaması
  document.getElementById('f_breed').onchange = (e) => {
    const g = OPTIONS.breedGroups.find((x) => x.breeds.some((b) => b.name === e.target.value));
    const b = g && g.breeds.find((x) => x.name === e.target.value);
    document.getElementById('breedInfo').textContent = b ? `${g.label.replace(/ \(.*\)/, '').replace(/lar$/, '')} · ${b.info}` : '';
  };
  document.getElementById('saveCow').onclick = async () => {
    try {
      await api.send('POST', '/api/cows', formData(['tag_number','name','gender','breed','birth_date','current_weight','health_status']));
      closeModal(); await loadCows();
    } catch (e) { alert(e.message); }
  };
}

function openDailyEntry(cowId) {
  showModal('Günlük Veri Girişi', `
    ${field('Tarih *', 'record_date', 'date', true, today())}
    ${field('Süt (litre)', 'milk_liters', 'number')}
    ${field('Kilo (kg)', 'weight_kg', 'number')}
    <p class="text-xs text-slate-500 mb-2">Yem miktarı kiloya göre otomatik hesaplanır — bkz. 🌾 Yem Rasyonu.</p>
    ${btn('Kaydet', 'saveDaily')}
  `);
  document.getElementById('saveDaily').onclick = async () => {
    try {
      const body = { cow_id: cowId, ...formData(['record_date','milk_liters','weight_kg']) };
      const res = await api.send('POST', '/api/daily', body);
      closeModal();
      await selectCow(cowId);
      if (res.alert) {
        // yeni uyarı oluştu — kullanıcıya küçük bir bilgi
        setTimeout(() => window.scrollTo({ top: document.getElementById('alertsBox').offsetTop, behavior: 'smooth' }), 300);
      }
    } catch (e) { alert(e.message); }
  };
}

function openHealth(cowId) {
  showModal('Sağlık Kaydı Ekle', `
    ${field('Tarih', 'event_date', 'date', false, today())}
    ${field('Teşhis / Açıklama *', 'diagnosis', 'text', true)}
    ${field('Tedavi', 'treatment')}
    ${checkboxField('İyileşti', 'is_resolved')}
    ${btn('Kaydet', 'saveHealth')}
  `);
  document.getElementById('saveHealth').onclick = async () => {
    try {
      const body = formData(['event_date','diagnosis','treatment']);
      body.is_resolved = document.getElementById('f_is_resolved').checked ? 1 : 0;
      await api.send('POST', `/api/cows/${cowId}/health`, body);
      closeModal(); await selectCow(cowId);
    } catch (e) { alert(e.message); }
  };
}

// ---- Yardımcılar ----
function recordsTable(records) {
  if (!records.length) return '<p class="text-slate-400 text-sm">Kayıt yok.</p>';
  const rows = [...records].reverse().map((r) => `
    <tr class="border-t">
      <td class="py-1.5 pr-3">${r.record_date}</td>
      <td class="py-1.5 pr-3 font-medium">${r.milk_liters ?? '—'} L</td>
      <td class="py-1.5">${r.weight_kg ?? '—'}</td>
    </tr>`).join('');
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="text-left text-slate-400"><th class="pb-1">Tarih</th><th>Süt</th><th>Kilo</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function healthRow(h) {
  return `<div class="text-sm border-l-2 ${h.is_resolved ? 'border-emerald-400' : 'border-amber-400'} pl-3 py-1 mb-2">
    <span class="text-slate-400">${h.event_date}</span> — <b>${esc(h.diagnosis)}</b>
    ${h.treatment ? `<span class="text-slate-500">· ${esc(h.treatment)}</span>` : ''}
    <span class="text-xs ${h.is_resolved ? 'text-emerald-600' : 'text-amber-600'}">${h.is_resolved ? 'İyileşti' : 'Devam ediyor'}</span>
  </div>`;
}

function healthTag(s) {
  const map = { saglikli: ['bg-emerald-100 text-emerald-700', 'Sağlıklı'], hasta: ['bg-red-100 text-red-700', 'Hasta'], tedavi: ['bg-amber-100 text-amber-700', 'Tedavide'] };
  const [cls, label] = map[s] || map.saglikli;
  return `<span class="text-xs px-2 py-0.5 rounded-full ${cls}">${label}</span>`;
}

function genderTag(g) {
  if (!g) return '';
  return g === 'erkek'
    ? '<span class="text-xs px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">♂ Erkek</span>'
    : '<span class="text-xs px-2 py-0.5 rounded-full bg-pink-100 text-pink-700">♀ Dişi</span>';
}

function breedTypeTag(t) {
  const map = { sut: ['bg-blue-50 text-blue-700', 'Sütçü'], et: ['bg-rose-50 text-rose-700', 'Etçi'], kombine: ['bg-violet-50 text-violet-700', 'Kombine'] };
  if (!map[t]) return '';
  return `<span class="text-xs px-2 py-0.5 rounded-full ${map[t][0]}">${map[t][1]}</span>`;
}

// Modal & form primitifleri
function showModal(title, html, wide = false) {
  const box = document.getElementById('modalBox');
  box.classList.toggle('max-w-md', !wide);
  box.classList.toggle('max-w-3xl', wide);
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modal').classList.remove('hidden');
}
function closeModal() { document.getElementById('modal').classList.add('hidden'); }
function field(label, name, type = 'text', required = false, value = '') {
  return `<label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
    <input id="f_${name}" type="${type}" value="${value}" ${required ? 'required' : ''}
      class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-emerald-500 outline-none"></label>`;
}
function selectField(label, name, options) {
  return `<label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
    <select id="f_${name}" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2">
      ${options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
    </select></label>`;
}
function checkboxField(label, name) {
  return `<label class="flex items-center gap-2 mb-3"><input id="f_${name}" type="checkbox" class="w-4 h-4"><span class="text-sm text-slate-600">${label}</span></label>`;
}
function btn(label, id) {
  return `<button id="${id}" class="w-full bg-emerald-600 text-white font-semibold py-2.5 rounded-lg hover:bg-emerald-700 mt-2">${label}</button>`;
}
function formData(names) {
  const o = {};
  names.forEach((n) => { const el = document.getElementById('f_' + n); if (el) o[n] = el.value; });
  return o;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
