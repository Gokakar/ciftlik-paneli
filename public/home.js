// Ana sayfa özeti ve hayvan listesi: özet kutuları, sürü dağılımı, arama ve filtreler.
// Yardımcılar ui.js, app.js ve herd.js'te tanımlıdır.

// ---- Ana sayfa ----
const HOME = { tasks: [], important: 0, notices: 0 }; // son yüklenen sayılar

function renderHome() {
  // Panel gece boyunca açık kalırsa (veya simülasyonda) tarih de yenilenir
  document.getElementById('pageDate').textContent =
    new Date().toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' });
  const sick = HERD.filter((c) => c.health_status !== 'saglikli').length;
  const urgent = HOME.tasks.filter((t) => t.days_left <= 0).length;
  const late = HOME.tasks.filter((t) => t.days_left < 0).length;
  const kpi = (name, value, label, text, action, tone = '') => `
    <button onclick="${action}" data-tone="${tone}" class="card kpi">
      <span class="kpi-icon">${icon(name)}</span>
      <span class="kpi-text"><b>${value}</b><span class="kpi-label">${label}</span><span class="kpi-note">${text}</span></span>
    </button>`;
  document.getElementById('kpis').innerHTML =
    kpi('list', HERD.length, 'Sürüdeki hayvan', `${HERD.filter((c) => c.status === 'lactating').length} sağmal`, "openHerd('all')") +
    kpi('alert', HOME.important, 'Önemli uyarısı olan', HOME.important ? 'Uyarıları göster' : 'Önemli uyarı yok', 'openAlertPanel()', HOME.important ? 'red' : '') +
    kpi('calendar', urgent, 'Bugünün işi', late ? `${late} tanesi gecikti` : `${HOME.tasks.length - urgent} yaklaşan iş`, 'scrollToTasks()', late ? 'red' : urgent ? 'amber' : '') +
    kpi('health', sick, 'Hasta veya tedavide', sick ? 'Hayvanları göster' : 'Kayıtlı hasta yok', "openHerd('sick')", sick ? 'amber' : '');

  const groups = FILTERS.filter((f) => f.status !== undefined)
    .map((f) => ({ ...f, count: HERD.filter(f.test).length })).filter((f) => f.count);
  document.getElementById('herdMix').innerHTML = groups.map((f) => `
    <button onclick="openHerd('${f.key}')" class="bar-row">
      <span>${f.label}</span>
      <span class="bar-track"><span class="bar-fill" style="width:${(f.count / HERD.length) * 100}%"></span></span>
      <b>${f.count}</b>
    </button>`).join('') || '<p class="empty">Henüz hayvan yok. Sağ üstteki düğmeyle ilk hayvanınızı ekleyin.</p>';

  const count = HOME.important + HOME.notices;
  document.querySelectorAll('[data-badge="home"]').forEach((el) => {
    el.hidden = !count;
    el.textContent = count > 99 ? '99+' : count;
    el.setAttribute('aria-label', `${HOME.important} hayvanda önemli uyarı, ${HOME.notices} bildirim`);
  });
}

function openAlertPanel() {
  const box = document.querySelector(`[data-key="${PANEL_KEY}"]`);
  if (!box) return toast('Önemli uyarı yok');
  box.open = true;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  box.querySelector('summary').focus({ preventScroll: true });
}

