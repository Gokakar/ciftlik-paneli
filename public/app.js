// Çiftlik paneli — istemci mantığı (vanilla JS).
const api = {
  async get(url) {
    const r = await fetch(url);
    if (!r.ok) {
      const data = await r.json().catch(() => null);
      if (data && data.loginRequired) showLogin();
      throw new Error((data && data.error) || r.statusText);
    }
    return r.json();
  },
  async send(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = r.status === 204 ? null : await r.json().catch(() => null);
    if (!r.ok) {
      if (data && data.loginRequired) showLogin();
      throw Object.assign(new Error((data && data.error) || r.statusText), { data });
    }
    return data;
  },
};

// ---- Giriş (yalnızca .env'de PANEL_PASSWORD varsa) ----
function showLogin() {
  const screen = document.getElementById('loginScreen');
  if (!screen.hidden) return;
  screen.hidden = false;
  document.getElementById('loginPassword').focus();
}

async function login(event) {
  event.preventDefault();
  const input = document.getElementById('loginPassword');
  const error = document.getElementById('loginError');
  error.hidden = true;
  try {
    await api.send('POST', '/api/auth/login', { password: input.value });
    location.reload(); // panel baştan, oturumla yüklenir
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    input.select();
  }
}

async function logout() {
  await api.send('POST', '/api/auth/logout', {}).catch(() => {});
  location.reload();
}

let CONFIG = { dropThresholdPercent: 15, lookbackDays: 7, calfAgeDays: 180, milkMaxLiters: 80, aiEnabled: false };
let selectedCowId = null;
let showLeft = false; // soldaki listede sürüden ayrılanlar mı gösteriliyor
let chart = null;
// Yerel tarih (toISOString UTC'dir, Türkiye'de 00:00–03:00 arası dünü verir)
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

// Tohumlama yetişkin dişide, süt bilgisi ise düve dışındaki yetişkin dişide gösterilir
const isAdultFemale = (c) => c.gender !== 'male' && !c.is_calf;
const showsMilk = (c) => isAdultFemale(c) && c.status !== 'heifer';

// ---- Başlangıç ----
init().catch((e) => {
  console.error(e);
  const box = document.getElementById('loadError');
  box.textContent = `Panel yüklenemedi (${e.message}). Programın çalıştığını kontrol edip sayfayı yenileyin.`;
  box.hidden = false;
});
async function init() {
  const access = await api.get('/api/auth');
  document.getElementById('logoutBtn').hidden = !access.passwordEnabled || !access.allowed;
  if (access.passwordEnabled && !access.allowed) return showLogin();
  CONFIG = await api.get('/api/config');
  document.getElementById('configLine').textContent =
    `Süt %${CONFIG.dropThresholdPercent} veya daha fazla düşerse uyarı verilir. Yapay zeka ${CONFIG.aiEnabled ? 'açık (' + CONFIG.model + ')' : 'kapalı'}.`;
  await Promise.all([loadCows(), loadDashboard()]);
  startNotifications();
  await applyRoute();
}

// ---- İnek listesi ----
async function loadCows() {
  updateHerd(await api.get('/api/cows?scope=all'));
  renderCowList();
}

// ---- İnek detayı ----
// Hayvanın sayfasına gider. Yalnızca bilgileri yenilemek için loadCow kullanılır.
function selectCow(id, { push = true } = {}) {
  // Başka hayvana geçince önceki hayvanın uyarı kutusu kapanır
  if (selectedCowId !== id) openBoxes.delete(`cow-${selectedCowId}`);
  showView('animals', { detail: true, hash: `#hayvan-${id}`, push });
  return loadCow(id, true);
}

/** switchTab: liste, hayvanın bulunduğu sekmeye (sürü / ayrılanlar) geçsin mi */
async function loadCow(id, switchTab = false) {
  const sameCow = selectedCowId === id && !!document.getElementById('tab-ozet');
  const wasLeft = selectedCowId === id && document.getElementById('detail').classList.contains('left-herd');
  selectedCowId = id;
  const [cow] = await Promise.all([api.get('/api/cows/' + id), loadCows()]);
  if (selectedCowId !== id) return; // bu arada başka hayvan seçildi
  const isLeft = !!cow.exit_type;
  if (switchTab || wasLeft !== isLeft) showLeft = isLeft;
  renderCowList();
  document.getElementById('detailEmpty').classList.add('hidden');
  const detail = document.getElementById('detail');
  detail.classList.remove('hidden');
  detail.classList.toggle('left-herd', isLeft); // ayrılan hayvanda yeni kayıt düğmeleri gizlenir

  // Aynı hayvan yenilenirken sayfa kaymasın, sonradan dolan bölümler yanıp sönmesin
  const old = sameCow ? saveDetailState(detail) : null;
  detail.innerHTML = `
    ${animalHeader(cow)}
    ${isLeft ? exitBanner(cow) : statusBanner(cow) + withdrawalBanner(cow)}
    <div id="alertsBox" class="empty:hidden">${alertsSection(cow)}</div>
    ${tabsHtml(animalTabs(cow))}`;
  if (isLeft && activeTab === 'yem') activeTab = 'ozet';
  showTab(activeTab);

  if (old) restoreDetailState(old);
  renderChart(cow);
  await Promise.all([renderFamily('familyBox', cow.id, 'selectCow'), isLeft ? null : renderFeedPlan(cow)]);
  if (selectedCowId === id) detail.style.minHeight = '';
}

