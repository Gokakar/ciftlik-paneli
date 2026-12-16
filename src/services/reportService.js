// Günlük, aylık ve yıllık raporlar: hesaplama, saklama (reports_history), yapay zeka yönetici özeti,
// CSV dışa aktarma ve zamanlayıcı (node-cron).
// Raporlar kayıtlardan üretildiği an hesaplanır ve o hâliyle saklanır; aynı dönem yeniden üretilirse eskisinin yerine geçer.
const cron = require('node-cron');
const db = require('../db');
const { generateExecutiveSummary, hasKey: aiEnabled } = require('./aiReport');
const { listOpen } = require('./openAlerts');
const { getUpcomingTasks } = require('./upcomingTasks');
const { getMilkWithdrawal } = require('./milkWithdrawal');
const { getColostrum, SAME_CALVING_DAYS } = require('./calving');
const { currentStatus, isCalf } = require('./animalStatus');
const { phaseForDim, PHASES } = require('./lactation');
const { computePlan, getRation } = require('./feedCalc');
const { today, isValidDate, addDays, daysUntil } = require('../utils/dates');
const { fail } = require('../utils/http');

const TYPES = { daily: 'Günlük Rapor', monthly: 'Aylık Rapor', annual: 'Yıllık Rapor' };
const RANK_SIZE = 3; // en yüksek / en düşük verimli inek sayısı
const MIN_RANK_SHARE = 0.5; // sıralamaya girmek için dönemin en az yarısında süt kaydı

const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
const changePercent = (current, previous) =>
  current != null && previous != null && previous > 0 ? r1(((current - previous) / previous) * 100) : null;
const pad = (n) => String(n).padStart(2, '0');
const label = (c) => ({ cow_id: c.id ?? c.cow_id, tag_number: c.tag_number, name: c.name });

// ---- Dönemler ----
function lastDayOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}
const previousMonth = (ym) => addDays(`${ym}-01`, -1).slice(0, 7);

/** Dönem etiketinden tarih aralığı. Dönem bugünü kapsıyorsa bitiş bugündür ve rapor kısmidir (partial). */
function periodRange(type, period) {
  const now = today();
  let start;
  let end;
  if (type === 'daily') {
    if (!isValidDate(period)) fail(400, 'Günlük rapor tarihi geçersiz (YYYY-AA-GG)');
    start = end = period;
  } else if (type === 'monthly') {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail(400, 'Aylık rapor dönemi geçersiz (YYYY-AA)');
    start = `${period}-01`;
    end = lastDayOfMonth(period);
  } else {
    if (!/^\d{4}$/.test(period)) fail(400, 'Yıllık rapor dönemi geçersiz (YYYY)');
    start = `${period}-01-01`;
    end = `${period}-12-31`;
  }
  if (start > now) fail(400, 'Henüz başlamamış bir dönemin raporu üretilemez');
  const partial = type !== 'daily' && end >= now;
  return { start, end: partial ? now : end, partial };
}

function currentPeriod(type, on = today()) {
  return type === 'daily' ? on : type === 'monthly' ? on.slice(0, 7) : on.slice(0, 4);
}

/** Önceki dönem: bitmiş dönemde önceki dönemin tamamı; devam eden dönemde önceki dönemin aynı sayıda günü (ör. 1–15 Aralık ↔ 1–15 Kasım) */
function previousRange(type, range) {
  if (type === 'daily') {
    const d = addDays(range.start, -1);
    return { period: d, start: d, end: d };
  }
  const period = type === 'monthly' ? previousMonth(range.start.slice(0, 7)) : String(Number(range.start.slice(0, 4)) - 1);
  const full = periodRangeUnchecked(type, period);
  if (!range.partial) return { period, ...full };
  const days = daysUntil(range.end, range.start);
  const end = addDays(full.start, days);
  return { period, start: full.start, end: end < full.end ? end : full.end };
}
const periodRangeUnchecked = (type, period) =>
  type === 'monthly' ? { start: `${period}-01`, end: lastDayOfMonth(period) } : { start: `${period}-01-01`, end: `${period}-12-31` };

// ---- Ortak hesaplar ----
// Süt kayıtları yalnızca dişilerdedir (erkeğe süt girilemez)
function milkTotals(start, end) {
  const r = db
    .prepare(
      `SELECT SUM(milk_liters) AS total, COUNT(*) AS cow_days, COUNT(DISTINCT cow_id) AS cows
       FROM daily_records WHERE milk_liters IS NOT NULL AND record_date BETWEEN ? AND ?`
    )
    .get(start, end);
  return {
    total_liters: r.cow_days ? r1(r.total) : null,
    cow_days: r.cow_days,
    milked_cows: r.cows,
    avg_per_cow_day: r.cow_days ? r1(r.total / r.cow_days) : null,
  };
}

