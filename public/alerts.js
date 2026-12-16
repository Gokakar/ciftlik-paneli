// Uyarılar: her hayvan için kapalı bir kutu. Kutuya basınca içeriği sunucudan alınıp gösterilir.
// Aynı kutu hem üstteki Uyarılar bölümünde hem hayvanın sayfasında kullanılır.
// Yardımcılar (api, esc, cowLabel vb.) app.js ve herd.js'te tanımlıdır.

const openBoxes = new Set(); // açık kutular; bölüm yenilenince açık kalsın

// Üstteki Uyarılar bölümünün açık/kapalı tercihi bu tarayıcıda hatırlanır
const PANEL_KEY = 'uyarilar';
const PANEL_CLOSED_KEY = 'uyariBolumuKapali';
try {
  if (localStorage.getItem(PANEL_CLOSED_KEY) !== '1') openBoxes.add(PANEL_KEY);
} catch { openBoxes.add(PANEL_KEY); /* depolama kapalı olabilir */ }

function savePanelState(isOpen) {
  try { localStorage.setItem(PANEL_CLOSED_KEY, isOpen ? '0' : '1'); } catch { /* depolama kapalı olabilir */ }
}
const boxCache = new Map(); // açık kutunun son içeriği; yenilenirken "Yükleniyor" yanıp sönmesin
const METRIC_LABELS = { lying_hours: 'Yatma süresi', feeding_hours: 'Yemlikte geçen süre' };
const HERD_TITLES = { activity: 'davranış değişikliği', milk_drop: 'ani süt düşüşü', drinking: 'su başında geçen sürede değişiklik' };

const countBadge = (n, cls, label) =>
  (n ? `<span class="text-xs px-2 py-0.5 rounded-full font-semibold whitespace-nowrap ${cls}">${label} ${n}</span>` : '');

// Kapalı başlayan kutu. load: açılınca içeriği dolduran fonksiyonun çağrısı (isteğe bağlı)
// large: Aç/Kapat yazısı ve altta kapatma düğmesi olan ana kutu (metin verilirse düğmede o yazar)
function collapsible(key, summary, { body = '', load = '', cls = '', large = false } = {}) {
  if (load && openBoxes.has(key)) body = boxCache.get(key) || '';
  return `
    <details data-key="${key}" ${openBoxes.has(key) ? 'open' : ''} ontoggle="onBoxToggle(this)" data-load="${load}" class="alert-box border ${cls}">
      <summary class="cursor-pointer px-3 text-sm ${large ? 'alert-main py-3' : 'py-2'}">${summary}</summary>
      <div class="alert-body px-3 pb-3">${body}</div>
      ${large ? `<button onclick="closeBox(this)" class="block w-full border-t border-slate-200 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">▲ ${large === true ? 'Uyarıları kapat' : large}</button>` : ''}
    </details>`;
}

// Uzun listenin sonundan kapatınca kutunun başlığı görünür kalır
function closeBox(button) {
  const box = button.closest('details');
  openBoxes.delete(box.dataset.key); // olay gelmeden sayfa yenilenirse kutu yeniden açılmasın
  box.open = false;
  const summary = box.querySelector('summary');
  summary.focus({ preventScroll: true });
  summary.scrollIntoView({ block: 'nearest' });
}

function onBoxToggle(box) {
  const { key, load } = box.dataset;
  if (!box.isConnected && box.open) return; // bu arada yenilenen eski kutu
  if (key === PANEL_KEY) savePanelState(box.open);
  if (!box.open) {
    boxCache.delete(key);
    return openBoxes.delete(key);
  }
  openBoxes.add(key);
  if (load) loadAnimalAlerts(box, Number(load));
}