function saveDetailState(detail) {
  detail.style.minHeight = `${detail.offsetHeight}px`; // içerik değişirken yükseklik azalıp sayfa kaymasın
  return {
    boxes: ['familyBox', 'feedBox'].map((boxId) => [boxId, document.getElementById(boxId)?.innerHTML]),
    tabScroll: detail.querySelector('.tabs').scrollLeft,
    focus: detail.contains(document.activeElement) ? document.activeElement.id : '',
  };
}

function restoreDetailState({ boxes, tabScroll, focus }) {
  for (const [boxId, html] of boxes) {
    const box = document.getElementById(boxId);
    if (box && html) box.innerHTML = html;
  }
  document.querySelector('#detail .tabs').scrollLeft = tabScroll;
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
}

// Ad, etiketler, öne çıkan bilgiler ve hızlı işlemler
function animalHeader(cow) {
  const hasMilk = showsMilk(cow);
  const canMilk = hasMilk && cow.status !== 'dry';
  const lastMilk = [...cow.records].reverse().find((r) => r.milk_liters != null);
  const fact = (label, value) => `<div class="fact"><span>${label}</span><b>${value}</b></div>`;
  const action = (onclick, label, primary) =>
    `<button data-edit onclick="${onclick}" class="btn ${primary ? 'btn-primary' : ''}">${icon('plus')}${label}</button>`;

  const facts = [
    fact('Yaş', cow.age_days != null ? ageText(cow.age_days) : '—'),
    fact('Son kilo', cow.current_weight ? `${cow.current_weight} kg` : '—'),
  ];
  if (hasMilk) facts.push(fact(lastMilk ? `Son süt · ${trDate(lastMilk.record_date)}` : 'Son süt', lastMilk ? `${lastMilk.milk_liters} L` : '—'));
  if (isAdultFemale(cow)) {
    facts.push(fact('Gebelik', { gebe: 'Gebe', bekliyor: 'Sonuç bekleniyor', bos: 'Gebe değil', kayit_yok: 'Kayıt yok' }[cow.pregnancy.status]));
  } else if (cow.weight_gain) {
    facts.push(fact('Son günlük artış', `${cow.weight_gain.last.daily_kg} kg`));
  }

  return `
    <div class="card">
      <div class="animal-head">
        ${avatar(cow, 'big')}
        <div class="flex-1 min-w-0">
          <h2>${esc(cow.tag_number)}${cow.name ? ' · ' + esc(cow.name) : ''}</h2>
          <p class="text-sm text-slate-600">${cow.breed ? esc(cow.breed) : 'Irk girilmedi'}</p>
          <div class="flex flex-wrap gap-1.5 mt-2">${herdTag(cow)}${lactationTag(cow)}${cow.exit_type ? '' : healthTag(cow.health_status)}${genderTag(cow.gender)}${breedTypeTag(cow.breed_type)}${purityTag(cow.breed_purity)}</div>
        </div>
        <button onclick="openEditCow(${cow.id})" class="btn" aria-label="Düzenle">${icon('edit')}<span class="hidden sm:inline">Düzenle</span></button>
      </div>
      <div class="facts">${facts.join('')}</div>
      <div class="actions">
        ${canMilk ? action(`openDailyEntry(${cow.id})`, 'Süt gir', true) : ''}
        ${action('openWeighing()', 'Kilo gir', !canMilk)}
        ${action(`openHealth(${cow.id}, ${cow.gender === 'male'})`, 'Sağlık kaydı')}
        ${isAdultFemale(cow) && cow.pregnancy.status !== 'gebe' ? action(`openInsemination(${cow.id})`, 'Tohumlama') : ''}
        ${canCalve(cow) ? action(`openCalving(${activePregnancyId(cow)}, ${cow.id})`, 'Doğum Gerçekleşti', !canMilk) : ''}
        <button data-edit onclick="openExit(${cow.id})" class="btn">${icon('exit')}Sürüden Çıkar</button>
      </div>
    </div>`;
}