/** Verilen günde sürüde olan hayvanlar: o güne kadar ayrılmamış ve doğmuş (doğum tarihi bilinmeyen sayılır) */
function animalsOn(date) {
  return db
    .prepare('SELECT * FROM cows WHERE (exit_date IS NULL OR exit_date > ?) AND (birth_date IS NULL OR birth_date <= ?)')
    .all(date, date);
}

const exitedBetween = (start, end) =>
  db.prepare('SELECT * FROM cows WHERE exit_date BETWEEN ? AND ?').all(start, end);

// Doğumlar: doğum kayıtları, kayıtlı yavruların doğum tarihleri ve elle girilen son doğum tarihi.
// Aynı ineğin SAME_CALVING_DAYS günden yakın tarihleri tek doğumdur (ikizler, aynı doğumun iki kez girilmesi).
function calvingEvents() {
  const rows = db
    .prepare(
      `SELECT cow_id, date FROM (
         SELECT cow_id, actual_calving_date AS date FROM reproduction_records WHERE actual_calving_date IS NOT NULL
         UNION SELECT mother_id, birth_date FROM cows WHERE mother_id IS NOT NULL AND birth_date IS NOT NULL
         UNION SELECT id, last_calving_date FROM cows WHERE last_calving_date IS NOT NULL
       ) ORDER BY cow_id, date`
    )
    .all();
  const events = new Map();
  for (const { cow_id: id, date } of rows) {
    const list = events.get(id) || [];
    const last = list[list.length - 1];
    if (!last || daysUntil(date, last.last) >= SAME_CALVING_DAYS) list.push({ date, last: date });
    else last.last = date;
    events.set(id, list);
  }
  return new Map([...events].map(([id, list]) => [id, list.map((e) => e.date)]));
}

// ---- Günlük rapor ----
const ALERT_LABELS = {
  milk_drop: 'Ani süt düşüşü',
  milk_trend: '30 günlük süt düşüşü',
  activity: 'Yatma / yemlik süresi sapması',
  drinking: 'Su başında geçen süre sapması (sensör tahmini)',
};

function alertSummary(a) {
  if (a.alert_type === 'activity') return 'Yatma veya yemlik süresi kendi ortalamasından saptı';
  if (a.alert_type === 'drinking') {
    const d = JSON.parse(a.details);
    return `Su başında ${d.current} dk (ortalama ${d.average} dk, %${Math.abs(d.diff_percent)} ${d.diff_minutes > 0 ? 'artış' : 'azalış'})`;
  }
  return `${a.current_milk} L (önceki ortalama ${a.avg_previous} L, %${a.drop_percent} düşüş)`;
}

function buildDaily(range, prev) {
  const date = range.start;
  const milk = milkTotals(date, date);
  const previous = { ...prev, ...milkTotals(prev.start, prev.end) };
  const herd = animalsOn(date);
  const females = herd.filter((c) => c.gender !== 'male');
  const recorded = new Set(
    db.prepare('SELECT cow_id FROM daily_records WHERE record_date = ? AND milk_liters IS NOT NULL').all(date).map((r) => r.cow_id)
  );
  // Sağmal görünen ama o gün süt kaydı olmayan inekler: toplam süt düşük görünüyorsa önce buna bakılmalı
  const missing = date === today()
    ? females.filter((c) => !c.exit_type && currentStatus(c) === 'lactating' && !recorded.has(c.id)).map(label)
    : [];

  const alerts = listOpen()
    .filter((a) => a.record_date <= date)
    .map((a) => ({
      ...label(a),
      alert_type: a.alert_type,
      type_label: ALERT_LABELS[a.alert_type],
      record_date: a.record_date,
      priority: a.priority,
      herd_wide: a.herd_wide,
      summary: alertSummary(a),
    }));
  const byType = Object.fromEntries(Object.keys(ALERT_LABELS).map((t) => [t, alerts.filter((a) => a.alert_type === t).length]));

  // Sütü ortak tanka aktarılmaması gerekenler: antibiyotik arınması ve ağız sütü dönemi
  const withdrawals = [];
  for (const c of females) {
    const w = getMilkWithdrawal(c.id, date);
    if (w) withdrawals.push({ ...label(c), reason: 'antibiyotik', until: w.until, detail: [w.diagnosis, w.treatment].filter(Boolean).join(', ') });
    else {
      const col = getColostrum(c.id, date);
      if (col) withdrawals.push({ ...label(c), reason: 'ağız sütü', until: col.until, detail: `Doğum ${col.calving_date}` });
    }
  }

  return {
    milk: { ...milk, previous, change_percent: changePercent(milk.total_liters, previous.total_liters), missing },
    alerts: { total: alerts.length, important: alerts.filter((a) => a.priority === 'high' && !a.herd_wide).length, by_type: byType, items: alerts },
    withdrawals,
    tasks: getUpcomingTasks(date),
  };
}

