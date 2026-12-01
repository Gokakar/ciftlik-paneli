// Çiftlik paneli — istemci mantığı (vanilla JS).
const api = {
  async get(url) { const r = await fetch(url); if (!r.ok) throw new Error((await r.json()).error || r.statusText); return r.json(); },
  async send(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = r.status === 204 ? null : await r.json();
    if (!r.ok) throw Object.assign(new Error((data && data.error) || r.statusText), { data });
    return data;
  },
};

let CONFIG = { dropThresholdPercent: 15, lookbackDays: 7, calfAgeDays: 180, milkMaxLiters: 80, aiEnabled: false };
let selectedCowId = null;
let chart = null;
// Yerel tarih (toISOString UTC'dir, Türkiye'de 00:00–03:00 arası dünü verir)
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

// Süt bilgisi yalnızca yetişkin dişilerde gösterilir
const showsMilk = (c) => c.gender !== 'male' && !c.is_calf;

// ---- Başlangıç ----
init();
async function init() {
  CONFIG = await api.get('/api/config');
  document.getElementById('configLine').textContent =
    `%${CONFIG.dropThresholdPercent} üzeri düşüşte otomatik uyarı · Yapay zeka: ${CONFIG.aiEnabled ? 'aktif (' + CONFIG.model + ')' : 'devre dışı'}`;
  document.getElementById('addCowBtn').onclick = openAddCow;
  document.getElementById('feedBtn').onclick = openFeedRation;
  await Promise.all([loadCows(), loadDashboard()]);
  startNotifications();
}