// Laktasyon rozeti, ör. "2. Laktasyon • 48. Gün (Erken Dönem)". Sağım günü son doğumdan hesaplanır.
const PHASE_SHORT = { early: 'Erken Dönem', mid: 'Orta Dönem', late: 'Geç Dönem', dry: 'Kuru Dönem' };
function lactationText(l) {
  if (!l || (!l.lactation_number && l.dim == null)) return '';
  const parts = [];
  if (l.lactation_number) parts.push(`${l.lactation_number}. Laktasyon`);
  if (l.phase === 'dry') parts.push('Kuru Dönem');
  else if (l.dim != null) parts.push(`${l.dim}. Gün (${PHASE_SHORT[l.phase]})`);
  return parts.join(' • ');
}
function lactationTag(cow) {
  const text = lactationText(cow.lactation);
  if (text) return `<span class="tag tag-teal" title="Sağım günü, son doğumdan bu yana geçen gündür">${text}</span>`;
  // Sağmal ama son doğumu bilinmiyor: sağım günü ve evreye göre uyarı ayarı kullanılamaz
  if (cow.lactation && cow.status === 'lactating' && !cow.exit_type) {
    return '<span class="tag tag-outline" title="Düzenle bölümünden son doğum tarihini ve laktasyon sayısını girin">Laktasyon bilgisi yok</span>';
  }
  return '';
}

// Gebe veya kurudaki ineğe "Doğum Gerçekleşti"
const canCalve = (cow) => isAdultFemale(cow) && !cow.exit_type && (cow.pregnancy.status === 'gebe' || cow.status === 'dry');
const activePregnancyId = (cow) => {
  const r = cow.reproduction.find((x) => x.is_pregnant === 1 && !x.actual_calving_date);
  return r ? r.id : null;
};

// Sekmeler: [anahtar, başlık, içerik, yalnızca sürüdeki hayvanlarda mı]
function animalTabs(cow) {
  const isMale = cow.gender === 'male';
  const hasMilk = showsMilk(cow);
  const feedTitle = { fattening: 'Besi Rasyonu', dry: 'Kuru Dönem Rasyonu', heifer: 'Düve Rasyonu', calf: 'Buzağı Beslemesi' }[cow.status] || 'Günlük Yem İhtiyacı';
  const feed = `
    <div class="card">
      <div class="card-head">
        ${sectionTitle('feed', feedTitle)}
        ${cow.is_calf || !cow.status ? '' : `<button onclick="openFeedRation('${cow.status}')" class="link-btn">Rasyonu düzenle</button>`}
      </div>
      ${cow.status === 'fattening' ? gainTiles(cow.weight_gain) : ''}
      <div id="feedBox"><p class="empty">Hesaplanıyor…</p></div>
    </div>`;
  const health = `
    <div class="card">
      <div class="card-head">
        ${sectionTitle('health', 'Sağlık Geçmişi')}
        <button data-edit onclick="openHealth(${cow.id}, ${isMale})" class="link-btn">+ Kayıt Ekle</button>
      </div>
      ${cow.health.length ? cow.health.map(healthRow).join('') : '<p class="empty">Kayıt yok.</p>'}
    </div>`;
  const records = `
    <div class="card">
      <div class="card-head">${sectionTitle('list', 'Günlük Kayıtlar')}</div>
      <div id="recordsBox">${recordsTable(cow.records, hasMilk)}</div>
    </div>`;
  return [
    ['ozet', 'Özet', (hasMilk ? milkChartSection(cow) : weightChartSection(cow)) + activitySection(cow.records)],
    ['saglik', 'Sağlık ve aşı', health + vaccinationSection(cow)],
    ['soy', isAdultFemale(cow) ? 'Üreme ve soy' : 'Soy ağacı', reproductionSection(cow) + familySection()],
    ['yem', 'Yem', feed, true],
    ['kilo', isMale ? 'Kilo ve et' : 'Kilo', weightSection(cow) + (isMale ? compositionSection(cow) : '')],
    ['kayit', 'Kayıtlar', records],
  ];
}

