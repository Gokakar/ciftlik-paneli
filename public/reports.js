// Raporlar ve Bildirim Merkezi (ana sayfa): günlük / aylık / yıllık raporlar, "Şimdi Rapor Üret",
// önceki döneme göre trend okları, yapay zeka yönetici özeti, CSV indirme ve yazdırma (PDF).
// Yardımcılar (api, esc, trDate, toast, safeMarkdown, selectCow) diğer dosyalarda tanımlıdır.

const REPORT_TABS = [['daily', 'Günlük'], ['monthly', 'Aylık'], ['annual', 'Yıllık']];
const REPORT_NAMES = { daily: 'Günlük Rapor', monthly: 'Aylık Rapor', annual: 'Yıllık Rapor' };
const REPORTS = { type: 'daily', list: [], current: null, pollTimer: null };

const trNum = (v, digits = 1) => (v == null ? '—' : Number(v).toLocaleString('tr-TR', { maximumFractionDigits: digits }));
const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
function periodText(type, period) {
  if (type === 'daily') return trDate(period);
  if (type === 'monthly') return `${MONTHS_TR[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;
  return period;
}

// Önceki döneme göre değişim: ▲ yeşil artış, ▼ kırmızı azalış. Ok ve işaret rengi tek başına bırakmaz.
function trendBadge(percent, text = 'önceki döneme göre') {
  if (percent == null) return '<span class="trend trend-none" title="Önceki dönemde kayıt yok">Kıyas yok</span>';
  const label = `${percent > 0 ? '+' : percent < 0 ? '−' : ''}%${trNum(Math.abs(percent))}`;
  if (percent > 0) return `<span class="trend trend-up" title="${text}">▲ ${label}</span>`;
  if (percent < 0) return `<span class="trend trend-down" title="${text}">▼ ${label}</span>`;
  return `<span class="trend trend-none" title="${text}">= %0</span>`;
}

// Önceki dönemin değeri (kayıt yoksa yazılmaz; "Kıyas yok" etiketi yeterli)
const previousText = (v, prefix = '', digits = 1) => (v == null ? '' : ` <span>${prefix}${trNum(v, digits)} L</span>`);

const statTile = (label, value, note = '') => `
  <div class="fact report-stat"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;

const cowLink = (c) => `<button onclick="selectCow(${c.cow_id})" class="link-btn text-left">${esc(c.tag_number)}${c.name ? ' · ' + esc(c.name) : ''}</button>`;

function reportList(title, items, row, emptyText) {
  return `
    <div class="report-section">
      <h4>${title} <span class="text-slate-500 font-normal">(${items.length})</span></h4>
      ${items.length ? `<ul class="report-list">${items.map((x) => `<li>${row(x)}</li>`).join('')}</ul>` : `<p class="empty">${emptyText}</p>`}
    </div>`;
}

// ---- Yükleme ----
async function loadReports(selectId = null) {
  const body = document.getElementById('reportBody');
  if (!body) return;
  renderReportTabs();
  try {
    REPORTS.list = await api.get('/api/reports?type=' + REPORTS.type);
  } catch (e) {
    body.innerHTML = `<p class="text-red-600 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
    return;
  }
  const keep = REPORTS.current && REPORTS.list.some((r) => r.id === REPORTS.current.id) ? REPORTS.current.id : null;
  const id = selectId || keep || (REPORTS.list[0] && REPORTS.list[0].id);
  renderReportPicker(id);
  if (!id) {
    REPORTS.current = null;
    body.innerHTML = `<p class="empty">Henüz ${REPORT_NAMES[REPORTS.type].toLocaleLowerCase('tr')} yok. "Şimdi Rapor Üret" ile güncel raporu oluşturabilirsiniz.
      ${REPORTS.type === 'daily' ? 'Günlük rapor her akşam 20:00\'de kendiliğinden üretilir.' : 'Bu rapor dönem bitince kendiliğinden üretilir.'}</p>`;
    return;
  }
  await showReport(id);
}

function renderReportTabs() {
  document.getElementById('reportTabs').innerHTML = REPORT_TABS.map(([type, label]) =>
    `<button onclick="setReportType('${type}')" aria-pressed="${REPORTS.type === type}">${label}</button>`).join('');
}

function setReportType(type) {
  if (REPORTS.type === type) return;
  REPORTS.type = type;
  REPORTS.current = null;
  loadReports();
}

function renderReportPicker(selectedId) {
  const box = document.getElementById('reportPicker');
  if (!REPORTS.list.length) { box.innerHTML = ''; return; }
  const option = (r) => `<option value="${r.id}" ${r.id === selectedId ? 'selected' : ''}>${periodText(r.report_type, r.period_label)}${r.partial ? ' (devam ediyor)' : ''}</option>`;
  box.innerHTML = `
    <label class="report-picker"><span class="text-sm text-slate-600">Dönem</span>
      <select class="input" onchange="showReport(Number(this.value))" aria-label="Rapor dönemi">${REPORTS.list.map(option).join('')}</select>
    </label>
    <div class="report-actions">
      <a id="reportCsv" class="btn" href="#" download>${icon('list')}CSV İndir</a>
      <button onclick="printReport()" class="btn">${icon('chart')}PDF / Yazdır</button>
    </div>`;
}

async function showReport(id) {
  clearTimeout(REPORTS.pollTimer);
  const body = document.getElementById('reportBody');
  let report;
  try {
    report = await api.get('/api/reports/' + id);
  } catch (e) {
    body.innerHTML = `<p class="text-red-600 text-sm">Yüklenemedi: ${esc(e.message)}</p>`;
    return;
  }
  if (report.report_type !== REPORTS.type) return; // bu arada sekme değişti
  REPORTS.current = report;
  const csv = document.getElementById('reportCsv');
  if (csv) csv.href = `/api/reports/${id}/export?format=csv`;
  body.innerHTML = periodReportHtml(report);
  // Yönetici özeti hazırlanıyorsa birkaç saniyede bir yenilenir
  if (report.ai_status === 'bekliyor') REPORTS.pollTimer = setTimeout(() => { if (REPORTS.current && REPORTS.current.id === id) showReport(id); }, 5000);
}

async function generateReport() {
  const button = document.getElementById('generateReport');
  button.disabled = true;
  button.textContent = 'Üretiliyor…';
  try {
    const report = await api.send('POST', '/api/reports/generate', { type: REPORTS.type });
    toast(`${REPORT_NAMES[report.report_type]} üretildi`);
    await loadReports(report.id);
  } catch (e) {
    toast('Rapor üretilemedi: ' + e.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Şimdi Rapor Üret';
  }
}

async function retrySummary(id) {
  try {
    await api.send('POST', `/api/reports/${id}/summary`, {});
    await showReport(id);
  } catch (e) { toast(e.message); }
}

// Yalnızca rapor yazdırılır (tarayıcının "PDF olarak kaydet" seçeneğiyle PDF alınır)
function printReport() {
  const r = REPORTS.current;
  if (!r) return;
  const area = document.getElementById('printArea');
  area.innerHTML = `
    <h1>Büyükbaş Çiftlik Paneli · ${REPORT_NAMES[r.report_type]}</h1>
    <p class="print-meta">Dönem: ${periodText(r.report_type, r.period_label)} · ${trDate(r.payload.start)} – ${trDate(r.payload.end)}${r.payload.partial ? ' (dönem devam ediyor)' : ''} · Üretildi: ${trText(r.payload.generated_at)}</p>
    ${document.getElementById('reportBody').innerHTML}`;
  window.print();
}

// ---- Görünüm ----
function periodReportHtml(r) {
  const p = r.payload;
  const meta = `<p class="report-meta">${trDate(p.start)}${p.start !== p.end ? ' – ' + trDate(p.end) : ''}${p.partial ? ' · <b>Dönem devam ediyor</b>, önceki dönemin aynı günleriyle kıyaslanır' : ''} · Üretildi: ${trText(p.generated_at)}</p>`;
  const body = { daily: dailyReportHtml, monthly: monthlyReportHtml, annual: annualReportHtml }[r.report_type](p);
  return meta + (r.report_type === 'daily' ? '' : summaryBox(r)) + body;
}

function summaryBox(r) {
  let content;
  if (r.ai_status === 'hazir' && r.ai_summary) content = `<div class="prose prose-sm max-w-none">${safeMarkdown(r.ai_summary)}</div>`;
  else if (r.ai_status === 'bekliyor') content = '<p class="empty">Yönetici özeti hazırlanıyor…</p>';
  else if (r.ai_status === 'hata') content = `<p class="text-sm text-red-700">Yönetici özeti hazırlanamadı.</p><button onclick="retrySummary(${r.id})" class="link-btn no-print">↻ Yeniden dene</button>`;
  else content = `<p class="empty">Yapay zeka kapalı olduğu için özet eklenmedi (.env dosyasında ANTHROPIC_API_KEY yok). Rapor özetsiz kaydedildi.</p>
    ${CONFIG.aiEnabled ? `<button onclick="retrySummary(${r.id})" class="link-btn no-print">Özeti şimdi hazırla</button>` : ''}`;
  return `<div class="ai-summary"><h4>${icon('chart')}Yapay Zeka Yönetici Özeti</h4>${content}</div>`;
}

const ALERT_TONE = (a) => (a.herd_wide ? ['tag-blue', 'Sürü geneli'] : a.priority === 'high' ? ['tag-red', 'Önemli'] : ['tag-amber', 'Takip']);

function dailyReportHtml(p) {
  const m = p.milk;
  const tiles = [
    statTile('Toplam süt', `${trNum(m.total_liters)} L`, `${trendBadge(m.change_percent, 'Bir önceki güne göre')}${previousText(m.previous.total_liters, 'dün ')}`),
    statTile('Sağılan inek', trNum(m.milked_cows, 0), m.missing.length ? `<span class="text-amber-800">${m.missing.length} sağmalın kaydı yok</span>` : ''),
    statTile('Aktif uyarı', trNum(p.alerts.total, 0), `${p.alerts.important} önemli`),
    statTile('Tanka aktarılmayacak süt', trNum(p.withdrawals.length, 0), 'inek'),
  ];
  const missing = m.missing.length
    ? `<p class="report-note">Süt kaydı girilmemiş sağmal inekler: ${m.missing.map(cowLink).join(', ')}. Toplam süt bu yüzden düşük görünebilir.</p>`
    : '';
  return `
    <div class="report-stats">${tiles.join('')}</div>
    ${missing}
    ${reportList('🚫 Sütü Tanka Aktarmayın', p.withdrawals, (w) =>
      `${cowLink(w)} <span class="tag ${w.reason === 'antibiyotik' ? 'tag-red' : 'tag-amber'}">${w.reason === 'antibiyotik' ? 'Antibiyotik' : 'Ağız sütü'}</span>
       <span class="text-sm text-slate-600">${trDate(w.until)} dahil${w.detail ? ' · ' + esc(trText(w.detail)) : ''}</span>`,
      'Arınma süresinde veya ağız sütü döneminde inek yok.')}
    ${reportList('⚠️ Aktif Uyarılar', p.alerts.items, (a) => {
      const [cls, text] = ALERT_TONE(a);
      return `${cowLink(a)} <span class="tag ${cls}">${text}</span> <b class="text-sm">${esc(a.type_label)}</b>
        <span class="block text-sm text-slate-600">${trDate(a.record_date)} · ${esc(a.summary)}</span>`;
    }, 'Okunmamış uyarı yok.')}
    ${reportList('📅 Yaklaşan Görevler', p.tasks, (t) =>
      `<b class="text-sm">${esc(t.title)}</b> · ${cowLink(t)}
       <span class="block text-sm text-slate-600">${trDate(t.due_date)} · ${t.days_left < 0 ? `${-t.days_left} gün gecikti` : t.days_left === 0 ? 'bugün' : `${t.days_left} gün kaldı`} · ${esc(t.message)}</span>`,
      'Yaklaşan görev yok.')}`;
}

function rankingHtml(ranking) {
  const row = (c) => `${cowLink(c)} <b>${trNum(c.avg_liters)} L/gün</b> <span class="text-sm text-slate-600">(${c.days} gün)</span>`;
  const note = `<p class="text-xs text-slate-500">Dönemin en az ${ranking.min_days} gününde süt kaydı olan inekler sıralanır.</p>`;
  return `
    <div class="report-two">
      ${reportList('🏆 En Yüksek Verimli', ranking.top, row, 'Yeterli kayıt yok.')}
      ${reportList('🔻 En Düşük Verimli', ranking.bottom, row, 'Sıralama için en az 4 inek gerekir.')}
    </div>${note}`;
}

function monthlyReportHtml(p) {
  const m = p.milk;
  const f = p.feed;
  const r = p.reproduction;
  const h = p.health;
  const prev = `önceki: ${trDate(m.previous.start)} – ${trDate(m.previous.end)}`;
  const feedValue = f.no_ration ? 'Rasyon yok' : `${trNum(f.fresh_kg, 0)} kg`;
  const tiles = [
    statTile('Toplam süt', `${trNum(m.total_liters)} L`, `${trendBadge(m.change_percent, prev)}${previousText(m.previous.total_liters)}`),
    statTile('İnek başı günlük ortalama', `${trNum(m.avg_per_cow_day)} L`, `${trendBadge(m.avg_change_percent, prev)}${previousText(m.previous.avg_per_cow_day)}`),
    statTile('Tahmini yem (yaş)', feedValue, f.kg_per_liter != null ? `litre süt başına ${trNum(f.kg_per_liter, 2)} kg` : ''),
    statTile('Gebelik oranı', r.pregnancy_rate == null ? '—' : `%${trNum(r.pregnancy_rate)}`, `${r.inseminations} tohumlama, ${r.pending} sonuç bekleniyor`),
    statTile('Tedavi sıklığı', trNum(h.treatments, 0), `${h.antibiotic} antibiyotik · 100 hayvanda ${trNum(h.per_100_animals)}`),
  ];
  return `
    <div class="report-stats">${tiles.join('')}</div>
    <p class="report-note">Yem, tartılmış miktar değil; ${esc(f.basis.charAt(0).toLocaleLowerCase('tr') + f.basis.slice(1))}.${f.cow_days_without_weight ? ` Kilosu bilinmeyen ${f.cow_days_without_weight} inek-gün hesaba girmedi.` : ''}</p>
    ${rankingHtml(p.ranking)}
    ${barsHtml('Günlük Toplam Süt', m.daily.map((d) => [trDate(d.date).slice(0, 5), d.total_liters, `${d.cows} inek`]))}`;
}

// Tek seri, yatay çubuklar: değer her satırda yazılıdır
function barsHtml(title, rows) {
  const max = Math.max(...rows.map(([, v]) => v || 0), 0);
  if (!max) return '';
  return `
    <div class="report-section">
      <h4>${title}</h4>
      <div class="report-bars">${rows.map(([label, v, note]) => `
        <div class="bar-row" title="${note || ''}">
          <span>${label}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${((v || 0) / max) * 100}%"></span></span>
          <b>${v == null ? '—' : trNum(v, 0)}</b>
        </div>`).join('')}</div>
    </div>`;
}

function tableHtml(title, header, rows) {
  return `
    <div class="report-section">
      <h4>${title}</h4>
      ${rows.length ? `<div class="overflow-x-auto"><table class="report-table">
        <thead><tr>${header.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>` : '<p class="empty">Kayıt yok.</p>'}
    </div>`;
}

function annualReportHtml(p) {
  const m = p.milk;
  const g = p.herd;
  const prev = `önceki: ${trDate(m.previous.start)} – ${trDate(m.previous.end)}`;
  const tiles = [
    statTile('Toplam süt', `${trNum(m.total_liters, 0)} L`, `${trendBadge(m.change_percent, prev)}${previousText(m.previous.total_liters, '', 0)}`),
    statTile('İnek başı günlük ortalama', `${trNum(m.avg_per_cow_day)} L`, trendBadge(m.avg_change_percent, prev)),
    statTile('Doğum', trNum(g.calvings, 0), `${g.births.total} buzağı (${g.births.female} dişi, ${g.births.male} erkek)`),
    statTile('Sürü', `${g.start_count} → ${g.end_count}`, `${g.change >= 0 ? '+' : ''}${g.change} hayvan · ${g.exits.total} ayrıldı`),
  ];
  const lac = (list) => list.map((x) => [esc(x.label), trNum(x.total_liters, 0), x.cows, x.cow_days, trNum(x.avg_per_cow_day)]);
  const lacHeader = ['Grup', 'Toplam süt (L)', 'İnek', 'İnek-gün', 'İnek başı (L/gün)'];
  return `
    <div class="report-stats">${tiles.join('')}</div>
    ${barsHtml('Aylık Toplam Süt (L)', m.months.map((x) => [MONTHS_TR[Number(x.month.slice(5, 7)) - 1].slice(0, 3), x.total_liters, `inek başı ${trNum(x.avg_per_cow_day)} L/gün`]))}
    ${tableHtml('Sürü Büyümesi', ['Doğum', 'Doğan buzağı', 'Satılan', 'Ölen', 'Kesilen'], [[g.calvings, `${g.births.total} (${g.births.female} D / ${g.births.male} E)`, g.exits.sold, g.exits.dead, g.exits.slaughtered]])}
    ${tableHtml('Erkek Besi Grubu', ['Besideki erkek', 'Ortalama kilo', 'Erkek buzağı', 'Satılan', 'Kesilen'], [[g.fattening.count, g.fattening.avg_weight_kg == null ? '—' : `${g.fattening.avg_weight_kg} kg`, g.fattening.male_calves, g.fattening.sold, g.fattening.slaughtered]])}
    ${tableHtml('Laktasyon Sırasına Göre Yıllık Verim', lacHeader, lac(p.lactation.by_parity))}
    ${tableHtml('Laktasyon Evresine Göre Yıllık Verim', lacHeader, lac(p.lactation.by_phase))}`;
}