// ---- Aylık rapor ----
function feedEstimate(start, end) {
  const ration = getRation('lactating');
  const rows = db
    .prepare(
      `SELECT d.cow_id, d.record_date, d.milk_liters, c.current_weight,
         (SELECT w.weight_kg FROM weight_records w WHERE w.cow_id = d.cow_id AND w.weighed_date <= d.record_date
          ORDER BY w.weighed_date DESC LIMIT 1) AS weight
       FROM daily_records d JOIN cows c ON c.id = d.cow_id
       WHERE d.milk_liters IS NOT NULL AND d.record_date BETWEEN ? AND ?`
    )
    .all(start, end);
  let fresh = 0;
  let dm = 0;
  let milk = 0;
  let withoutWeight = 0;
  for (const r of rows) {
    const weight = r.weight ?? r.current_weight;
    if (!(weight > 0)) { withoutWeight++; continue; }
    const plan = computePlan(weight, r.milk_liters, ration.ingredients);
    fresh += plan.total_fresh_kg;
    dm += plan.dm_target_kg;
    milk += r.milk_liters;
  }
  const counted = rows.length - withoutWeight;
  return {
    estimated: true,
    basis: 'Sağmal rasyonu, o günkü süt ve son tartıma göre hesaplanır; tartılmış yem değildir',
    fresh_kg: counted ? Math.round(fresh) : null,
    dry_matter_kg: counted ? Math.round(dm) : null,
    kg_per_liter: milk > 0 && ration.ingredients.length ? Math.round((fresh / milk) * 100) / 100 : null,
    cow_days: counted,
    cow_days_without_weight: withoutWeight,
    no_ration: !ration.ingredients.length,
  };
}

function reproductionIn(start, end) {
  const s = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(is_pregnant = 1), 0) AS pregnant,
              COALESCE(SUM(is_pregnant = 0), 0) AS not_pregnant, COALESCE(SUM(is_pregnant IS NULL), 0) AS pending
       FROM reproduction_records WHERE insemination_date BETWEEN ? AND ?`
    )
    .get(start, end);
  const known = s.pregnant + s.not_pregnant;
  return {
    inseminations: s.total,
    pregnant: s.pregnant,
    not_pregnant: s.not_pregnant,
    pending: s.pending,
    // Sonucu belli olan tohumlamalar arasında gebe kalanların oranı
    pregnancy_rate: known ? r1((s.pregnant / known) * 100) : null,
  };
}

function healthIn(start, end) {
  const s = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(is_antibiotic), 0) AS antibiotic, COUNT(DISTINCT cow_id) AS animals
       FROM health_events WHERE event_date BETWEEN ? AND ?`
    )
    .get(start, end);
  const herdSize = animalsOn(end).length;
  return {
    treatments: s.n,
    antibiotic: s.antibiotic,
    animals: s.animals,
    herd_size: herdSize,
    per_100_animals: herdSize ? r1((s.n / herdSize) * 100) : null,
  };
}

function rankCows(start, end) {
  const days = daysUntil(end, start) + 1;
  const minDays = Math.max(1, Math.ceil(days * MIN_RANK_SHARE));
  const rows = db
    .prepare(
      `SELECT c.id, c.tag_number, c.name, AVG(d.milk_liters) AS avg, COUNT(*) AS days
       FROM daily_records d JOIN cows c ON c.id = d.cow_id
       WHERE d.milk_liters IS NOT NULL AND d.record_date BETWEEN ? AND ?
       GROUP BY c.id HAVING COUNT(*) >= ? ORDER BY ROUND(AVG(d.milk_liters), 3) DESC, c.tag_number`
    )
    .all(start, end, minDays)
    .map((r) => ({ ...label(r), avg_liters: r1(r.avg), days: r.days }));
  const top = rows.slice(0, RANK_SIZE);
  const bottom = rows.slice(Math.max(RANK_SIZE, rows.length - RANK_SIZE)).reverse();
  return { min_days: minDays, top, bottom };
}

function dailySeries(start, end) {
  return db
    .prepare(
      `SELECT record_date AS date, SUM(milk_liters) AS total, COUNT(*) AS cows FROM daily_records
       WHERE milk_liters IS NOT NULL AND record_date BETWEEN ? AND ? GROUP BY record_date ORDER BY record_date`
    )
    .all(start, end)
    .map((r) => ({ date: r.date, total_liters: r1(r.total), cows: r.cows }));
}

function buildMonthly(range, prev) {
  const milk = milkTotals(range.start, range.end);
  const previous = { ...prev, ...milkTotals(prev.start, prev.end) };
  return {
    milk: {
      ...milk,
      previous,
      change_percent: changePercent(milk.total_liters, previous.total_liters),
      avg_change_percent: changePercent(milk.avg_per_cow_day, previous.avg_per_cow_day),
      daily: dailySeries(range.start, range.end),
    },
    feed: feedEstimate(range.start, range.end),
    reproduction: reproductionIn(range.start, range.end),
    health: healthIn(range.start, range.end),
    ranking: rankCows(range.start, range.end),
  };
}