// ---- Uyarılar bölümü (bütün sürü) ----
async function loadAlertPanel() {
  const panel = document.getElementById('alertPanel');
  try {
    const { herd, animals } = await api.get('/api/daily/alerts/open');
    const important = animals.filter((a) => a.important);
    const watchOnly = animals.filter((a) => !a.important);
    panel.hidden = !herd.length && !animals.length;
    HOME.important = important.length;
    renderHome();
    const grid = (boxes) => `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 items-start">${boxes.join('')}</div>`;
    const title = `<b class="text-base">⚠️ Uyarılar</b>
      ${countBadge(important.length, 'bg-red-100 text-red-700', 'Önemli uyarısı olan')}
      ${countBadge(watchOnly.length, 'bg-slate-200 text-slate-700', 'Yalnızca takipte')}
      ${countBadge(herd.length, 'bg-amber-100 text-amber-900', 'Sürü geneli')}`;
    panel.innerHTML = collapsible(PANEL_KEY, title, { large: true, cls: 'bg-white border-slate-200', body: `
        <p class="text-xs text-slate-500 mb-3">Ayrıntıları görmek için hayvanın kutusuna basın.</p>
        <div class="max-h-[28rem] overflow-y-auto space-y-2">
          ${herd.length ? collapsible('herd', `<b>🌡️ Sürü geneli</b> ${countBadge(herd.length, 'bg-amber-100 text-amber-900', 'Olay')}`,
            { body: herd.map(herdEventBox).join(''), cls: 'bg-amber-50 border-amber-300' }) : ''}
          ${important.length ? grid(important.map(animalBox)) : '<p class="text-sm text-slate-500">Hayvana özel önemli uyarı yok.</p>'}
          ${watchOnly.length ? collapsible('watch', `<b>👀 Yalnızca takip uyarısı olanlar</b> ${countBadge(watchOnly.length, 'bg-slate-200 text-slate-700', 'Hayvan')}`,
            { body: grid(watchOnly.map(animalBox)), cls: 'bg-slate-50 border-slate-200' }) : ''}
        </div>` });
  } catch (e) {
    panel.hidden = false;
    panel.innerHTML = `<p class="card text-red-600 text-sm">Uyarılar yüklenemedi: ${esc(e.message)}</p>`;
  }
}

function animalBox(a) {
  return collapsible(`panel-${a.cow_id}`, `<b>${cowLabel(a)}</b>
    ${countBadge(a.important, 'bg-red-100 text-red-700', '⚠')} ${countBadge(a.watch, 'bg-slate-200 text-slate-700', '👀')}`,
  { load: a.cow_id, cls: a.important ? 'bg-white border-red-200' : 'bg-white border-slate-200' });
}

function herdEventBox(e) {
  const animals = e.animals.map((a) =>
    `<button onclick="selectCow(${a.cow_id})" class="border border-amber-300 bg-white rounded px-2 py-1 text-xs hover:bg-amber-100">${cowLabel(a)}</button>`);
  return collapsible(`herd-${e.alert_type}-${e.record_date}`,
    `<b>${trDate(e.record_date)}</b> · ölçülen ${e.measured} hayvanın <b>${e.affected}</b> tanesinde ${HERD_TITLES[e.alert_type]}`,
    {
      cls: 'bg-white border-amber-200 mt-2',
      body: `
        <p class="text-sm text-slate-700 mb-2">Ortak bir neden olabilir: hava, yem, su veya ölçüm hatası. Önce bunları kontrol edin. Aralarında hasta hayvan da olabilir; belirti gösterenleri ayrıca muayene ettirin.</p>
        <div class="flex flex-wrap gap-2 mb-3">${animals.join('')}</div>
        ${readButton(e.ids, `Bu olaydaki ${e.ids.length} uyarıyı okundu yap`)}`,
    });
}

// ---- Bir hayvanın uyarıları ----
// Her hayvanın sayfasında bulunan tek kutu; uyarı olmasa da görünür
function alertsSection(cow) {
  if (cow.exit_type) return '';
  const open = cow.alerts.filter((a) => !a.is_read);
  const count = (p) => open.filter((a) => !a.herd_wide && a.priority === p).length;
  return collapsible(`cow-${cow.id}`, `<b class="text-base">⚠️ Uyarılar</b>
    ${countBadge(count('high'), 'bg-red-100 text-red-700', 'Önemli')}
    ${countBadge(count('watch'), 'bg-slate-200 text-slate-700', 'Takip')}
    ${countBadge(open.filter((a) => a.herd_wide).length, 'bg-amber-100 text-amber-900', 'Sürü geneli')}
    ${open.length ? '' : '<span class="text-xs px-2 py-0.5 rounded-full font-semibold bg-emerald-100 text-emerald-800">Uyarı yok</span>'}`,
  { large: true, load: cow.id, cls: `bg-white ${count('high') ? 'border-red-300' : 'border-slate-200'}` });
}

