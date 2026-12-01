// Akıllı uyarılar. Üç tür vardır:
//   milk_drop  — süt, önceki günlerin ortalamasına göre aniden düştü
//   milk_trend — süt 30 gün içinde yavaş ama sürekli azaldı
//   activity   — yatma veya yemlik süresi hayvanın kendi ortalamasından saptı
// Her yeni uyarıda arka planda yapay zeka raporu üretilir.

const db = require('../db');
const { generateReport } = require('./aiReport');
const { findDeviations } = require('./activityAnalysis');
const { withStatus } = require('./animalStatus');
const { feedForCow } = require('./feedCalc');
const { getActiveWithdrawal } = require('./milkWithdrawal');
const { getStatus } = require('./reproduction');
const { getHistory } = require('./weights');
const { addDays } = require('../utils/dates');

// Ortalama kaç güne bakılacak ve hangi eşikte uyarı verilecek (ortam değişkeninden ayarlanabilir)
const LOOKBACK_DAYS = Number(process.env.LOOKBACK_DAYS || 7);
const DROP_THRESHOLD = Number(process.env.DROP_THRESHOLD || 0.15); // %15

// 30 günlük gidişat: 10'ar günlük üç dönem karşılaştırılır
const TREND_PERIOD_DAYS = 10;
const TREND_MIN_RECORDS = 3; // her dönemde en az
const TREND_THRESHOLD = 0.15;
const TREND_MIN_STEP = 0.2; // düşüş iki adıma da yayılmalı: her biri toplam düşüşün en az %20'si
const TREND_REPEAT_DAYS = 10; // süren düşüşte uyarı her gün tekrarlanmaz

const ACTIVITY_REPEAT_DAYS = 7; // aynı yöndeki sapma için bu süre içinde yeni uyarı açılmaz

const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const getAlert = (id) => db.prepare('SELECT * FROM alerts WHERE id = ?').get(id);

const getMilk = (cowId, date) => {
  const row = db.prepare('SELECT milk_liters FROM daily_records WHERE cow_id = ? AND record_date = ?').get(cowId, date);
  return row ? row.milk_liters : null;
};

function createAlert(alert) {
  const info = db
    .prepare(
      `INSERT INTO alerts (cow_id, alert_type, record_date, avg_previous, current_milk, drop_percent, details, ai_status)
       VALUES (@cow_id, @alert_type, @record_date, @avg_previous, @current_milk, @drop_percent, @details, 'bekliyor')`
    )
    .run({ avg_previous: null, current_milk: null, drop_percent: null, details: null, ...alert });

  // Yapay zeka raporunu arka planda üret (kayıt isteğini bloklamadan)
  triggerAiReport(info.lastInsertRowid);
  return getAlert(info.lastInsertRowid);
}

/**
 * Belirli bir inek ve gün için ani düşüş kontrolü yapar.
 * Düşüş eşiği aşılırsa alerts tablosuna kayıt açar ve arka planda AI raporu tetikler.
 * @returns {object|null} tespit edilen uyarı (varsa) yoksa null
 */
function evaluateMilkDrop(cowId, recordDate) {
  const current = getMilk(cowId, recordDate);
  if (current == null) return null;

  // record_date'ten ÖNCEKI son LOOKBACK_DAYS kaydın ortalaması
  const prev = db
    .prepare(
      `SELECT milk_liters FROM daily_records
       WHERE cow_id = ? AND record_date < ? AND milk_liters IS NOT NULL
       ORDER BY record_date DESC
       LIMIT ?`
    )
    .all(cowId, recordDate, LOOKBACK_DAYS);

  // Anlamlı bir karşılaştırma için en az 3 önceki kayıt olsun
  if (prev.length < 3) return null;

  const avgPrevious = average(prev.map((r) => r.milk_liters));
  if (avgPrevious <= 0) return null;

  const dropRatio = (avgPrevious - current) / avgPrevious;

  // Düşüş yoksa veya eşiğin altındaysa (ufak dalgalanma) — uyarı yok
  if (dropRatio < DROP_THRESHOLD) return null;

  // Aynı gün için zaten uyarı açılmışsa tekrar açma
  const existing = db
    .prepare("SELECT id FROM alerts WHERE cow_id = ? AND record_date = ? AND alert_type = 'milk_drop'")
    .get(cowId, recordDate);
  if (existing) return null;

  return createAlert({
    cow_id: cowId,
    alert_type: 'milk_drop',
    record_date: recordDate,
    avg_previous: round(avgPrevious, 2),
    current_milk: current,
    drop_percent: round(dropRatio * 100, 1),
  });
}