// ---- Yıllık rapor ----
function monthsOf(range) {
  const months = [];
  for (let m = range.start.slice(0, 7); `${m}-01` <= range.end; m = addDays(lastDayOfMonth(m), 1).slice(0, 7)) {
    const end = lastDayOfMonth(m) < range.end ? lastDayOfMonth(m) : range.end;
    months.push({ month: m, ...milkTotals(`${m}-01`, end) });
  }
  return months;
}

function herdGrowth(range) {
  const born = db.prepare('SELECT * FROM cows WHERE birth_date BETWEEN ? AND ?').all(range.start, range.end);
  const exits = exitedBetween(range.start, range.end);
  const countExit = (list, type) => list.filter((c) => c.exit_type === type).length;
  const events = calvingEvents();
  let calvings = 0;
  for (const dates of events.values()) calvings += dates.filter((d) => d >= range.start && d <= range.end).length;

  const startCount = animalsOn(addDays(range.start, -1)).length;
  const endHerd = animalsOn(range.end);
  const males = endHerd.filter((c) => c.gender === 'male' && !isCalf(c, range.end));
  const weightOf = db.prepare(
    'SELECT weight_kg FROM weight_records WHERE cow_id = ? AND weighed_date <= ? ORDER BY weighed_date DESC LIMIT 1'
  );
  const weights = males.map((c) => (weightOf.get(c.id, range.end) || {}).weight_kg ?? c.current_weight).filter((w) => w > 0);
  const maleExits = exits.filter((c) => c.gender === 'male');
  return {
    start_count: startCount,
    end_count: endHerd.length,
    change: endHerd.length - startCount,
    calvings,
    births: {
      total: born.length,
      female: born.filter((c) => c.gender === 'female').length,
      male: born.filter((c) => c.gender === 'male').length,
      on_farm: born.filter((c) => c.mother_id).length,
    },
    exits: { total: exits.length, sold: countExit(exits, 'sold'), dead: countExit(exits, 'dead'), slaughtered: countExit(exits, 'slaughtered') },
    fattening: {
      count: males.length,
      male_calves: endHerd.filter((c) => c.gender === 'male' && isCalf(c, range.end)).length,
      avg_weight_kg: weights.length ? Math.round(weights.reduce((s, w) => s + w, 0) / weights.length) : null,
      sold: countExit(maleExits, 'sold'),
      slaughtered: countExit(maleExits, 'slaughtered'),
      dead: countExit(maleExits, 'dead'),
    },
  };
}

// Her süt kaydı, o gündeki laktasyon sırasına (1, 2, 3+) ve evresine (erken/orta/geç) göre gruplanır.
// O güne kadarki laktasyon = ineğin laktasyon sayısı − o günden sonraki bilinen doğumlar.
function lactationYield(range) {
  const events = calvingEvents();
  const totals = new Map(db.prepare('SELECT id, lactation_number FROM cows').all().map((c) => [c.id, c.lactation_number || 0]));
  const rows = db
    .prepare('SELECT cow_id, record_date, milk_liters FROM daily_records WHERE milk_liters IS NOT NULL AND record_date BETWEEN ? AND ?')
    .all(range.start, range.end);
  const parity = new Map();
  const phase = new Map();
  const add = (map, key, r) => {
    const g = map.get(key) || { total: 0, cow_days: 0, cows: new Set() };
    g.total += r.milk_liters;
    g.cow_days++;
    g.cows.add(r.cow_id);
    map.set(key, g);
  };
  for (const r of rows) {
    const dates = events.get(r.cow_id) || [];
    const total = Math.max(totals.get(r.cow_id) || 0, dates.length);
    const number = total - dates.filter((d) => d > r.record_date).length;
    add(parity, number < 1 ? 'unknown' : number >= 3 ? '3+' : String(number), r);
    const calving = dates.filter((d) => d <= r.record_date).pop();
    add(phase, (calving && phaseForDim(daysUntil(r.record_date, calving))) || 'unknown', r);
  }
  const list = (map, order, labels) =>
    order.filter((k) => map.has(k)).map((k) => {
      const g = map.get(k);
      return { group: k, label: labels[k], total_liters: r1(g.total), cow_days: g.cow_days, cows: g.cows.size, avg_per_cow_day: r1(g.total / g.cow_days) };
    });
  return {
    by_parity: list(parity, ['1', '2', '3+', 'unknown'], { 1: '1. laktasyon', 2: '2. laktasyon', '3+': '3. ve sonraki laktasyonlar', unknown: 'Bilinmiyor (doğum kaydı yok)' }),
    by_phase: list(phase, ['early', 'mid', 'late', 'unknown'], { ...PHASES, unknown: 'Bilinmiyor (doğum tarihi yok)' }),
  };
}

function buildAnnual(range, prev) {
  const milk = milkTotals(range.start, range.end);
  const previous = { ...prev, ...milkTotals(prev.start, prev.end) };
  return {
    milk: {
      ...milk,
      previous,
      change_percent: changePercent(milk.total_liters, previous.total_liters),
      avg_change_percent: changePercent(milk.avg_per_cow_day, previous.avg_per_cow_day),
      months: monthsOf(range),
    },
    herd: herdGrowth(range),
    lactation: lactationYield(range),
    reproduction: reproductionIn(range.start, range.end),
    health: healthIn(range.start, range.end),
  };
}