function scrollToTasks() {
  document.getElementById('tasksBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---- Hayvan listesi ----
const byStatus = (status, label) => ({ key: status || 'none', label, status, test: (c) => (c.status || null) === status });
const FILTERS = [
  { key: 'all', label: 'Tümü', test: () => true },
  { key: 'alerts', label: 'Uyarılı', test: (c) => c.open_alerts > 0 },
  { key: 'sick', label: 'Hasta / tedavide', test: (c) => c.health_status !== 'saglikli' },
  byStatus('lactating', 'Sağmal'),
  byStatus('dry', 'Kuruda'),
  byStatus('heifer', 'Düve'),
  byStatus('calf', 'Buzağı'),
  byStatus('fattening', 'Besi'),
  byStatus(null, 'Durumu seçilmedi'),
];
let herdFilter = 'all';
let herdSearch = '';

// Önemli uyarısı olanlar önce, sonra küpe numarasına göre
const byImportance = (a, b) =>
  (b.open_alerts > 0) - (a.open_alerts > 0) || a.tag_number.localeCompare(b.tag_number, 'tr', { numeric: true });

const matchesSearch = (c) => {
  const text = foldText(`${c.tag_number} ${c.name || ''} ${c.breed || ''}`);
  return foldText(herdSearch).split(/\s+/).every((word) => text.includes(word));
};

// Ana sayfadaki kutulardan liste, seçilen filtreyle açılır
function openHerd(filter) {
  showLeft = false;
  herdFilter = filter;
  setSearch('');
  showView('animals');
}

function setSearch(text) {
  herdSearch = text;
  document.getElementById('herdSearch').value = text;
  renderCowList();
}

function onSearch(text) {
  herdSearch = text;
  if (text.trim()) {
    herdFilter = 'all'; // arama bütün durumlarda yapılır
    if (currentView !== 'animals' || document.body.classList.contains('detail-open')) showView('animals');
  }
  renderCowList();
}

// Enter: ilk sonucu açar
function onSearchKey(event) {
  if (event.key !== 'Enter' || !herdSearch.trim()) return;
  const [first] = visibleAnimals();
  if (first) selectCow(first.id);
}

function visibleAnimals() {
  if (showLeft) return ANIMALS.filter((c) => c.exit_type && matchesSearch(c));
  const filter = FILTERS.find((f) => f.key === herdFilter);
  return HERD.filter((c) => filter.test(c) && matchesSearch(c)).sort(byImportance);
}

function showHerdTab(left) {
  showLeft = left;
  renderCowList();
}

function setFilter(key) {
  herdFilter = key;
  renderCowList();
}

function renderCowList() {
  const left = ANIMALS.filter((c) => c.exit_type);
  const tab = (isLeft, label) => `<button onclick="showHerdTab(${isLeft})" aria-pressed="${showLeft === isLeft}">${label}</button>`;
  document.getElementById('herdTabs').innerHTML = tab(false, `Sürü (${HERD.length})`) + tab(true, `Ayrılanlar (${left.length})`);

  const chips = showLeft ? [] : FILTERS
    .map((f) => ({ ...f, count: HERD.filter(f.test).length }))
    .filter((f) => f.count || f.key === herdFilter || f.key === 'all');
  document.getElementById('herdFilters').innerHTML = chips.map((f) =>
    `<button onclick="setFilter('${f.key}')" aria-pressed="${f.key === herdFilter}" class="chip">${f.label} ${f.count}</button>`).join('');

  const animals = visibleAnimals();
  document.getElementById('cowList').innerHTML = animals.length ? animals.map(cowCard).join('') : emptyListHtml(left);
}

function emptyListHtml(left) {
  if (!herdSearch.trim()) {
    return `<p class="card empty">${showLeft ? 'Satılan, ölen veya kesilen hayvan yok.' : HERD.length ? 'Bu filtrede hayvan yok.' : 'Sürüde hayvan yok.'}</p>`;
  }
  // Aranan hayvan diğer listede olabilir
  const other = (showLeft ? HERD : left).filter(matchesSearch).length;
  return `
    <div class="card empty">
      <p>“${esc(herdSearch)}” için sonuç yok.</p>
      ${other ? `<button onclick="showHerdTab(${!showLeft})" class="link-btn">${showLeft ? 'Sürüde' : 'Ayrılanlarda'} ${other} sonuç var</button>` : ''}
      <button onclick="setSearch('')" class="link-btn block">Aramayı temizle</button>
    </div>`;
}

const avatar = (c, cls = '') => {
  const type = { male: 'male', female: '' }[c.gender] ?? 'unknown';
  return `<span class="avatar ${type} ${cls}" aria-hidden="true">${esc((c.name || c.tag_number).trim().charAt(0).toLocaleUpperCase('tr'))}</span>`;
};

function cowCard(c) {
  let value = c.current_weight != null ? `${c.current_weight} kg` : '—';
  if (c.exit_type) value = trDate(c.exit_date);
  else if (showsMilk(c)) value = c.last_milk != null ? `${c.last_milk} L` : '—';
  const valueName = c.exit_type ? 'Ayrılma tarihi' : showsMilk(c) ? 'Son süt' : 'Kilo';
  const active = c.id === selectedCowId;
  return `
    <div id="cow-${c.id}" class="animal-row ${active ? 'active' : ''}">
      <button onclick="selectCow(${c.id})" class="row-hit" aria-label="${cowLabel(c)} sayfasını aç" ${active ? 'aria-current="true"' : ''}></button>
      ${avatar(c)}
      <div class="animal-info">
        <b>${esc(c.name || c.tag_number)}</b>
        <small>${[c.name && esc(c.tag_number), c.breed && esc(c.breed.replace(/ \(.*\)/, ''))].filter(Boolean).join(' · ') || 'Irk girilmedi'}</small>
        <div class="tags">${herdTag(c)}${c.exit_type || c.health_status === 'saglikli' ? '' : healthTag(c.health_status)}</div>
      </div>
      <div class="animal-side">
        <span title="${valueName}"><span class="sr-only">${valueName}: </span>${value}</span>
        ${c.open_alerts && !c.exit_type
          ? `<button onclick="openAnimalAlerts(event, ${c.id})" class="row-alert tag tag-red" aria-label="${cowLabel(c)}: ${c.open_alerts} önemli uyarıyı aç">⚠ ${c.open_alerts}</button>` : ''}
      </div>
    </div>`;
}
