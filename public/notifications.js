// Kilo kontrolü ve doğum bildirimleri: panelin üstündeki kutu + tarayıcı (masaüstü) bildirimi.
// Tarayıcı bildirimi panel bir sekmede açıkken çalışır; kapalıyken kaçan bildirim,
// hâlâ geçerliyse panel açılınca gösterilir.

const NOTIFY_CHECK_MS = 5 * 60 * 1000;
const SHOWN_KEY = 'gosterilenBildirimler';
let shownKeys = loadShownKeys(); // masaüstünde gösterilenler (her aşama bu tarayıcıda bir kez)
let currentNotices = [];
let lastCheckedDay = null;

function loadShownKeys() {
  try { return new Set(JSON.parse(localStorage.getItem(SHOWN_KEY)) || []); } catch { return new Set(); }
}

function saveShownKeys() {
  try { localStorage.setItem(SHOWN_KEY, JSON.stringify([...shownKeys])); } catch { /* depolama kapalı olabilir */ }
}

function startNotifications() {
  lastCheckedDay = today();
  updateNotifyButton();
  setInterval(tick, NOTIFY_CHECK_MS);
  // Uykudan veya başka sekmeden dönünce beklemeden kontrol et
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

// Gün değiştiyse görev listesindeki kalan günler de yenilenir
function tick() {
  if (today() === lastCheckedDay) return checkNotifications();
  lastCheckedDay = today();
  return loadDashboard();
}

async function checkNotifications() {
  try {
    renderNotices(await api.get('/api/notifications'));
  } catch (e) {
    console.error('Bildirimler alınamadı:', e); // geçici olabilir, sonraki kontrolde yeniden denenir
  }
}

function renderNotices(list) {
  currentNotices = list;
  HOME.notices = list.length;
  renderHome();
  const box = document.getElementById('noticeBox');
  box.hidden = !list.length;
  // En yakın bildirim kutu kapalıyken de görünür
  const summary = list.length
    ? `<b class="text-base">🔔 Bildirimler</b> <span class="tag tag-amber">${list.length}</span>
       <span class="text-slate-700">${daysText(list[0])}: ${cowLabel(list[0])}</span>`
    : '';
  box.innerHTML = list.length ? collapsible('bildirimler', summary, {
    large: 'Bildirimleri kapat',
    cls: 'bg-amber-50 border-amber-300',
    body: `
      <div class="max-h-60 overflow-y-auto">${list.map(noticeRow).join('')}</div>
      ${list.length > 1 ? '<button onclick="readNotices()" class="link-btn mt-2">✓ Tümünü okundu yap</button>' : ''}`,
  }) : '';
  showDesktopNotifications(list);
}

function noticeRow(n, i) {
  return `
    <div class="border-t border-amber-200 py-2 text-sm flex items-center justify-between gap-3">
      <button onclick="selectCow(${n.cow_id})" class="text-left hover:underline">
        <b class="${n.stage === 0 ? 'text-red-700' : ''}">${daysText(n)}</b> — ${cowLabel(n)}
        <span class="text-slate-600">(${trDate(n.due_date)})</span>
      </button>
      <button onclick="readNotices(${i})" class="link-btn whitespace-nowrap">Okundu</button>
    </div>`;
}

// Sıra numarası verilmezse ekrandaki tümü okundu yapılır
async function readNotices(index) {
  const items = index === undefined ? currentNotices : [currentNotices[index]];
  try {
    renderNotices(await api.send('POST', '/api/notifications/read', { keys: items.map((n) => n.key) }));
  } catch (e) { alert(e.message); }
}

// ---- Tarayıcı bildirimi ----
const notifySupported = () => 'Notification' in window && window.isSecureContext;

function showDesktopNotifications(list) {
  if (!notifySupported() || Notification.permission !== 'granted') return;
  for (const n of list) {
    if (shownKeys.has(n.key)) continue;
    try {
      const note = new Notification(daysText(n), {
        body: `${n.tag_number}${n.name ? ' · ' + n.name : ''} — ${n.message} (${trDate(n.due_date)})`,
        tag: n.key, // panel iki sekmede açıksa aynı bildirim üst üste binmez
        requireInteraction: n.stage === 0, // o günkü bildirim, kapatılana kadar ekranda kalsın
      });
      note.onclick = () => { window.focus(); selectCow(n.cow_id); note.close(); };
      shownKeys.add(n.key);
    } catch (e) {
      console.error('Masaüstü bildirimi gösterilemedi:', e); // bazı mobil tarayıcılar desteklemez
      return;
    }
  }
  saveShownKeys();
}

function updateNotifyButton() {
  const on = notifySupported() && Notification.permission === 'granted';
  const button = document.getElementById('notifyBtn');
  button.classList.toggle('btn-on', on);
  button.title = on ? 'Masaüstü bildirimleri açık' : 'Masaüstü bildirimlerini aç';
  button.setAttribute('aria-label', button.title);
}

async function toggleNotifications() {
  if (!notifySupported()) {
    return notifyHelp('Bu tarayıcı veya adres masaüstü bildirimini desteklemiyor. Paneli bu bilgisayarda <b>http://localhost:3000</b> adresinden Chrome veya Edge ile açın. Bildirimler panelin üstünde yine görünür.');
  }
  if (Notification.permission === 'default') await Notification.requestPermission();
  updateNotifyButton();
  if (Notification.permission === 'granted') {
    showDesktopNotifications(currentNotices);
    return notifyHelp('Bildirimler açık. Kilo kontrolü ve doğum için <b>5 gün kala, 1 gün kala ve o gün</b> bildirim gelir. Bunun için sunucu çalışmalı ve panel bir sekmede açık kalmalı. Bildirim görünmezse Windows bildirim ayarlarını ve Rahatsız Etme modunu kontrol edin.');
  }
  notifyHelp('Bildirim izni verilmedi. Adres çubuğunun solundaki site ayarlarından <b>Bildirimler</b> için "İzin ver" seçip sayfayı yenileyin.');
}

function notifyHelp(html) {
  showModal('Bildirimler', `<p class="text-sm text-slate-700">${html}</p>`);
}