async function loadAnimalAlerts(box, cowId) {
  const body = box.querySelector('.alert-body');
  if (!body.innerHTML.trim()) body.innerHTML = '<p class="empty">Yükleniyor…</p>';
  try {
    const alerts = await api.get('/api/daily/alerts/open/' + cowId);
    body.innerHTML = animalAlertsHtml(cowId, alerts, box.dataset.key);
    boxCache.set(box.dataset.key, body.innerHTML);
    alerts.forEach((a) => { if (a.ai_status === 'bekliyor') pollReport(a.id); });
  } catch (e) {
    body.innerHTML = `<p class="text-red-600 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
  }
}

// boxKey: aynı uyarı iki yerde açılabildiği için iç kutuların anahtarı bulunduğu kutuya göre verilir
function animalAlertsHtml(cowId, alerts, boxKey) {
  if (!alerts.length) return '<p class="empty">Okunmamış uyarı yok.</p>';
  const rows = (list) => list.map((a) => alertRow(a, boxKey)).join('');
  const important = alerts.filter((a) => !a.herd_wide && a.priority === 'high');
  const watch = alerts.filter((a) => !a.herd_wide && a.priority === 'watch');
  const herd = alerts.filter((a) => a.herd_wide);
  const group = (key, title, text, list) => (list.length
    ? collapsible(`${boxKey}-${key}`, `<b>${title}</b> (${list.length})`, {
        cls: 'bg-slate-50 border-slate-200 mt-2',
        body: `<p class="text-xs text-slate-600 mb-2">${text}</p>${rows(list)}`,
      })
    : '');
  return `
    ${rows(important)}
    ${group('watch', '👀 Takip', 'Çoğunlukla günlük dalgalanma veya beklenen değişimdir. Sürerse ya da hayvanda başka belirti varsa kontrol edin.', watch)}
    ${group('herd', '🌡️ Sürü geneli', 'Aynı gün birçok hayvanda görüldü. Hava, yem, su veya ölçüm hatası gibi ortak bir neden olabilir.', herd)}
    <div class="flex flex-wrap gap-4 mt-3">
      ${readButton(alerts.map((a) => a.id), 'Tümünü okundu yap')}
      ${boxKey.startsWith('panel-') ? `<button onclick="selectCow(${cowId})" class="link-btn">Hayvanın sayfasını aç</button>` : ''}
    </div>`;
}

const readButton = (ids, label) =>
  `<button onclick="readAlerts([${ids}])" class="text-slate-700 text-sm font-semibold hover:underline">✓ ${label}</button>`;

// Uyarı türüne göre başlık ve açıklama
function alertSummary(a) {
  if (a.alert_type === 'milk_trend') {
    const note = {
      late_pregnancy: ' İnek ileri gebe: sütün bu dönemde azalması beklenir.',
      late_lactation: ' İnek geç laktasyonda (201. günden sonra): sütün kademeli azalması beklenir.',
    }[a.cause] || '';
    return [`📉 30 günlük süt düşüşü — %${a.drop_percent}`,
      `İlk 10 gün ortalaması ${a.avg_previous} L, son 10 gün ortalaması ${a.current_milk} L.${note}`];
  }
  if (a.alert_type === 'drinking') {
    const d = JSON.parse(a.details);
    let text = `Su başında ${d.current} dk; kendi ortalaması ${d.average} dk (%${Math.abs(d.diff_percent)} ${d.diff_minutes > 0 ? 'fazla' : 'az'}).`;
    if (d.visits_current != null) text += ` Su başına ${d.visits_current} kez gitti${d.visits_average != null ? ` (ortalama ${d.visits_average})` : ''}.`;
    if (d.with_feeding) {
      text += d.diff_minutes < 0
        ? ' Yemlik süresiyle birlikte değişti, sensör açısı veya genel iştahsızlık kontrol edilmeli.'
        : ' Yemlik süresiyle birlikte değişti, sensör açısı kontrol edilmeli.';
    }
    return ['💧 Su İçme Süresinde Anormallik (Sensör Tahmini)', text + ' Bu bir litre ölçümü değildir; suluğu ve hayvanı kontrol edin.'];
  }
  if (a.alert_type === 'activity') {
    const parts = JSON.parse(a.details).map((d) => {
      const percent = d.diff_percent == null ? '' : `, %${Math.abs(d.diff_percent)}`;
      return `${METRIC_LABELS[d.metric]} ${d.current} saat; kendi ortalaması ${d.average} saat (${Math.abs(d.diff_hours)} saat${percent} ${d.diff_hours > 0 ? 'fazla' : 'az'}).`;
    });
    if (a.cause === 'heat') {
      return ['🔥 Olası kızgınlık', `${parts.join(' ')} Yemlik süresi de azaldı. Tohumlama zamanı için kızgınlık belirtilerine bakın. Belirti yoksa veya hayvan halsizse sağlığını kontrol edin.`];
    }
    const note = a.cause === 'heat_or_health' ? ' Az yatma kızgınlıktan da olabilir; sağlığıyla birlikte kızgınlık belirtilerine de bakın.' : '';
    return [a.priority === 'watch' ? '👀 Davranış değişikliği' : '🩺 Davranış değişikliği — sağlık kontrolü önerilir', parts.join(' ') + note];
  }
  return [`⚠ Ani süt düşüşü — %${a.drop_percent}`, `${a.current_milk} L (önceki ortalama ${a.avg_previous} L).`];
}

function alertRow(a, boxKey) {
  const [title, text] = alertSummary(a);
  const strong = a.priority === 'high' && !a.herd_wide ? 'text-red-800' : 'text-slate-800';
  return `
    <div class="border-t border-slate-200 py-2 text-sm">
      <div class="flex items-start justify-between gap-3">
        <span><b class="${strong}">${title}</b> <span class="text-slate-500 whitespace-nowrap">${trDate(a.record_date)}</span></span>
        <button onclick="readAlerts([${a.id}])" class="text-slate-700 hover:underline whitespace-nowrap">Okundu</button>
      </div>
      <p class="text-slate-700 mt-1">${text}</p>
      ${a.ai_status === 'yok' ? '' : collapsible(`${boxKey}-report-${a.id}`, '🧠 Yapay zeka raporu',
        { body: `<div data-report="${a.id}">${reportHtml(a)}</div>`, cls: 'bg-slate-50 border-slate-200 mt-2' })}
    </div>`;
}

function reportHtml(a) {
  if (a.ai_status === 'bekliyor') return '<p class="text-amber-800 text-sm animate-pulse">Rapor hazırlanıyor…</p>';
  if (a.ai_status === 'hata') {
    return `<p class="text-red-700 text-sm">${esc(a.ai_report || 'Rapor üretilemedi')}</p>
      <button onclick="retryReport(${a.id})" class="link-btn mt-1">↻ Yeniden dene</button>`;
  }
  return `<div class="prose prose-sm max-w-none">${safeMarkdown(a.ai_report || '')}</div>`;
}

// Rapor metni hayvan notları gibi kullanıcı girdilerini içerebilir: HTML'e çevirdikten sonra temizlenir.
// Temizleyici yüklenemezse rapor düz metin gösterilir.
function safeMarkdown(text) {
  if (typeof DOMPurify === 'undefined' || typeof marked === 'undefined') {
    return `<p style="white-space: pre-wrap">${esc(text)}</p>`;
  }
  return DOMPurify.sanitize(marked.parse(text));
}

async function retryReport(id) {
  try {
    const a = await api.send('POST', `/api/daily/alerts/${id}/retry`, {});
    document.querySelectorAll(`[data-report="${id}"]`).forEach((el) => { el.innerHTML = reportHtml(a); });
    pollReport(id);
  } catch (e) { toast(e.message); }
}

// Rapor hazır olana kadar yokla; aynı uyarı için tek yoklama yapılır
const polling = new Set();
async function pollReport(id) {
  if (polling.has(id)) return;
  polling.add(id);
  try {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const a = await api.get('/api/daily/alerts/' + id);
      if (a.ai_status === 'bekliyor') continue;
      document.querySelectorAll(`[data-report="${id}"]`).forEach((el) => { el.innerHTML = reportHtml(a); });
      return;
    }
  } catch (e) {
    console.error('Rapor alınamadı:', e); // kutu yeniden açılınca tekrar denenir
  } finally {
    polling.delete(id);
  }
}

async function readAlerts(ids) {
  try {
    await api.send('POST', '/api/daily/alerts/read', { ids });
    await Promise.all([loadAlertPanel(), selectedCowId ? loadCow(selectedCowId) : loadCows()]);
  } catch (e) { alert(e.message); }
}

// Listedeki uyarı rozeti: hayvanı seçer ve uyarı kutusunu açar
async function openAnimalAlerts(event, id) {
  event.stopPropagation();
  const loading = selectCow(id);
  openBoxes.add(`cow-${id}`);
  await loading;
  document.getElementById('alertsBox').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