// ---- Yem planı (inek detayı) ----
async function renderFeedPlan(cow) {
  const box = document.getElementById('feedBox');
  let feed;
  try {
    feed = await api.get('/api/feed/cow/' + cow.id);
  } catch (e) {
    box.innerHTML = `<p class="text-red-700 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
    return;
  }
  const { plan, ration_type: type } = feed;
  const notes = [
    feed.note,
    feed.message && feed.message + (feed.reason === 'no_weight' ? '. Yukarıdaki "Kilo gir" düğmesini kullanın' : ''),
  ].filter(Boolean).map((text) => `<p class="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm mb-3">${esc(text)}.</p>`).join('');
  const addRation = feed.reason === 'no_ration'
    ? `<button onclick="openFeedRation('${type}')" class="link-btn">+ ${esc(feed.ration_label)} gir</button>`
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
      ${hasItems ? `<div class="bg-amber-50 rounded-lg p-3"><div class="text-xs text-amber-800">Toplam yaş yem</div><div class="text-lg font-bold text-amber-800">${plan.total_fresh_kg} kg</div></div>` : ''}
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
      <td class="py-1.5 font-bold text-amber-800">${i.fresh_kg} kg</td>
    </tr>`).join('');
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="text-left text-slate-500"><th class="pb-1">Besin</th><th>Karışım payı</th><th>Kuru madde</th><th>Konulacak (yaş)</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

// ---- Yem rasyonu (karışım düzenleme + sürü planı) ----
let rationRows = [];

const RATION_TABS = [['lactating', 'Sağmal'], ['dry', 'Kuru dönem'], ['heifer', 'Düve'], ['fattening', 'Besi']];
const RATION_HELP = {
  lactating: 'Sağmal ineklere uygulanır. Miktar, kilo ve süt verimine göre hesaplanır.',
  dry: 'Kuru dönem rasyonu veteriner hekim kontrolünde ayrıca belirlenmelidir. Veterinerin verdiği karışımı ve kuru madde oranını girin. Tüm besinleri silip kaydederseniz rasyon kaldırılır.',
  heifer: 'Buzağı dönemi bitmiş, henüz doğurmamış dişilere uygulanır. Uzmanınızın verdiği karışımı ve kuru madde oranını girin. Tüm besinleri silip kaydederseniz rasyon kaldırılır.',
  fattening: 'Erkek besi hayvanlarına uygulanır. Karışımı veteriner veya zooteknistle belirleyin. Tüm besinleri silip kaydederseniz rasyon kaldırılır.',
};

async function openFeedRation(type = 'lactating') {
  const ration = await api.get('/api/feed/ingredients?type=' + type);
  rationRows = ration.ingredients.map((i) => ({ name: i.name, dry_matter_percent: i.dry_matter_percent, ration_percent: i.ration_percent }));
  const tab = ([value, label]) => `
    <button onclick="openFeedRation('${value}')" aria-pressed="${value === type}"
      class="chip">${label}</button>`;
  const dmField = type === 'lactating' ? '' : field(
    type !== 'fattening' ? 'Günlük kuru madde (canlı ağırlığın %\'si) *' : 'Günlük kuru madde (canlı ağırlığın %\'si, boşsa 3)',
    'dm_percent', 'number', false, ration.dm_percent ?? '', 'min="1" max="4"');
  showModal('Yem Rasyonu', `
    <div class="flex flex-wrap gap-2 mb-3">${RATION_TABS.map(tab).join('')}</div>
    <p class="text-sm text-slate-700 mb-2"><b>${RATION_HELP[type]}</b></p>
    ${type === 'lactating' && ration.note ? `<p class="bg-amber-50 border border-amber-300 text-amber-900 rounded-lg px-3 py-2 text-sm mb-3">⚠️ ${esc(ration.note)}.</p>` : ''}
    <p class="text-sm text-slate-600 mb-3">
      <b>Karışım payı kuru madde bazındadır</b> ve toplamı %100 olmalı.
      <b>Kuru madde %</b> besinin içindeki su dışı oranıdır (silaj ≈ %30–35, arpa/buğday/süt yemi ≈ %88–90).
    </p>
    ${dmField}
    <div class="overflow-x-auto"><table class="w-full text-sm mb-2">
      <thead><tr class="text-left text-slate-500"><th class="pb-1">Besin</th><th>Kuru madde %</th><th>Karışım payı %</th><th></th></tr></thead>
      <tbody id="rationBody"></tbody>
    </table></div>
    <div class="flex items-center justify-between mb-2">
      <button id="addRationRow" class="link-btn">+ Besin ekle</button>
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
      <td class="py-1 w-8 text-center"><button data-del="${idx}" class="btn btn-icon text-red-700" title="Sil" aria-label="Besini sil">✕</button></td>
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

  const label = cowLabel;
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
          : `<td colspan="${names.length + 2}" class="text-amber-800">${esc(c.message)}${c.plan ? ` (kuru madde hedefi ${c.plan.dm_target_kg} kg)` : ''}</td>`}
      </tr>`).join('');
    return `
      <h5 class="font-semibold text-sm mt-4 mb-1">${title}</h5>
      <div class="overflow-x-auto"><table class="w-full text-sm">
        <thead><tr class="text-left text-slate-500"><th class="pb-1 pr-2">Hayvan</th><th class="pr-2">Kilo</th>${names.map((n) => `<th class="pr-2">${esc(n)}</th>`).join('')}<th>Toplam</th></tr></thead>
        <tbody>${rows}</tbody></table></div>`;
  }).join('');

  const calves = cows.filter((c) => c.reason === 'calf');
  const noStatus = cows.filter((c) => c.reason === 'no_status');
  box.innerHTML = `
    <h4 class="font-semibold">Sürü Günlük Yem Planı <span class="text-slate-500 font-normal text-sm">(kg yaş, tartıda konulacak)</span></h4>
    ${tables}
    ${calves.length ? `<h5 class="font-semibold text-sm mt-4 mb-1">Buzağılar</h5>
      <p class="text-sm text-amber-800">${calves.map(label).join(', ')}: yetişkin planı kapalı, ayrı buzağı programı uygulanmalı.</p>` : ''}
    ${noStatus.length ? `<h5 class="font-semibold text-sm mt-4 mb-1">Durumu seçilmeyenler</h5>
      <p class="text-sm text-amber-800">${noStatus.map(label).join(', ')}: yem hesaplanmadı. Hayvanın sayfasında Düzenle'den durumunu seçin.</p>` : ''}
    <h5 class="font-semibold text-sm mt-4 mb-1">Sürü toplamı</h5>
    <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm">
      ${totals.map((t) => `<span>${esc(t.name)}: <b class="text-amber-800">${t.fresh_kg} kg</b></span>`).join('')}
      <span>Toplam: <b class="text-amber-800">${Math.round(totals.reduce((s, t) => s + t.fresh_kg, 0) * 10) / 10} kg</b></span>
    </div>`;
}

function flash(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  const old = el.textContent;
  el.textContent = text;
  setTimeout(() => { el.textContent = old; }, 1500);
}

// Sağılan inekte süt, diğerlerinde kilo grafiği
let milkRange = 90; // gün; 0 = tüm kayıtlar
let chartCow = null;

function milkChartSection(cow) {
  if (!cow.records.some((r) => r.milk_liters != null)) {
    return `<div class="card">${sectionTitle('milk', 'Süt Verimi')}<p class="empty mt-2">Henüz süt kaydı yok.${cow.exit_type ? '' : ' "Süt gir" ile ilk kaydı ekleyin.'}</p></div>`;
  }
  const range = (days, label) =>
    `<button data-range="${days}" onclick="setMilkRange(${days})" aria-pressed="${milkRange === days}" class="px-3">${label}</button>`;
  return `
    <div class="card">
      <div class="card-head">
        ${sectionTitle('milk', 'Süt Verimi (litre)')}
        <div class="segmented" role="group" aria-label="Grafik dönemi">${range(30, '30 gün')}${range(90, '90 gün')}${range(0, 'Tümü')}</div>
      </div>
      <p id="milkSummary" class="text-sm text-slate-600 mb-3"></p>
      <div class="chart-box"><canvas id="trendChart" role="img" aria-label="Süt grafiği. Değerler Kayıtlar sekmesinde listelenir."></canvas></div>
    </div>`;
}

function setMilkRange(days) {
  milkRange = days;
  document.querySelectorAll('[data-range]').forEach((el) => el.setAttribute('aria-pressed', Number(el.dataset.range) === days));
  renderChart(chartCow);
}

function renderChart(cow) {
  chartCow = cow;
  if (chart) { chart.destroy(); chart = null; }
  const ctx = document.getElementById('trendChart');
  if (!ctx) return; // gösterilecek kayıt yok
  if (!showsMilk(cow)) {
    chart = new Chart(ctx, weightChartConfig(cow.weight_history));
    return;
  }
  const all = cow.records.filter((r) => r.milk_liters != null).map((r) => ({ x: Date.parse(r.record_date), y: r.milk_liters }));
  // Dönem son süt kaydından geriye sayılır; kurudaki ineğin eski kayıtları da görülebilsin
  const from = milkRange ? all[all.length - 1].x - (milkRange - 1) * 86400000 : 0;
  const points = all.filter((p) => p.x >= from);
  const average = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  document.getElementById('milkSummary').innerHTML =
    `Ortalama <b>${Math.round(average * 10) / 10} L</b> · ${points.length} kayıt`;
  chart = new Chart(ctx, timeChartConfig({ points, label: 'Süt', unit: 'L', color: MILK_COLOR }));
}

// ---- Formlar / modallar ----
let OPTIONS = null; // ırk grupları + cinsiyetler + durumlar (sunucudan bir kez alınır)

const openAddCow = () => openCowForm(null);
const openEditCow = (id) => openCowForm(ANIMALS.find((c) => c.id === id));

// cow verilirse düzenleme, verilmezse yeni kayıt formu. preset: yeni kayıtta dolu gelecek alanlar
async function openCowForm(cow, preset = {}) {
  if (!OPTIONS) OPTIONS = await api.get('/api/cows/options');
  const initial = cow || preset;
  const value = (key) => (initial[key] != null ? esc(initial[key]) : '');
  const unlistedBreed = cow && cow.breed && !cow.breed_type;
  const breedSelect = `<label class="block mb-3"><span class="text-sm text-slate-600">Irk</span>
    <select id="f_breed" class="input mt-1">
      <option value="">— Seçiniz —</option>
      ${unlistedBreed ? `<option value="${value('breed')}">${value('breed')}</option>` : ''}
      ${OPTIONS.breedGroups.map((g) => `<optgroup label="${esc(g.label)}">
        ${g.breeds.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('')}
      </optgroup>`).join('')}
    </select>
    <span id="breedInfo" class="block text-xs text-slate-500 mt-1"></span></label>`;
  showModal(cow ? `Düzenle: ${cow.tag_number}` : 'Yeni Hayvan Ekle', `
    ${cow ? '' : field('Küpe No *', 'tag_number', 'text', true)}
    ${field('İsim', 'name', 'text', false, value('name'))}
    ${selectField('Cinsiyet *', 'gender', [['', '— Seçiniz —'], ...OPTIONS.genders.map((g) => [g.value, g.label])])}
    ${breedSelect}
    ${selectField('Irk Saflığı', 'breed_purity', [['', '— Bilinmiyor —'], ...(OPTIONS.breedPurities || []).map((p) => [p, p])])}
    ${pastDateField('Doğum Tarihi', 'birth_date', false, value('birth_date'))}
    ${parentField('mother', 'Annesi (küpe no)', initial, cow && cow.id)}
    ${parentField('father', 'Babası (boğa / sperma kodu)', initial, cow && cow.id)}
    ${selectField('Durum', 'status', [])}
    <p id="statusInfo" class="text-xs text-slate-500 -mt-2 mb-3"></p>
    <div id="lactationBox">
      ${pastDateField('Son Doğum Tarihi', 'last_calving_date', false, value('last_calving_date'))}
      ${field('Laktasyon Sayısı (kaç kez doğurdu)', 'lactation_number', 'number', false, value('lactation_number'), 'min="0" max="20"')}
      <p class="text-xs text-slate-500 -mt-2 mb-3">Sağımdayken satın alınan inek için girin. Sağım günü bu tarihten hesaplanır. Doğum kaydedilince ikisi de kendiliğinden güncellenir.</p>
    </div>
    ${cow ? '' : field('Kilo (kg)', 'current_weight', 'number', false, '', 'min="1" max="2000"')}
    ${selectField('Sağlık Durumu', 'health_status', [['saglikli','Sağlıklı'],['hasta','Hasta'],['tedavi','Tedavide']])}
    ${btn('Kaydet', 'saveCow')}
  `);
  for (const key of ['gender', 'breed', 'breed_purity', 'health_status']) {
    if (cow || initial[key]) document.getElementById('f_' + key).value = initial[key] || '';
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
    const body = formData(['tag_number','name','gender','breed','breed_purity','birth_date','status','current_weight','health_status']);
    if (!document.getElementById('lactationBox').hidden) Object.assign(body, formData(['last_calving_date', 'lactation_number']));
    Object.assign(body, parentData('mother', 'father'));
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
    .map((s) => [s.value, s.value === 'heifer' ? 'Düve (henüz doğurmadı)' : s.label]);
  if (!young && gender !== 'male') options = [['', '— Seçiniz —'], ...options];

  const select = document.getElementById('f_status');
  select.innerHTML = options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  if (options.some(([v]) => v === (selected || ''))) select.value = selected || '';
  let info = 'Doğum tarihi girilirse buzağı dönemi otomatik takip edilir.';
  if (young) info = `${CONFIG.calfAgeDays} günden küçük olduğu için otomatik olarak buzağı sayılır.`;
  else if (gender === 'female') info = 'Yem rasyonu bu duruma göre seçilir. "Kuruda" veya "Düve" seçilirse süt girişi kapanır. Yeni doğum kaydedilince inek otomatik Sağmal olur.';
  document.getElementById('statusInfo').textContent = info;
  // Laktasyon alanları yalnızca yetişkin dişide
  const box = document.getElementById('lactationBox');
  if (box) box.hidden = gender === 'male' || young;
}

function openDailyEntry(cowId) {
  showModal('Günlük Veri Girişi', `
    ${pastDateField('Tarih *', 'record_date', true, today())}
    ${field(`Süt (litre, 0–${CONFIG.milkMaxLiters})`, 'milk_liters', 'number', false, '', `min="0" max="${CONFIG.milkMaxLiters}"`)}
    <p class="text-xs text-slate-500 mb-2">Kiloyu, hayvanın sayfasındaki "Kilo gir" düğmesiyle kaydedebilirsiniz.</p>
    <details class="mb-3">
      <summary class="text-sm font-semibold cursor-pointer">Su içme (sensör tahmini, isteğe bağlı)</summary>
      <p class="text-xs text-slate-500 my-2">Normalde boyun sensörü gönderir; deneme için elle girilebilir. Boş bırakılırsa var olan değer değişmez.</p>
      ${field('Su başında geçen süre (dakika, 0–300)', 'drinking_minutes', 'number', false, '', 'min="0" max="300"')}
      ${field('Su başına gidiş sayısı (0–50)', 'drinking_visits', 'number', false, '', 'min="0" max="50"')}
    </details>
    ${btn('Kaydet', 'saveDaily')}
  `);
  document.getElementById('saveDaily').onclick = async () => {
    if (!validateForm()) return;
    try {
      const body = { cow_id: cowId, ...formData(['record_date','milk_liters','drinking_minutes','drinking_visits']) };
      const res = await api.send('POST', '/api/daily', body);
      closeModal();
      const isNew = [res.alert, res.trend_alert, res.drinking_alert].some((a) => a && a.priority === 'high');
      toast('Kaydedildi');
      await Promise.all([loadAlertPanel(), loadCow(cowId)]);
      // Yeni önemli uyarıda kapalı kutu görünür yapılır, içeriği kullanıcı açar
      if (isNew) document.getElementById('alertsBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) { showFormError(e.message); }
  };
}

function openHealth(cowId, isMale = false) {
  // Kesim (et) arınması herkeste, süt arınması yalnızca dişide istenir
  const untilKeys = isMale ? ['meat_withdrawal_until'] : ['milk_withdrawal_until', 'meat_withdrawal_until'];
  showModal('Sağlık Kaydı Ekle', `
    ${field('Tarih', 'event_date', 'date', false, today())}
    ${field('Teşhis / Açıklama *', 'diagnosis', 'text', true)}
    ${field('Tedavi', 'treatment')}
    ${checkboxField('İyileşti', 'is_resolved')}
    ${checkboxField('Antibiyotik kullanıldı', 'is_antibiotic')}
    <div id="withdrawalField" hidden>
      ${isMale ? '' : field('Süt Arınma Bitiş Tarihi *', 'milk_withdrawal_until', 'date', true)}
      ${field('Kesim (Et) Arınma Bitiş Tarihi *', 'meat_withdrawal_until', 'date', true)}
      <p class="text-xs text-slate-500 mb-2">İlacın prospektüsüne veya veterinerinize göre girin. Son gün dahil ${isMale ? '' : 'süt tanka verilmez ve '}hayvan kesime gönderilmez.</p>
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
      if (antibiotic.checked) Object.assign(body, formData(untilKeys));
      await api.send('POST', `/api/cows/${cowId}/health`, body);
      clearGateResult(); // eski test sonucu artık geçersiz olabilir
      closeModal();
      toast('Kaydedildi');
      await loadCow(cowId);
    } catch (e) { showFormError(e.message); }
  };
}