// ---- İnek listesi ----
async function loadCows() {
  const cows = await api.get('/api/cows');
  updateHerd(cows);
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
        ${statusTag(c)}
        ${breedTypeTag(c.breed_type)}
        ${!showsMilk(c)
          ? `<span>Kilo: <b>${c.current_weight != null ? c.current_weight + ' kg' : '—'}</b></span>`
          : `<span>Son süt: <b>${c.last_milk != null ? c.last_milk + ' L' : '—'}</b></span>`}
      </div>
    </div>`;
}

// ---- İnek detayı ----
async function selectCow(id) {
  selectedCowId = id;
  await loadCows();
  const cow = await api.get('/api/cows/' + id);
  const isMale = cow.gender === 'male';
  const isDry = cow.status === 'dry';
  const hasMilk = showsMilk(cow);
  const feedTitle = { fattening: '🐂 Besi Rasyonu', dry: '🌙 Kuru Dönem Rasyonu', calf: '🍼 Buzağı Beslemesi' }[cow.status] || '🌾 Günlük Yem İhtiyacı';
  document.getElementById('detailEmpty').classList.add('hidden');
  const detail = document.getElementById('detail');
  detail.classList.remove('hidden');

  detail.innerHTML = `
    <div class="bg-white rounded-xl p-5">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="text-2xl font-bold">${cow.tag_number} ${cow.name ? '· ' + esc(cow.name) : ''}</h2>
          <p class="text-slate-500 text-sm mt-1">${cow.breed ? esc(cow.breed) + ' · ' : ''}${cow.age_days != null ? ageText(cow.age_days) + ' · ' : ''}${cow.current_weight ? cow.current_weight + ' kg · ' : ''}${healthTag(cow.health_status)} ${genderTag(cow.gender)} ${statusTag(cow)} ${breedTypeTag(cow.breed_type)}</p>
        </div>
        <div class="flex gap-2">
          <button onclick="openEditCow(${cow.id})" class="border border-slate-300 text-sm px-3 py-2 rounded-lg hover:bg-slate-50">✏️ Düzenle</button>
          ${!hasMilk || isDry
            ? '<button onclick="openWeighing()" class="bg-emerald-600 text-white text-sm px-3 py-2 rounded-lg hover:bg-emerald-700">+ Kilo Gir</button>'
            : `<button onclick="openDailyEntry(${cow.id})" class="bg-emerald-600 text-white text-sm px-3 py-2 rounded-lg hover:bg-emerald-700">+ Günlük Veri</button>`}
        </div>
      </div>
    </div>

    ${statusBanner(cow)}
    ${withdrawalBanner(cow.withdrawal, isMale)}

    ${!hasMilk ? weightChartSection(cow) + (isMale ? compositionSection(cow) : '') : `
    <div class="bg-white rounded-xl p-5">
      <h3 class="font-semibold mb-3">Süt Verimi Eğilimi</h3>
      <canvas id="trendChart" height="110"></canvas>
    </div>`}

    <div id="alertsBox"></div>

    ${weightSection(cow)}
    ${activitySection(cow.records)}
    ${reproductionSection(cow)}
    ${vaccinationSection(cow)}

    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">${feedTitle}</h3>
        ${cow.is_calf ? '' : `<button onclick="openFeedRation('${cow.status || 'lactating'}')" class="text-emerald-700 text-sm hover:underline">Rasyonu düzenle</button>`}
      </div>
      ${cow.status === 'fattening' ? gainTiles(cow.weight_gain) : ''}
      <div id="feedBox"><p class="text-slate-400 text-sm">Hesaplanıyor…</p></div>
    </div>

    <div class="bg-white rounded-xl p-5">
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">Sağlık Geçmişi</h3>
        <button onclick="openHealth(${cow.id}, ${isMale})" class="text-emerald-700 text-sm hover:underline">+ Kayıt Ekle</button>
      </div>
      ${cow.health.length ? cow.health.map(healthRow).join('') : '<p class="text-slate-400 text-sm">Kayıt yok.</p>'}
    </div>

    <div class="bg-white rounded-xl p-5">
      <h3 class="font-semibold mb-3">Günlük Kayıtlar</h3>
      ${recordsTable(cow.records, hasMilk)}
    </div>`;

  renderChart(cow);
  renderAlerts(cow.alerts);
  renderFeedPlan(cow);
}

// ---- Yem planı (inek detayı) ----
async function renderFeedPlan(cow) {
  const box = document.getElementById('feedBox');
  const feed = await api.get('/api/feed/cow/' + cow.id);
  const { plan, ration_type: type } = feed;
  const notes = [
    feed.note,
    feed.message && feed.message + (feed.reason === 'no_weight' ? '. ⚖️ Kilo Kontrolü bölümünden kilo girin' : ''),
    type === 'lactating' && !cow.status && 'Hayvanın durumu seçilmediği için sağmal rasyonu gösteriliyor. ✏️ Düzenle bölümünden durumunu seçin',
  ].filter(Boolean).map((text) => `<p class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm mb-3">${esc(text)}.</p>`).join('');
  const addRation = feed.reason === 'no_ration'
    ? `<button onclick="openFeedRation('${type}')" class="text-emerald-700 text-sm font-semibold hover:underline">+ ${esc(feed.ration_label)} gir</button>`
    : '';
  if (!plan) {
    box.innerHTML = notes + addRation;
    return;
  }

  let basis = `Son süt verimi ${plan.milk_liters} L olduğu için <b>%${plan.dm_percent}</b> esas alındı.`;
  if (feed.custom_dm) basis = `Rasyonda girilen <b>%${plan.dm_percent}</b> oranı kullanıldı.`;
  else if (type === 'fattening') basis = `Besi rasyonunda oran girilmediği için orta değer olan <b>%${plan.dm_percent}</b> kullanıldı.`;
  else if (plan.milk_liters == null) basis = `Süt verisi olmadığı için orta değer olan <b>%${plan.dm_percent}</b> esas alındı.`;
  const range = feed.custom_dm ? '' : `Bu hayvan günde <b>${plan.dm_min_kg}–${plan.dm_max_kg} kg</b> kuru madde tüketmeli (kilonun %2,5–3,5'i).`;
  const hasItems = plan.items.length > 0;
  box.innerHTML = `
    ${notes}
    <div class="grid ${hasItems ? 'grid-cols-3' : 'grid-cols-2'} gap-3 mb-4 text-center">
      <div class="bg-slate-50 rounded-lg p-3"><div class="text-xs text-slate-500">Canlı ağırlık</div><div class="text-lg font-bold">${plan.weight_kg} kg</div></div>
      <div class="bg-emerald-50 rounded-lg p-3"><div class="text-xs text-emerald-700">Kuru madde hedefi</div><div class="text-lg font-bold text-emerald-700">${plan.dm_target_kg} kg</div></div>
      ${hasItems ? `<div class="bg-amber-50 rounded-lg p-3"><div class="text-xs text-amber-700">Toplam yaş yem</div><div class="text-lg font-bold text-amber-700">${plan.total_fresh_kg} kg</div></div>` : ''}
    </div>
    <p class="text-sm text-slate-600 mb-3">${range} ${basis}</p>
    ${hasItems ? feedItemsTable(plan.items) : addRation}`;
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

const RATION_TABS = [['lactating', 'Sağmal'], ['dry', 'Kuru dönem'], ['fattening', 'Besi']];
const RATION_HELP = {
  lactating: 'Sağmal ineklere uygulanır. Miktar, kilo ve süt verimine göre hesaplanır.',
  dry: 'Kuru dönem rasyonu veteriner hekim kontrolünde ayrıca belirlenmelidir. Veterinerin verdiği karışımı ve kuru madde oranını girin. Tüm besinleri silip kaydederseniz rasyon kaldırılır.',
  fattening: 'Erkek besi hayvanlarına uygulanır. Karışımı veteriner veya zooteknistle belirleyin. Tüm besinleri silip kaydederseniz rasyon kaldırılır.',
};

async function openFeedRation(type = 'lactating') {
  const ration = await api.get('/api/feed/ingredients?type=' + type);
  rationRows = ration.ingredients.map((i) => ({ name: i.name, dry_matter_percent: i.dry_matter_percent, ration_percent: i.ration_percent }));
  const tab = ([value, label]) => `
    <button onclick="openFeedRation('${value}')" aria-pressed="${value === type}"
      class="px-3 py-1.5 rounded-lg text-sm font-semibold ${value === type ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">${label}</button>`;
  const dmField = type === 'lactating' ? '' : field(
    type === 'dry' ? 'Günlük kuru madde (canlı ağırlığın %\'si) *' : 'Günlük kuru madde (canlı ağırlığın %\'si, boşsa 3)',
    'dm_percent', 'number', false, ration.dm_percent ?? '', 'min="1" max="4"');
  showModal('🌾 Yem Rasyonu', `
    <div class="flex flex-wrap gap-2 mb-3">${RATION_TABS.map(tab).join('')}</div>
    <p class="text-sm text-slate-700 mb-2"><b>${RATION_HELP[type]}</b></p>
    <p class="text-sm text-slate-600 mb-3">
      <b>Karışım payı kuru madde bazındadır</b> ve toplamı %100 olmalı.
      <b>Kuru madde %</b> besinin içindeki su dışı oranıdır (silaj ≈ %30–35, arpa/buğday/süt yemi ≈ %88–90).
    </p>
    ${dmField}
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
    if (!validateForm()) return;
    if (!rationRows.length && type !== 'lactating' && ration.ingredients.length && !confirm('Bu rasyon kaldırılsın mı?')) return;
    try {
      ration.ingredients = (await api.send('PUT', '/api/feed/ingredients', { type, ingredients: rationRows, ...formData(['dm_percent']) })).ingredients;
      await renderHerdPlan();
      const selected = HERD.find((c) => c.id === selectedCowId);
      if (selected) renderFeedPlan(selected);
      flash('saveRation', 'Kaydedildi ✓');
    } catch (e) { showFormError(e.message); }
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
  if (!rationRows.length) { el.textContent = ''; return; }
  const ok = Math.abs(total - 100) <= 0.5;
  el.textContent = `Toplam: %${total}${ok ? ' ✓' : ' (100 olmalı)'}`;
  el.className = 'text-sm font-semibold ' + (ok ? 'text-emerald-700' : 'text-red-600');
}

// Her rasyonun besinleri farklı olduğu için hayvanlar rasyon türüne göre ayrı tablolarda gösterilir
async function renderHerdPlan() {
  const { cows, totals } = await api.get('/api/feed/plan');
  const box = document.getElementById('herdPlan');
  if (!box) return;
  if (!cows.length) { box.innerHTML = ''; return; }

  const label = (c) => c.tag_number + (c.name ? ' · ' + esc(c.name) : '');
  const tables = RATION_TABS.map(([type, title]) => {
    const group = cows.filter((c) => c.ration_type === type);
    if (!group.length) return '';
    const sample = group.find((c) => c.plan && c.plan.items.length);
    const names = sample ? sample.plan.items.map((i) => i.name) : [];
    const rows = group.map((c) => `
      <tr class="border-t">
        <td class="py-1.5 pr-2 font-medium">${label(c)}</td>
        ${c.plan && !c.reason
          ? `<td class="pr-2">${c.plan.weight_kg} kg</td>` + c.plan.items.map((i) => `<td class="pr-2">${i.fresh_kg}</td>`).join('') + `<td class="font-semibold">${c.plan.total_fresh_kg}</td>`
          : `<td colspan="${names.length + 2}" class="text-amber-700">${esc(c.message)}${c.plan ? ` (kuru madde hedefi ${c.plan.dm_target_kg} kg)` : ''}</td>`}
      </tr>`).join('');
    return `
      <h5 class="font-semibold text-sm mt-4 mb-1">${title}</h5>
      <div class="overflow-x-auto"><table class="w-full text-sm">
        <thead><tr class="text-left text-slate-400"><th class="pb-1 pr-2">Hayvan</th><th class="pr-2">Kilo</th>${names.map((n) => `<th class="pr-2">${esc(n)}</th>`).join('')}<th>Toplam</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }).join('');

  const calves = cows.filter((c) => c.reason === 'calf');
  box.innerHTML = `
    <h4 class="font-semibold">Sürü Günlük Yem Planı <span class="text-slate-400 font-normal text-sm">(kg yaş, tartıda konulacak)</span></h4>
    ${tables}
    ${calves.length ? `<h5 class="font-semibold text-sm mt-4 mb-1">Buzağılar</h5>
      <p class="text-sm text-amber-700">${calves.map(label).join(', ')}: yetişkin planı kapalı, ayrı buzağı programı uygulanmalı.</p>` : ''}
    <h5 class="font-semibold text-sm mt-4 mb-1">Sürü toplamı</h5>
    <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      ${totals.map((t) => `<span>${esc(t.name)}: <b class="text-amber-700">${t.fresh_kg} kg</b></span>`).join('')}
      <span>Toplam: <b class="text-amber-700">${Math.round(totals.reduce((s, t) => s + t.fresh_kg, 0) * 10) / 10} kg</b></span>
    </div>`;
}