/**
 * Uzun vadeli düşüş kontrolü: 30 günün ilk 10 günü ile son 10 gününün ortalaması karşılaştırılır.
 * Ortadaki 10 gün de arada olmalıdır; böylece tek seferlik ani düşüş "kademeli" sayılmaz.
 * @returns {object|null} yeni uyarı veya null
 */
function evaluateMilkTrend(cowId, recordDate) {
  if (getMilk(cowId, recordDate) == null) return null;

  const start = addDays(recordDate, -(3 * TREND_PERIOD_DAYS - 1));
  const rows = db
    .prepare(
      `SELECT record_date, milk_liters FROM daily_records
       WHERE cow_id = ? AND record_date BETWEEN ? AND ? AND milk_liters IS NOT NULL`
    )
    .all(cowId, start, recordDate);

  const averages = [];
  for (let i = 0; i < 3; i++) {
    const from = addDays(start, i * TREND_PERIOD_DAYS);
    const to = addDays(from, TREND_PERIOD_DAYS);
    const values = rows.filter((r) => r.record_date >= from && r.record_date < to).map((r) => r.milk_liters);
    if (values.length < TREND_MIN_RECORDS) return null;
    averages.push(average(values));
  }

  const [first, middle, last] = averages;
  const drop = first - last;
  if (first <= 0 || drop / first < TREND_THRESHOLD) return null;
  if (Math.min(first - middle, middle - last) < drop * TREND_MIN_STEP) return null;

  const recent = db
    .prepare(
      `SELECT id FROM alerts
       WHERE cow_id = ? AND alert_type = 'milk_trend' AND record_date > ? AND record_date < ?`
    )
    .get(cowId, addDays(recordDate, -TREND_REPEAT_DAYS), addDays(recordDate, TREND_REPEAT_DAYS));
  if (recent) return null;

  return createAlert({
    cow_id: cowId,
    alert_type: 'milk_trend',
    record_date: recordDate,
    avg_previous: round(first, 2),
    current_milk: round(last, 2),
    drop_percent: round((drop / first) * 100, 1),
  });
}

/**
 * Davranış kontrolü. Gün içinde yeni ölçüm gelirse o günün uyarısı güncellenir;
 * değer normale döndüyse okunmamış uyarı kaldırılır.
 * @returns {object|null} o güne ait geçerli uyarı veya null
 */