// ---- Üretme ve saklama ----
function nowLabel() {
  const d = new Date();
  return `${today()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Raporu hesaplar ve saklar. period verilmezse içinde bulunulan dönem. Yapay zeka özeti arka planda eklenir. */
function generate(type, period = null) {
  if (!Object.hasOwn(TYPES, type)) fail(400, "Rapor türü 'daily', 'monthly' veya 'annual' olmalı");
  const periodLabel = period == null ? currentPeriod(type) : String(period);
  const range = periodRange(type, periodLabel);
  const prev = previousRange(type, range);
  const build = { daily: buildDaily, monthly: buildMonthly, annual: buildAnnual }[type];
  const payload = { type, period: periodLabel, start: range.start, end: range.end, partial: range.partial, generated_at: nowLabel(), ...build(range, prev) };
  const wantsSummary = type !== 'daily';
  const status = wantsSummary && aiEnabled ? 'bekliyor' : 'yok';
  db.prepare(
    `INSERT INTO reports_history (report_type, period_label, payload_json, ai_summary, ai_status)
     VALUES (?, ?, ?, NULL, ?)
     ON CONFLICT (report_type, period_label) DO UPDATE SET
       payload_json = excluded.payload_json, ai_summary = NULL, ai_status = excluded.ai_status,
       version = version + 1, created_at = datetime('now')`
  ).run(type, periodLabel, JSON.stringify(payload), status);
  const row = db.prepare('SELECT * FROM reports_history WHERE report_type = ? AND period_label = ?').get(type, periodLabel);
  if (status === 'bekliyor') summarize(row.id);
  return present(row);
}

const present = (row) => ({ ...row, payload: JSON.parse(row.payload_json), payload_json: undefined });

function getReport(id) {
  const row = db.prepare('SELECT * FROM reports_history WHERE id = ?').get(id);
  if (!row) fail(404, 'Rapor bulunamadı');
  return present(row);
}

/** Rapor listesi (en yeni dönem önce); ayrıntı için getReport */
function listReports(type = null, limit = 60) {
  if (type && !Object.hasOwn(TYPES, type)) fail(400, 'Geçersiz rapor türü');
  return db
    .prepare(
      `SELECT id, report_type, period_label, ai_status, created_at,
              json_extract(payload_json, '$.partial') AS partial,
              json_extract(payload_json, '$.generated_at') AS generated_at,
              json_extract(payload_json, '$.milk.total_liters') AS total_liters,
              json_extract(payload_json, '$.milk.change_percent') AS change_percent
       FROM reports_history WHERE (@type IS NULL OR report_type = @type)
       ORDER BY period_label DESC, report_type LIMIT @limit`
    )
    .all({ type, limit: Math.min(Math.max(Number(limit) || 60, 1), 500) })
    .map((r) => ({ ...r, partial: !!r.partial }));
}

// ---- Yapay zeka yönetici özeti ----
const running = new Set();

async function summarize(id) {
  const row = db.prepare('SELECT * FROM reports_history WHERE id = ?').get(id);
  const key = `${id}:${row && row.version}`;
  if (!row || row.ai_status !== 'bekliyor' || running.has(key)) return;
  running.add(key);
  // Bu arada rapor yeniden üretildiyse (version değiştiyse) eski özet yazılmaz
  const save = (summary, status) =>
    db.prepare('UPDATE reports_history SET ai_summary = ?, ai_status = ? WHERE id = ? AND version = ?').run(summary, status, id, row.version);
  try {
    const payload = JSON.parse(row.payload_json);
    save(await generateExecutiveSummary(TYPES[row.report_type], summaryText(payload)), 'hazir');
  } catch (err) {
    console.error('Yönetici özeti üretilemedi:', err.message);
    save(null, 'hata');
  } finally {
    running.delete(key);
  }
}

/** Hata veren veya anahtar sonradan eklenen raporun özetini yeniden ister */
function retrySummary(id) {
  const row = getReport(id);
  if (row.report_type === 'daily') fail(400, 'Günlük raporda yönetici özeti yoktur');
  if (!aiEnabled) fail(409, 'Yapay zeka kapalı: .env dosyasına ANTHROPIC_API_KEY ekleyin');
  db.prepare("UPDATE reports_history SET ai_status = 'bekliyor', ai_summary = NULL WHERE id = ?").run(id);
  summarize(id);
  return getReport(id);
}

/** Kapanma sırasında yarım kalan özetler */
function resumePendingSummaries() {
  if (!aiEnabled) {
    db.prepare("UPDATE reports_history SET ai_status = 'yok' WHERE ai_status = 'bekliyor'").run();
    return;
  }
  for (const { id } of db.prepare("SELECT id FROM reports_history WHERE ai_status = 'bekliyor'").all()) summarize(id);
}

const fmtPct = (v) => (v == null ? 'kıyas yok' : `${v > 0 ? '+' : ''}${v}%`);
const fmtNum = (v, unit = '') => (v == null ? 'veri yok' : `${v}${unit}`);

/** Yapay zekaya gönderilen özet metrikler (ham kayıtlar değil) */
function summaryText(p) {
  const lines = [`DÖNEM: ${p.period} (${p.start} – ${p.end})${p.partial ? ' — dönem henüz bitmedi, kısmi veri' : ''}`];
  const m = p.milk;
  lines.push(`\nSÜT`);
  lines.push(`- Toplam: ${fmtNum(m.total_liters, ' L')} (önceki dönem ${m.previous.start} – ${m.previous.end}: ${fmtNum(m.previous.total_liters, ' L')}, değişim ${fmtPct(m.change_percent)})`);
  lines.push(`- İnek başı günlük ortalama: ${fmtNum(m.avg_per_cow_day, ' L')} (önceki: ${fmtNum(m.previous.avg_per_cow_day, ' L')}, değişim ${fmtPct(m.avg_change_percent)})`);
  lines.push(`- Sağılan inek: ${m.milked_cows}, süt kaydı (inek-gün): ${m.cow_days}`);
  if (m.months) for (const x of m.months) lines.push(`  - ${x.month}: ${fmtNum(x.total_liters, ' L')}, inek başı ${fmtNum(x.avg_per_cow_day, ' L/gün')}`);
  if (p.feed) {
    const f = p.feed;
    lines.push(`\nYEM (TAHMİN: ${f.basis})`);
    lines.push(f.no_ration ? '- Sağmal rasyonu girilmemiş' : `- Yaş yem: ${fmtNum(f.fresh_kg, ' kg')}, kuru madde: ${fmtNum(f.dry_matter_kg, ' kg')}, litre süt başına ${fmtNum(f.kg_per_liter, ' kg')} yaş yem`);
    if (f.cow_days_without_weight) lines.push(`- Kilosu bilinmediği için hesaba girmeyen inek-gün: ${f.cow_days_without_weight}`);
  }
  const r = p.reproduction;
  lines.push(`\nÜREME: ${r.inseminations} tohumlama, ${r.pregnant} gebe, ${r.not_pregnant} tutmadı, ${r.pending} sonuç bekleniyor; gebelik oranı (sonucu belli olanlarda) ${fmtNum(r.pregnancy_rate, '%')}`);
  const h = p.health;
  lines.push(`SAĞLIK: ${h.treatments} sağlık kaydı (${h.antibiotic} antibiyotik), ${h.animals} hayvan; sürü ${h.herd_size} hayvan, 100 hayvanda ${fmtNum(h.per_100_animals)} kayıt`);
  if (p.ranking) {
    const cow = (c) => `${c.tag_number}${c.name ? ' ' + c.name : ''} ${c.avg_liters} L/gün`;
    lines.push(`\nEN YÜKSEK VERİMLİ: ${p.ranking.top.map(cow).join('; ') || 'yeterli kayıt yok'}`);
    lines.push(`EN DÜŞÜK VERİMLİ: ${p.ranking.bottom.map(cow).join('; ') || 'yeterli kayıt yok'}`);
  }
  if (p.herd) {
    const g = p.herd;
    lines.push(`\nSÜRÜ: dönem başı ${g.start_count}, dönem sonu ${g.end_count} hayvan (${g.change >= 0 ? '+' : ''}${g.change})`);
    lines.push(`- Doğum: ${g.calvings}; doğan buzağı ${g.births.total} (${g.births.female} dişi, ${g.births.male} erkek)`);
    lines.push(`- Ayrılan: ${g.exits.total} (satış ${g.exits.sold}, ölüm ${g.exits.dead}, kesim ${g.exits.slaughtered})`);
    lines.push(`- Erkek besi grubu: ${g.fattening.count} hayvan, ortalama ${fmtNum(g.fattening.avg_weight_kg, ' kg')}; ${g.fattening.male_calves} erkek buzağı`);
  }
  if (p.lactation) {
    lines.push(`\nLAKTASYONA GÖRE VERİM`);
    for (const x of [...p.lactation.by_parity, ...p.lactation.by_phase]) {
      lines.push(`- ${x.label}: ${x.total_liters} L, ${x.cows} inek, inek başı ${x.avg_per_cow_day} L/gün`);
    }
  }
  return lines.join('\n');
}

// ---- CSV ----
// Türkçe Excel için: UTF-8 BOM, ';' ayırıcı ve ondalık virgül. Formül gibi başlayan metinler etkisizleştirilir.
function csvCell(v) {
  if (v == null) return '';
  if (typeof v === 'number') return String(v).replace('.', ',');
  if (typeof v === 'boolean') return v ? 'Evet' : 'Hayır';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const cowName = (c) => `${c.tag_number}${c.name ? ' (' + c.name + ')' : ''}`;

function csvSections(row) {
  const p = row.payload;
  const m = p.milk;
  const sections = [];
  const head = [
    ['Rapor', TYPES[row.report_type]],
    ['Dönem', p.period],
    ['Kapsanan tarihler', `${p.start} – ${p.end}${p.partial ? ' (dönem devam ediyor)' : ''}`],
    ['Üretildiği an', p.generated_at],
  ];
  sections.push({ rows: head });
  if (row.ai_summary) sections.push({ title: 'YAPAY ZEKA YÖNETİCİ ÖZETİ', rows: row.ai_summary.split('\n').filter((l) => l.trim()).map((l) => [l]) });

  const summary = [
    ['Toplam süt (L)', m.total_liters, m.previous.total_liters, m.change_percent],
    ['Süt kaydı (inek-gün)', m.cow_days, m.previous.cow_days, null],
  ];
  if (row.report_type !== 'daily') summary.push(['İnek başı günlük ortalama (L)', m.avg_per_cow_day, m.previous.avg_per_cow_day, m.avg_change_percent]);
  sections.push({ title: 'ÖZET', header: ['Alan', 'Bu dönem', `Önceki dönem (${m.previous.start} – ${m.previous.end})`, 'Değişim %'], rows: summary });

  if (row.report_type === 'daily') {
    if (m.missing.length) sections.push({ title: 'SÜT KAYDI GİRİLMEMİŞ SAĞMAL İNEKLER', header: ['Küpe', 'İsim'], rows: m.missing.map((c) => [c.tag_number, c.name]) });
    sections.push({
      title: 'AKTİF UYARILAR',
      header: ['Küpe', 'İsim', 'Uyarı', 'Tarih', 'Öncelik', 'Açıklama'],
      rows: p.alerts.items.map((a) => [a.tag_number, a.name, a.type_label, a.record_date, a.herd_wide ? 'Sürü geneli' : a.priority === 'high' ? 'Önemli' : 'Takip', a.summary]),
    });
    sections.push({
      title: 'SÜTÜ TANKA AKTARILMAMASI GEREKENLER',
      header: ['Küpe', 'İsim', 'Neden', 'Bitiş (dahil)', 'Ayrıntı'],
      rows: p.withdrawals.map((w) => [w.tag_number, w.name, w.reason, w.until, w.detail]),
    });
    sections.push({
      title: 'YAKLAŞAN GÖREVLER',
      header: ['Görev', 'Küpe', 'İsim', 'Tarih', 'Kalan gün', 'Not'],
      rows: p.tasks.map((t) => [t.title, t.tag_number, t.name, t.due_date, t.days_left, t.message]),
    });
    return sections;
  }

  if (p.feed) {
    sections.push({
      title: 'YEM (TAHMİNİ)',
      header: ['Alan', 'Değer'],
      rows: [
        ['Yaş yem (kg)', p.feed.fresh_kg],
        ['Kuru madde (kg)', p.feed.dry_matter_kg],
        ['Litre süt başına yaş yem (kg)', p.feed.kg_per_liter],
        ['Hesap', p.feed.basis],
      ],
    });
  }
  const r = p.reproduction;
  const h = p.health;
  sections.push({
    title: 'ÜREME VE SAĞLIK',
    header: ['Alan', 'Değer'],
    rows: [
      ['Tohumlama', r.inseminations], ['Gebe', r.pregnant], ['Tutmadı', r.not_pregnant], ['Sonuç bekleniyor', r.pending],
      ['Gebelik oranı % (sonucu belli olanlar)', r.pregnancy_rate],
      ['Sağlık kaydı', h.treatments], ['Antibiyotik', h.antibiotic], ['Tedavi gören hayvan', h.animals], ['100 hayvanda kayıt', h.per_100_animals],
    ],
  });
  if (p.ranking) {
    const rows = (list) => list.map((c) => [c.tag_number, c.name, c.avg_liters, c.days]);
    sections.push({ title: 'EN YÜKSEK VERİMLİ İNEKLER', header: ['Küpe', 'İsim', 'Ortalama süt (L/gün)', 'Kayıtlı gün'], rows: rows(p.ranking.top) });
    sections.push({ title: 'EN DÜŞÜK VERİMLİ İNEKLER', header: ['Küpe', 'İsim', 'Ortalama süt (L/gün)', 'Kayıtlı gün'], rows: rows(p.ranking.bottom) });
    sections.push({ title: 'GÜNLÜK SÜT', header: ['Tarih', 'Toplam süt (L)', 'Sağılan inek'], rows: m.daily.map((d) => [d.date, d.total_liters, d.cows]) });
  }
  if (p.herd) {
    const g = p.herd;
    sections.push({ title: 'AYLIK SÜT', header: ['Ay', 'Toplam süt (L)', 'İnek-gün', 'İnek başı (L/gün)'], rows: m.months.map((x) => [x.month, x.total_liters, x.cow_days, x.avg_per_cow_day]) });
    sections.push({
      title: 'SÜRÜ BÜYÜMESİ',
      header: ['Alan', 'Değer'],
      rows: [
        ['Dönem başı hayvan', g.start_count], ['Dönem sonu hayvan', g.end_count], ['Değişim', g.change], ['Doğum', g.calvings],
        ['Doğan buzağı', g.births.total], ['Dişi buzağı', g.births.female], ['Erkek buzağı', g.births.male],
        ['Satılan', g.exits.sold], ['Ölen', g.exits.dead], ['Kesilen', g.exits.slaughtered],
        ['Erkek besi grubu', g.fattening.count], ['Besi ortalama kilo (kg)', g.fattening.avg_weight_kg], ['Erkek buzağı (sürüde)', g.fattening.male_calves],
      ],
    });
    const lac = (list) => list.map((x) => [x.label, x.total_liters, x.cows, x.cow_days, x.avg_per_cow_day]);
    const header = ['Grup', 'Toplam süt (L)', 'İnek', 'İnek-gün', 'İnek başı (L/gün)'];
    sections.push({ title: 'LAKTASYON SIRASINA GÖRE VERİM', header, rows: lac(p.lactation.by_parity) });
    sections.push({ title: 'LAKTASYON EVRESİNE GÖRE VERİM', header, rows: lac(p.lactation.by_phase) });
  }
  return sections;
}

function toCsv(id) {
  const row = getReport(id);
  const lines = [];
  for (const s of csvSections(row)) {
    if (lines.length) lines.push('');
    if (s.title) lines.push(csvCell(s.title));
    if (s.header) lines.push(s.header.map(csvCell).join(';'));
    for (const r of s.rows) lines.push(r.map(csvCell).join(';'));
    if (s.header && !s.rows.length) lines.push('Kayıt yok');
  }
  const filename = `rapor-${{ daily: 'gunluk', monthly: 'aylik', annual: 'yillik' }[row.report_type]}-${row.period_label}.csv`;
  return { filename, content: '﻿' + lines.join('\r\n') + '\r\n' };
}

// ---- Zamanlayıcı ----
// Günlük rapor her akşam 20:00'de. Aylık ve yıllık rapor dönem bittikten hemen sonra (gece 00:05 ve 00:15) önceki dönem
// için üretilir: o günün son kayıtları da girilmiş olur. Sunucu o saatte kapalıysa açılınca eksik rapor tamamlanır.
const DAILY_HOUR = 20;
const hasDataIn = (start, end) =>
  !!db.prepare('SELECT 1 FROM daily_records WHERE record_date BETWEEN ? AND ? LIMIT 1').get(start, end);

function needsReport(type, period) {
  const row = db.prepare('SELECT payload_json FROM reports_history WHERE report_type = ? AND period_label = ?').get(type, period);
  return !row || JSON.parse(row.payload_json).partial;
}

function safeGenerate(type, period) {
  try {
    generate(type, period);
    console.log(`📊 ${TYPES[type]} üretildi: ${period}`);
  } catch (err) {
    console.error(`${TYPES[type]} üretilemedi (${period}):`, err.message);
  }
}

/** Sunucu kapalıyken kaçırılan raporlar: dün (veya 20:00'den sonra bugün), önceki ay ve önceki yıl */
function catchUp() {
  const now = today();
  const yesterday = addDays(now, -1);
  if (new Date().getHours() >= DAILY_HOUR && needsReport('daily', now) && hasDataIn(now, now)) safeGenerate('daily', now);
  if (needsReport('daily', yesterday) && hasDataIn(yesterday, yesterday)) safeGenerate('daily', yesterday);
  const month = previousMonth(now.slice(0, 7));
  if (needsReport('monthly', month) && hasDataIn(`${month}-01`, lastDayOfMonth(month))) safeGenerate('monthly', month);
  const year = String(Number(now.slice(0, 4)) - 1);
  if (needsReport('annual', year) && hasDataIn(`${year}-01-01`, `${year}-12-31`)) safeGenerate('annual', year);
}

/** REPORT_SCHEDULE=off ise otomatik rapor üretilmez (ör. simülasyon); elle üretme her zaman açıktır */
function startScheduler() {
  if (String(process.env.REPORT_SCHEDULE || '').toLowerCase() === 'off') return false;
  cron.schedule(`0 ${DAILY_HOUR} * * *`, () => safeGenerate('daily', today()), { name: 'gunluk-rapor' });
  cron.schedule('5 0 1 * *', () => safeGenerate('monthly', previousMonth(today().slice(0, 7))), { name: 'aylik-rapor' });
  cron.schedule('15 0 1 1 *', () => safeGenerate('annual', String(Number(today().slice(0, 4)) - 1)), { name: 'yillik-rapor' });
  catchUp();
  return true;
}

module.exports = {
  TYPES, generate, getReport, listReports, retrySummary, resumePendingSummaries, toCsv, startScheduler, catchUp,
  periodRange, previousRange, summaryText,
};