// ---- Yardımcılar ----
const RECORD_ROWS = 30; // ilk açılışta gösterilen günlük kayıt

let expandedRecords = null; // bütün kayıtları açılan hayvan; yenilenince açık kalsın

function showAllRecords(button) {
  expandedRecords = selectedCowId;
  document.querySelectorAll('#recordsBox tr[hidden]').forEach((row) => { row.hidden = false; });
  button.remove();
}

function recordsTable(records, hasMilk) {
  // Erkekte ve buzağıda yalnızca sensör verisi olan günler ve sensör sütunları gösterilir
  if (!hasMilk) records = records.filter((r) => r.lying_hours != null || r.feeding_hours != null || r.drinking_minutes != null || r.drinking_visits != null);
  const hasDrinking = records.some((r) => r.drinking_minutes != null || r.drinking_visits != null);
  if (!records.length) return '<p class="empty">Kayıt yok.</p>';
  const limit = expandedRecords === selectedCowId ? Infinity : RECORD_ROWS;
  const rows = [...records].reverse().map((r, i) => `
    <tr class="border-t" ${i >= limit ? 'hidden' : ''}>
      <td class="py-1.5 pr-3">${trDate(r.record_date)}</td>
      ${!hasMilk ? '' : `<td class="py-1.5 pr-3 font-medium">${r.milk_liters ?? '—'} L</td>`}
      <td class="py-1.5 pr-3">${r.lying_hours ?? '—'}</td>
      <td class="py-1.5 pr-3">${r.feeding_hours ?? '—'}</td>
      ${hasDrinking ? `<td class="py-1.5 pr-3">${r.drinking_minutes ?? '—'}</td><td class="py-1.5">${r.drinking_visits ?? '—'}</td>` : ''}
    </tr>`).join('');
  return `<div class="overflow-x-auto"><table class="w-full text-sm">
    <thead><tr class="text-left text-slate-500"><th class="pb-1">Tarih</th>${!hasMilk ? '' : '<th>Süt</th>'}<th>Yatma (sa)</th><th>Yemlik (sa)</th>${hasDrinking ? '<th>Su (dk)*</th><th>Su gidişi*</th>' : ''}</tr></thead>
    <tbody>${rows}</tbody></table></div>
    ${hasDrinking ? '<p class="text-xs text-slate-500 mt-2">* Sensör tahmini: boyun sensörünün su başında geçen süre ve gidiş tahminidir, litre ölçümü değildir.</p>' : ''}
    ${records.length > limit ? `<button onclick="showAllRecords(this)" class="btn w-full mt-3">Tüm kayıtları göster (${records.length})</button>` : ''}`;
}