function evaluateActivity(cowId, date) {
  const deviations = findDeviations(cowId, date);
  const existing = db
    .prepare("SELECT * FROM alerts WHERE cow_id = ? AND record_date = ? AND alert_type = 'activity'")
    .get(cowId, date);

  // Son günlerde zaten uyarılmış ölçüm + yön (ör. yemlik süresi azalması)
  const keys = (list) => list.map((d) => d.metric + (d.diff_hours > 0 ? '+' : '-'));
  const warned = new Set(
    db
      .prepare(
        `SELECT details FROM alerts
         WHERE cow_id = ? AND alert_type = 'activity' AND record_date > ? AND record_date < ?`
      )
      .all(cowId, addDays(date, -ACTIVITY_REPEAT_DAYS), date)
      .flatMap((a) => keys(JSON.parse(a.details)))
  );

  if (keys(deviations).every((k) => warned.has(k))) {
    if (!existing || existing.is_read) return existing || null;
    db.prepare('DELETE FROM alerts WHERE id = ?').run(existing.id);
    return null;
  }

  const details = JSON.stringify(deviations);
  if (!existing) return createAlert({ cow_id: cowId, alert_type: 'activity', record_date: date, details });

  if (details !== existing.details) {
    db.prepare('UPDATE alerts SET details = ? WHERE id = ?').run(details, existing.id);
    // Yeni bir belirti eklendiyse (ör. yatmadan sonra yemlik de saptı) uyarı yeniden açılır, rapor yenilenir
    const before = keys(JSON.parse(existing.details));
    if (keys(deviations).some((k) => !before.includes(k))) {
      db.prepare("UPDATE alerts SET is_read = 0, ai_report = NULL, ai_status = 'bekliyor' WHERE id = ?").run(existing.id);
      triggerAiReport(existing.id);
    }
  }
  return getAlert(existing.id);
}

// AI raporunu asenkron üretir ve alerts kaydını günceller.
function triggerAiReport(alertId) {
  const alert = getAlert(alertId);
  // Bu sırada uyarının ayrıntısı değiştiyse yeni rapor hazırlanıyordur; eski rapor onun üzerine yazılmaz
  const save = db.prepare('UPDATE alerts SET ai_report = ?, ai_status = ? WHERE id = ? AND details IS ?');

  generateReport(buildCowContext(alert.cow_id, alert))
    .then((report) => save.run(report, 'hazir', alertId, alert.details))
    .catch((err) => {
      console.error('AI rapor hatası:', err.message);
      save.run('Rapor üretilemedi: ' + err.message, 'hata', alertId, alert.details);
    });
}

// AI'a gönderilecek bağlam: uyarı, profil, son veriler, davranış sapmaları, sağlık, arınma, gebelik, yem.
function buildCowContext(cowId, alert) {
  const cow = withStatus(db.prepare('SELECT * FROM cows WHERE id = ?').get(cowId));
  // Uzun vadeli düşüşte 30 günün tamamı, diğerlerinde son 10 kayıt yeterli
  const records = db
    .prepare(
      `SELECT record_date, milk_liters, lying_hours, feeding_hours
       FROM daily_records WHERE cow_id = ? AND record_date <= ?
       ORDER BY record_date DESC LIMIT ?`
    )
    .all(cowId, alert.record_date, alert.alert_type === 'milk_trend' ? 3 * TREND_PERIOD_DAYS : 10)
    .reverse();
  const health = db
    .prepare(
      `SELECT event_date, diagnosis, treatment, is_resolved, is_antibiotic,
              milk_withdrawal_until, meat_withdrawal_until
       FROM health_events WHERE cow_id = ?
       ORDER BY event_date DESC LIMIT 5`
    )
    .all(cowId);

  // Süt, o günün sensör verisinden önce girilmiş olabilir: son 3 gündeki en yeni ölçüm kullanılır
  const measured = records.filter(
    (r) => r.record_date > addDays(alert.record_date, -3) && (r.lying_hours != null || r.feeding_hours != null)
  );
  const measuredDate = measured.length ? measured[measured.length - 1].record_date : null;

  return {
    alert,
    cow,
    records,
    activity: { date: measuredDate, deviations: measuredDate ? findDeviations(cowId, measuredDate) : [] },
    health,
    feed: feedForCow(cow),
    withdrawal: getActiveWithdrawal(cowId),
    pregnancy: getStatus(cowId),
    weights: getHistory(cowId, 5).reverse(),
  };
}

module.exports = {
  evaluateMilkDrop,
  evaluateMilkTrend,
  evaluateActivity,
  buildCowContext,
  LOOKBACK_DAYS,
  DROP_THRESHOLD,
};
