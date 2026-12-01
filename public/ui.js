// Ortak arayüz parçaları: simgeler, tarih yazımı, sayfalar arası geçiş, sekmeler ve kısa mesaj.
// Diğer dosyalardan önce yüklenir.

// ---- Simgeler (24×24 çizgi) ----
const ICON_PATHS = {
  home: 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  tree: 'M12 8V5M12 8v4M5 16v-4h14v4M10 2h4v3h-4zM3 16h4v4H3zM17 16h4v4h-4z',
  feed: 'M12 21v-9M12 12c0-4-3-7-8-7 0 5 3 7 8 7zM12 16c0-4 3-6 8-6 0 4-3 6-8 6z',
  plus: 'M12 5v14M5 12h14',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
  search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  exit: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9',
  alert: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5',
  health: 'M12 21S3 15 3 8.5A4.5 4.5 0 0112 7a4.5 4.5 0 019 1.5C21 15 12 21 12 21z',
  scale: 'M6 4h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2zM7.5 11a4.5 4.5 0 019 0zM12 11l1.5-2.5',
  milk: 'M9 3h6v4l2 4v10H7V11l2-4zM7 14h10',
  syringe: 'M17 3l4 4M19 5l-3 3M13 5l6 6M14.5 6.5L6 15v3h3l8.5-8.5M6 18l-3 3M9 12l2 2M12 9l2 2',
  moon: 'M20 14A8 8 0 1110 4a7 7 0 0010 10z',
  door: 'M6 21V3h12v18M3 21h18M14 12h.01',
  chart: 'M4 4v16h16M7 15l4-5 3 3 5-7',
  sensor: 'M12 12h.01M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7M5.5 18.5a9 9 0 010-13M18.5 5.5a9 9 0 010 13',
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
};

const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name]}"/></svg>`;
const sectionTitle = (name, text) => `<h3 class="section-title">${icon(name)}${text}</h3>`;

// HTML'de data-icon ile yazılan simgeler
document.querySelectorAll('[data-icon]').forEach((el) => { el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)); });

// ---- Tarih (gösterim: 01.12.2026; sunucuyla iletişimde YYYY-AA-GG kullanılır) ----
const trText = (text) => String(text).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, '$3.$2.$1');
const trDate = (date, empty = '—') => (date ? trText(date) : empty);

// ---- Arama: büyük-küçük harf ve Türkçe karakter farkı gözetilmez ----
const foldText = (text) => String(text ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '');

// ---- Sayfalar ----
// Adresler: #ana-sayfa, #hayvanlar, #hayvan-12. Tarayıcının geri düğmesi de çalışır.
const VIEWS = { home: ['Ana Sayfa', '#ana-sayfa'], animals: ['Hayvanlar', '#hayvanlar'] };
let currentView = 'home';

/** detail: telefonda liste yerine hayvan sayfası gösterilir (bilgisayarda ikisi yan yanadır) */
function showView(view, { detail = false, hash = VIEWS[view][1], push = true } = {}) {
  const changed = location.hash !== hash;
  currentView = view;
  document.body.dataset.view = view;
  document.body.classList.toggle('detail-open', detail);
  for (const key of Object.keys(VIEWS)) document.getElementById('view-' + key).hidden = key !== view;
  document.getElementById('pageTitle').textContent = VIEWS[view][0];
  document.querySelectorAll('[data-nav]').forEach((el) => {
    if (el.dataset.nav === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  if (push && changed) history.pushState(null, '', hash);
  if (changed) window.scrollTo(0, 0);
}

// Adresteki sayfayı açar; hayvan bulunamazsa listeye döner
async function applyRoute() {
  const animal = location.hash.match(/^#hayvan-(\d+)$/);
  if (!animal) return showView(location.hash === VIEWS.animals[1] ? 'animals' : 'home', { push: false });
  const id = Number(animal[1]);
  if (!ANIMALS.some((a) => a.id === id)) return showView('animals');
  return selectCow(id, { push: false });
}
window.addEventListener('popstate', applyRoute);

// ---- Hayvan sayfasındaki sekmeler ----
let activeTab = 'ozet'; // başka hayvana geçince aynı sekme açık kalır

/** tabs: [anahtar, başlık, içerik, yalnızca sürüdekiler mi] */
function tabsHtml(tabs) {
  if (!tabs.some(([key]) => key === activeTab)) activeTab = tabs[0][0];
  const edit = (onlyHerd) => (onlyHerd ? 'data-edit' : '');
  return `
    <div class="tabs" role="tablist" aria-label="Hayvan bilgileri" onkeydown="moveTab(event)">
      ${tabs.map(([key, label, , onlyHerd]) => `
        <button role="tab" id="tab-${key}" data-tab="${key}" ${edit(onlyHerd)} aria-controls="panel-${key}" onclick="showTab('${key}')">${label}</button>`).join('')}
    </div>
    ${tabs.map(([key, , body, onlyHerd]) => `
      <div role="tabpanel" id="panel-${key}" data-panel="${key}" ${edit(onlyHerd)} aria-labelledby="tab-${key}" class="stack">${body}</div>`).join('')}`;
}

function showTab(key) {
  activeTab = key;
  document.querySelectorAll('[data-tab]').forEach((el) => {
    const selected = el.dataset.tab === key;
    el.setAttribute('aria-selected', selected);
    el.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll('[data-panel]').forEach((el) => { el.hidden = el.dataset.panel !== key; });
}

// Sağ/sol ok tuşlarıyla sekme değiştirme
function moveTab(event) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const tabs = [...event.currentTarget.children].filter((el) => el.offsetParent);
  const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  showTab(next.dataset.tab);
  next.focus();
}

// ---- Kısa mesaj ----
let toastTimer = null;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2500);
}