function healthRow(h) {
  return `<div class="text-sm border-l-2 ${h.is_resolved ? 'border-emerald-400' : 'border-amber-400'} pl-3 py-1 mb-2">
    <span class="text-slate-500">${trDate(h.event_date)}</span> — <b>${esc(h.diagnosis)}</b>
    ${h.treatment ? `<span class="text-slate-500">· ${esc(h.treatment)}</span>` : ''}
    ${h.is_antibiotic ? `<span class="block my-1 text-xs font-semibold text-red-700">Antibiyotik · arınma bitişi: ${h.milk_withdrawal_until ? `süt ${trDate(h.milk_withdrawal_until)}, ` : ''}kesim ${trDate(h.meat_withdrawal_until, 'girilmemiş')}</span>` : ''}
    <span class="text-xs ${h.is_resolved ? 'text-emerald-700' : 'text-amber-800'}">${h.is_resolved ? 'İyileşti' : 'Devam ediyor'}</span>
  </div>`;
}

function healthTag(s) {
  const [cls, label] = { hasta: ['tag-red', 'Hasta'], tedavi: ['tag-amber', 'Tedavide'] }[s] || ['tag-green', 'Sağlıklı'];
  return `<span class="tag ${cls}">${label}</span>`;
}

function genderTag(g) {
  if (!g) return '<span class="tag tag-outline">Cinsiyet seçilmedi</span>';
  return g === 'male' ? '<span class="tag tag-blue">♂ Erkek</span>' : '<span class="tag tag-pink">♀ Dişi</span>';
}