function flash(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  const old = el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = old; }, 1500);
}

// Yetişkin dişide süt, erkekte ve buzağıda kilo grafiği
function renderChart(cow) {
  if (chart) { chart.destroy(); chart = null; }
  const ctx = document.getElementById('trendChart');
  if (!ctx) return; // kilo grafiği için henüz tartım yok
  if (!showsMilk(cow)) {
    chart = new Chart(ctx, weightChartConfig(cow.weight_history));
    return;
  }
  const records = cow.records;
  chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: records.map((r) => r.record_date),
      datasets: [
        { label: 'Süt (L)', data: records.map((r) => r.milk_liters), borderColor: '#059669', backgroundColor: '#05966922', tension: 0.3, fill: true, spanGaps: true },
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

const METRIC_LABELS = { lying_hours: 'Yatma süresi', feeding_hours: 'Yemlikte geçen süre' };

// Uyarı türüne göre başlık ve açıklama
function alertSummary(a) {
  if (a.alert_type === 'milk_trend') {
    return [`📉 Uzun Vadeli (30 Günlük) Verim Düşüşü — %${a.drop_percent}`,
      `${a.record_date} tarihine kadarki 30 günde: ilk 10 gün ortalaması ${a.avg_previous} L, son 10 gün ortalaması ${a.current_milk} L. Süt yavaş ama sürekli azalıyor.`];
  }
  if (a.alert_type === 'activity') {
    const parts = JSON.parse(a.details).map((d) => {
      const percent = d.diff_percent == null ? '' : `, %${Math.abs(d.diff_percent)}`;
      return `${METRIC_LABELS[d.metric]} ${d.current} saat; kendi ortalaması ${d.average} saat (${Math.abs(d.diff_hours)} saat${percent} ${d.diff_hours > 0 ? 'fazla' : 'az'}).`;
    });
    return ['🩺 Davranış Değişikliği — sağlık kontrolü önerilir', `${a.record_date}: ${parts.join(' ')}`];
  }
  return [`⚠ Süt Verimi Düşüşü — %${a.drop_percent}`, `${a.record_date}: ${a.current_milk} L (önceki ort. ${a.avg_previous} L)`];
}

function alertCard(a) {
  let report;
  if (a.ai_status === 'bekliyor') report = `<p class="text-amber-700 text-sm mt-2 animate-pulse">🧠 Yapay zeka analizi hazırlanıyor…</p>`;
  else if (a.ai_status === 'hata') report = `<p class="text-red-600 text-sm mt-2">${esc(a.ai_report || 'Rapor üretilemedi')}</p>`;
  else report = `<div class="prose prose-sm max-w-none mt-3 bg-white/70 rounded-lg p-3">${marked.parse(a.ai_report || '')}</div>`;

  const [title, text] = alertSummary(a);
  const [box, strong, soft] = a.alert_type === 'milk_drop'
    ? ['bg-red-50 border-red-200', 'text-red-700', 'text-red-600']
    : ['bg-orange-50 border-orange-200', 'text-orange-800', 'text-orange-700'];
  return `
    <div id="alert-${a.id}" class="${box} border rounded-xl p-5 mb-3">
      <div class="flex items-start justify-between gap-3">
        <div>
          <span class="font-bold ${strong}">${title}</span>
          <p class="text-sm ${soft} mt-1">${text}</p>
        </div>
        <button onclick="dismissAlert(${a.id})" class="${soft} hover:underline text-sm">Kapat</button>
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
let OPTIONS = null; // ırk grupları + cinsiyetler + durumlar (sunucudan bir kez alınır)

const openAddCow = () => openCowForm(null);
const openEditCow = (id) => openCowForm(HERD.find((c) => c.id === id));

// cow verilirse düzenleme, verilmezse yeni kayıt formu
async function openCowForm(cow) {
  if (!OPTIONS) OPTIONS = await api.get('/api/cows/options');
  const value = (key) => (cow && cow[key] != null ? esc(cow[key]) : '');
  const unlistedBreed = cow && cow.breed && !cow.breed_type;
  const breedSelect = `<label class="block mb-3"><span class="text-sm text-slate-600">Irk</span>
    <select id="f_breed" class="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2">
      <option value="">— Seçiniz —</option>
      ${unlistedBreed ? `<option value="${value('breed')}">${value('breed')}</option>` : ''}
      ${OPTIONS.breedGroups.map((g) => `<optgroup label="${esc(g.label)}">
        ${g.breeds.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}
      </optgroup>`).join('')}
    </select>
    <span id="breedInfo" class="block text-xs text-slate-500 mt-1"></span></label>`;
  showModal(cow ? `Düzenle: ${cow.tag_number}` : 'Yeni İnek Ekle', `
    ${cow ? '' : field('Küpe No *', 'tag_number', 'text', true)}
    ${field('İsim', 'name', 'text', false, value('name'))}
    ${selectField('Cinsiyet *', 'gender', [['', '— Seçiniz —'], ...OPTIONS.genders.map((g) => [g.value, g.label])])}
    ${breedSelect}
    ${pastDateField('Doğum Tarihi', 'birth_date', false, value('birth_date'))}
    ${selectField('Durum', 'status', [])}
    <p id="statusInfo" class="text-xs text-slate-500 -mt-2 mb-3"></p>
    ${cow ? '' : field('Kilo (kg)', 'current_weight', 'number', false, '', 'min="1" max="2000"')}
    ${selectField('Sağlık Durumu', 'health_status', [['saglikli','Sağlıklı'],['hasta','Hasta'],['tedavi','Tedavide']])}
    ${btn('Kaydet', 'saveCow')}
  `);
  if (cow) {
    for (const key of ['gender', 'breed', 'health_status']) document.getElementById('f_' + key).value = cow[key] || '';
  }
  fillStatusOptions(cow ? cow.status : '');
  for (const key of ['gender', 'birth_date']) {
    document.getElementById('f_' + key).onchange = () => fillStatusOptions(document.getElementById('f_status').value);
  }
  // Seçilen ırkın grubu ve kısa açıklaması
  document.getElementById('f_breed').onchange = (e) => {
    const g = OPTIONS.breedGroups.find((x) => x.breeds.some((b) => b.name === e.target.value));
    const b = g && g.breeds.find((x) => x.name === e.target.value);
    document.getElementById('breedInfo').textContent = b ? `${g.label.replace(/ \(.*\)/, '').replace(/lar$/, '')} · ${b.info}` : '';
  };
  document.getElementById('saveCow').onclick = async () => {
    const body = formData(['tag_number','name','gender','breed','birth_date','status','current_weight','health_status']);
    if (cow) clearGateResult();
    await saveAndRefresh(cow ? 'PUT' : 'POST', cow ? '/api/cows/' + cow.id : '/api/cows', body);
  };
}

// Durum seçenekleri cinsiyete ve doğum tarihine göre değişir
function fillStatusOptions(selected) {
  const gender = document.getElementById('f_gender').value;
  const birth = document.getElementById('f_birth_date').value;
  const age = birth ? Math.round((Date.parse(today()) - Date.parse(birth)) / 86400000) : null;
  const young = age !== null && age < CONFIG.calfAgeDays;
  let options = OPTIONS.statuses
    .filter((s) => (!gender || s.genders.includes(gender)) && (age === null || (s.value === 'calf') === young))
    .map((s) => [s.value, s.label]);
  if (!young && gender !== 'male') options = [['', '— Seçiniz (düve ise boş bırakın) —'], ...options];

  const select = document.getElementById('f_status');
  select.innerHTML = options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  if (options.some(([v]) => v === (selected || ''))) select.value = selected || '';
  let info = 'Doğum tarihi girilirse buzağı dönemi otomatik takip edilir.';
  if (young) info = `${CONFIG.calfAgeDays} günden küçük olduğu için otomatik olarak buzağı sayılır.`;
  else if (gender === 'female') info = '"Kuruda" seçilirse süt girişi kapanır. Doğum kaydedilince inek otomatik Sağmal olur.';
  document.getElementById('statusInfo').textContent = info;
}

function openDailyEntry(cowId) {
  showModal('Günlük Veri Girişi', `
    ${pastDateField('Tarih *', 'record_date', true, today())}
    ${field(`Süt (litre, 0–${CONFIG.milkMaxLiters})`, 'milk_liters', 'number', false, '', `min="0" max="${CONFIG.milkMaxLiters}"`)}
    <p class="text-xs text-slate-500 mb-2">Kilo, inek detayındaki ⚖️ Kilo Kontrolü bölümünden girilir.</p>
    ${btn('Kaydet', 'saveDaily')}
  `);
  document.getElementById('saveDaily').onclick = async () => {
    if (!validateForm()) return;
    try {
      const body = { cow_id: cowId, ...formData(['record_date','milk_liters']) };
      const res = await api.send('POST', '/api/daily', body);
      closeModal();
      await selectCow(cowId);
      if (res.alert || res.trend_alert) {
        // yeni uyarı oluştu — kullanıcıya küçük bir bilgi
        setTimeout(() => window.scrollTo({ top: document.getElementById('alertsBox').offsetTop, behavior: 'smooth' }), 300);
      }
    } catch (e) { showFormError(e.message); }
  };
}

function openHealth(cowId, isMale = false) {
  // Dişide süt, erkekte kesim (et) arınma tarihi istenir
  const untilKey = isMale ? 'meat_withdrawal_until' : 'milk_withdrawal_until';
  showModal('Sağlık Kaydı Ekle', `
    ${field('Tarih', 'event_date', 'date', false, today())}
    ${field('Teşhis / Açıklama *', 'diagnosis', 'text', true)}
    ${field('Tedavi', 'treatment')}
    ${checkboxField('İyileşti', 'is_resolved')}
    ${checkboxField('Antibiyotik kullanıldı', 'is_antibiotic')}
    <div id="withdrawalField" hidden>
      ${field(isMale ? 'Kesim (Et) Arınma Bitiş Tarihi *' : 'Süt Arınma Bitiş Tarihi *', untilKey, 'date')}
      <p class="text-xs text-slate-500 mb-2">İlacın prospektüsüne veya veterinerinize göre girin. ${isMale ? 'Bu gün dahil hayvan kesime gönderilmez.' : 'Bu gün dahil süt tanka verilmez.'}</p>
    </div>
    ${btn('Kaydet', 'saveHealth')}
  `);
  const antibiotic = document.getElementById('f_is_antibiotic');
  antibiotic.onchange = () => { document.getElementById('withdrawalField').hidden = !antibiotic.checked; };
  document.getElementById('saveHealth').onclick = async () => {
    if (!validateForm()) return;
    try {
      const body = formData(['event_date','diagnosis','treatment']);
      body.is_resolved = document.getElementById('f_is_resolved').checked ? 1 : 0;
      body.is_antibiotic = antibiotic.checked ? 1 : 0;
      if (antibiotic.checked) body[untilKey] = document.getElementById('f_' + untilKey).value;
      await api.send('POST', `/api/cows/${cowId}/health`, body);
      clearGateResult(); // eski test sonucu artık geçersiz olabilir
      closeModal(); await selectCow(cowId);
    } catch (e) { showFormError(e.message); }
  };
}

// ---- Yardımcılar ----
function recordsTable(records, hasMilk) {
  // Erkekte ve buzağıda yalnızca sensör verisi olan günler ve yatma/yemlik sütunları gösterilir
  if (!hasMilk) records = records.filter((r) => r.lying_hours != null || r.feeding_hours != null);
  if (!records.length) return '<p class="text-slate-400 text-sm">Kayıt yok.</p>';
  const rows = [...records].reverse().map((r) => `
    <tr class="border-t">
      <td class="py-1.5 pr-3">${r.record_date}</td>
      ${!hasMilk ? '' : `<td class="py-1.5 pr-3 font-medium">${r.milk_liters ?? '—'} L</td>`}
      <td class="py-1.5 pr-3">${r.lying_hours ?? '—'}</td>
      <td class="py-1.5">${r.feeding_hours ?? '—'}</td>
    </tr>`).join('');
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="text-left text-slate-400"><th class="pb-1">Tarih</th>${!hasMilk ? '' : '<th>Süt</th>'}<th>Yatma (sa)</th><th>Yemlik (sa)</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function healthRow(h) {
  return `<div class="text-sm border-l-2 ${h.is_resolved ? 'border-emerald-400' : 'border-amber-400'} pl-3 py-1 mb-2">
    <span class="text-slate-400">${h.event_date}</span> — <b>${esc(h.diagnosis)}</b>
    ${h.treatment ? `<span class="text-slate-500">· ${esc(h.treatment)}</span>` : ''}
    ${h.is_antibiotic ? `<span class="text-xs px-2 py-0.5 rounded-full bg-red-100 text-red-700">Antibiyotik · ${h.meat_withdrawal_until ? 'kesim' : 'süt'} arınma bitişi ${h.milk_withdrawal_until || h.meat_withdrawal_until || '—'}</span>` : ''}
    <span class="text-xs ${h.is_resolved ? 'text-emerald-600' : 'text-amber-600'}">${h.is_resolved ? 'İyileşti' : 'Devam ediyor'}</span>
  </div>`;
}

function healthTag(s) {
  const map = { saglikli: ['bg-emerald-100 text-emerald-700', 'Sağlıklı'], hasta: ['bg-red-100 text-red-700', 'Hasta'], tedavi: ['bg-amber-100 text-amber-700', 'Tedavide'] };
  const [cls, label] = map[s] || map.saglikli;
  return `<span class="text-xs px-2 py-0.5 rounded-full ${cls}">${label}</span>`;
}

function genderTag(g) {
  if (!g) return '<span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap border border-dashed border-slate-400 text-slate-600">Cinsiyet seçilmedi</span>';
  return g === 'male'
    ? '<span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap bg-sky-100 text-sky-700">♂ Erkek</span>'
    : '<span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap bg-pink-100 text-pink-700">♀ Dişi</span>';
}

const STATUS_STYLES = {
  lactating: ['bg-teal-100 text-teal-800', '🥛 Sağmal'],
  dry: ['bg-indigo-100 text-indigo-800', '🌙 Kuruda'],
  calf: ['bg-amber-100 text-amber-800', '🍼 Buzağı'],
  fattening: ['bg-orange-100 text-orange-800', '🐂 Besi'],
};
function statusTag(c) {
  const [cls, label] = STATUS_STYLES[c.status] || ['border border-dashed border-slate-400 text-slate-600', 'Durum seçilmedi'];
  return `<span class="text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${cls}">${label}</span>`;
}

function ageText(days) {
  if (days < CONFIG.calfAgeDays) return days + ' günlük';
  const months = Math.floor(days / 30.44);
  if (months < 24) return months + ' aylık';
  return Math.floor(days / 365.25) + ' yaşında';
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
  document.getElementById('formError').hidden = true;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modal').classList.remove('hidden');
}
function closeModal() { document.getElementById('modal').classList.add('hidden'); }
const modalOpen = () => !document.getElementById('modal').classList.contains('hidden');

// Hata, açık formun içinde gösterilir; form kapalıysa uyarı penceresi çıkar
function showFormError(message) {
  if (!modalOpen()) return alert(message);
  const box = document.getElementById('formError');
  box.textContent = '⚠ ' + message;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}

// Alandaki sorunu Türkçe açıklar, sorun yoksa null döner
function fieldProblem(el) {
  const v = el.validity;
  const isDate = el.type === 'date';
  if (v.badInput) return isDate ? 'geçerli bir tarih girin' : 'geçerli bir sayı girin';
  if (v.valueMissing) return 'bu alan boş bırakılamaz';
  if (isDate && v.rangeOverflow) return 'bugünden ileri bir tarih girilemez';
  if (isDate && v.rangeUnderflow) return 'bugün veya ileri bir tarih girin';
  if (v.rangeOverflow || v.rangeUnderflow) {
    return el.max ? `${el.min} ile ${el.max} arasında bir değer girin` : `en az ${el.min} girin`;
  }
  return null;
}

// Açık formdaki alanları denetler; ilk hatalı alanı işaretler
function validateForm() {
  if (!modalOpen()) return true;
  document.getElementById('formError').hidden = true;
  const inputs = [...document.querySelectorAll('#modalBody input[id^="f_"]')].filter((el) => !el.closest('[hidden]'));
  inputs.forEach((el) => el.removeAttribute('aria-invalid'));
  const invalid = inputs.find(fieldProblem);
  if (!invalid) return true;
  const label = invalid.closest('label').querySelector('span').textContent.replace(/\s*(\*|\(.*\).*)$/, '');
  invalid.setAttribute('aria-invalid', 'true');
  invalid.focus();
  showFormError(`${label}: ${fieldProblem(invalid)}`);
  return false;
}

// Sunucu onay isterse (ör. çok farklı kilo) sorar; onaylanırsa forceSave ile yeniden gönderir
async function sendWithConfirm(method, url, body) {
  try {
    return await api.send(method, url, body);
  } catch (e) {
    if (!e.data || !e.data.requiresConfirmation) throw e;
    if (!confirm(e.message)) throw new Error('Kaydedilmedi. Değeri düzeltip yeniden kaydedin.');
    return api.send(method, url, { ...body, forceSave: true });
  }
}

const pastDateField = (label, name, required, value = '') => field(label, name, 'date', required, value, `max="${today()}"`);

function field(label, name, type = 'text', required = false, value = '', attrs = '') {
  return `<label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
    <input id="f_${name}" type="${type}" value="${value}" ${required ? 'required' : ''} ${type === 'number' ? 'step="any"' : ''} ${attrs}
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