const STATUS_STYLES = {
  lactating: ['tag-teal', 'Sağmal'],
  dry: ['tag-indigo', 'Kuruda'],
  heifer: ['tag-lime', 'Düve'],
  calf: ['tag-amber', 'Buzağı'],
  fattening: ['tag-orange', 'Besi'],
};
function statusTag(c) {
  const style = STATUS_STYLES[c.status];
  return style ? `<span class="tag tag-dot ${style[0]}">${style[1]}</span>` : '<span class="tag tag-outline">Durum seçilmedi</span>';
}

function ageText(days) {
  if (days < CONFIG.calfAgeDays) return days + ' günlük';
  const months = Math.floor(days / 30.44);
  if (months < 24) return months + ' aylık';
  return Math.floor(days / 365.25) + ' yaşında';
}

const purityTag = (p) => (p ? `<span class="tag tag-lime">${esc(p)}</span>` : '');

function breedTypeTag(t) {
  const label = { sut: 'Sütçü ırk', et: 'Etçi ırk', kombine: 'Kombine ırk' }[t];
  return label ? `<span class="tag">${label}</span>` : '';
}

// Modal & form primitifleri
let modalOpener = null; // pencere kapanınca klavye odağı buraya döner

function showModal(title, html, wide = false) {
  if (!modalOpen()) modalOpener = document.activeElement;
  const box = document.getElementById('modalBox');
  box.classList.toggle('max-w-md', !wide);
  box.classList.toggle('max-w-3xl', wide);
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('formError').hidden = true;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modal').classList.remove('hidden');
  document.body.style.overflow = 'hidden'; // arkadaki sayfa kaymasın
  box.scrollTop = 0;
  box.focus();
}
function closeModal() {
  document.getElementById('modal').classList.add('hidden');
  document.body.style.overflow = '';
  if (modalOpener && modalOpener.isConnected) modalOpener.focus({ preventScroll: true });
}
document.addEventListener('keydown', (e) => {
  if (!modalOpen()) return;
  if (e.key === 'Escape') closeModal();
  if (e.key !== 'Tab') return;
  // Klavye odağı pencerenin içinde kalır
  const items = [...document.querySelectorAll('#modalBox :is(button, input, select, summary)')].filter((el) => el.offsetParent && !el.disabled);
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && [first, document.getElementById('modalBox')].includes(document.activeElement)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
const modalOpen = () => !document.getElementById('modal').classList.contains('hidden');

// Hata, açık formun içinde gösterilir; form kapalıysa uyarı penceresi çıkar
function showFormError(message) {
  if (!modalOpen()) return alert(trText(message));
  const box = document.getElementById('formError');
  box.textContent = '⚠ ' + trText(message);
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
    if (!confirm(trText(e.message))) throw new Error('Kaydedilmedi. Değeri düzeltip yeniden kaydedin.');
    return api.send(method, url, { ...body, forceSave: true });
  }
}

const pastDateField = (label, name, required, value = '') => field(label, name, 'date', required, value, `max="${today()}"`);

function field(label, name, type = 'text', required = false, value = '', attrs = '') {
  return `<label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
    <input id="f_${name}" type="${type}" value="${value}" ${required ? 'required' : ''} ${type === 'number' ? 'step="any"' : ''} ${attrs}
      class="input mt-1"></label>`;
}
function selectField(label, name, options) {
  return `<label class="block mb-3"><span class="text-sm text-slate-600">${label}</span>
    <select id="f_${name}" class="input mt-1">
      ${options.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}
    </select></label>`;
}
function checkboxField(label, name) {
  return `<label class="flex items-center gap-2 mb-3"><input id="f_${name}" type="checkbox" class="w-5 h-5 accent-emerald-700"><span class="text-sm text-slate-700">${label}</span></label>`;
}
function btn(label, id) {
  return `<button id="${id}" class="btn btn-primary w-full mt-2">${label}</button>`;
}
function formData(names) {
  const o = {};
  names.forEach((n) => { const el = document.getElementById('f_' + n); if (el) o[n] = el.value; });
  return o;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
