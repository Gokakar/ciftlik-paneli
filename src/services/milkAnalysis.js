// Akıllı uyarılar. Dört tür vardır:
//   milk_drop  — süt, önceki günlerin ortalamasına göre aniden düştü (bütün laktasyon evrelerinde aynı eşik)
//   milk_trend — süt 30 gün içinde yavaş ama sürekli azaldı (eşik ve önemi laktasyon evresine göre değişir)
//   activity   — yatma veya yemlik süresi hayvanın kendi ortalamasından saptı
//   drinking   — su başında geçen süre (boyun sensörü tahmini) hayvanın kendi ortalamasından saptı
// priority "watch" (takip): çoğunlukla beklenen değişim veya günlük dalgalanma. Saklanır ama öne çıkarılmaz.
// Yapay zeka raporu yalnızca önemli uyarılarda üretilir; kızgınlık ve takip uyarılarında istek gönderilmez.

const db = require('../db');
const { generateReport } = require('./aiReport');
const { findDeviations, measureChanges } = require('./activityAnalysis');
const { findDrinkingDeviation } = require('./drinkingAnalysis');
const { daysInMilk, phaseForDim, getLactation } = require('./lactation');
const { lastCalving } = require('./calving');
const { withStatus } = require('./animalStatus');
const { feedForCow } = require('./feedCalc');
const { getMilkWithdrawal, getMeatWithdrawal } = require('./milkWithdrawal');
const { getStatus, pregnancyDays, canBeInHeat } = require('./reproduction');
const { getHistory } = require('./weights');
const { codeOf, motherMilk } = require('./pedigree');
const { addDays } = require('../utils/dates');
const { fail } = require('../utils/http');

// Ortalama kaç güne bakılacak ve hangi eşikte uyarı verilecek (ortam değişkeninden ayarlanabilir)
const LOOKBACK_DAYS = Number(process.env.LOOKBACK_DAYS || 7);
const DROP_THRESHOLD = Number(process.env.DROP_THRESHOLD || 0.15); // %15

// 30 günlük gidişat: 10'ar günlük üç dönem karşılaştırılır
const TREND_PERIOD_DAYS = 10;
const TREND_MIN_RECORDS = 3; // her dönemde en az
const TREND_THRESHOLD = 0.15;
// Erken laktasyonda (0–100. gün) süt artmalı veya zirvede kalmalıdır: daha küçük düşüş de önemlidir
const EARLY_TREND_THRESHOLD = 0.1;
const TREND_MIN_STEP = 0.2; // düşüş iki adıma da yayılmalı: her biri toplam düşüşün en az %20'si
const TREND_REPEAT_DAYS = 10; // süren düşüşte uyarı her gün tekrarlanmaz

// İleri gebelikte süt doğal olarak azalır: bu oranın altındaki düşüş takip uyarısıdır
const LATE_PREGNANCY_DAYS = 120;
const LATE_PREGNANCY_THRESHOLD = 0.25;
// Geç laktasyonda (201. günden sonra) süt doğal olarak azalır: aynı oranın altındaki 30 günlük düşüş takip uyarısıdır.
// Ani (7 günlük) düşüş uyarısı bu dönemde de önemlidir.
const LATE_LACTATION_THRESHOLD = LATE_PREGNANCY_THRESHOLD;

const HEAT_FEEDING_DROP_PERCENT = 10; // kızgınlıkta az yatmayla birlikte beklenen yemlik süresi azalması

const ACTIVITY_REPEAT_DAYS = 7; // aynı yöndeki sapma için bu süre içinde yeni uyarı açılmaz
const DRINKING_REPEAT_DAYS = 7; // su içme süresinde aynı yöndeki sapma için de

const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const getAlert = (id) => db.prepare('SELECT * FROM alerts WHERE id = ?').get(id);

const getMilk = (cowId, date) => {
  const row = db.prepare('SELECT milk_liters FROM daily_records WHERE cow_id = ? AND record_date = ?').get(cowId, date);
  return row ? row.milk_liters : null;
};

const needsReport = (alert) => alert.priority === 'high' && alert.cause !== 'heat';

function createAlert(fields) {
  const alert = {
    avg_previous: null, current_milk: null, drop_percent: null, details: null, priority: 'high', cause: null, ...fields,
  };
  const info = db
    .prepare(
      `INSERT INTO alerts
         (cow_id, alert_type, record_date, avg_previous, current_milk, drop_percent, details, priority, cause, ai_status)
       VALUES
         (@cow_id, @alert_type, @record_date, @avg_previous, @current_milk, @drop_percent, @details, @priority, @cause, @ai_status)`
    )
    .run({ ...alert, ai_status: needsReport(alert) ? 'bekliyor' : 'yok' });

  // Yapay zeka raporunu arka planda üret (kayıt isteğini bloklamadan)
  if (needsReport(alert)) triggerAiReport(info.lastInsertRowid);
  return getAlert(info.lastInsertRowid);
}

// Önceki laktasyonun sütüyle karşılaştırılmasın: yalnızca son doğumdan sonraki kayıtlar kullanılır
const lactationStart = (cowId, date) => lastCalving(cowId, date) || '';

/**
 * Belirli bir inek ve gün için ani düşüş kontrolü yapar.
 * Düşüş eşiği aşılırsa alerts tablosuna kayıt açar ve arka planda AI raporu tetikler.
 * @returns {object|null} tespit edilen uyarı (varsa) yoksa null
 */
function evaluateMilkDrop(cowId, recordDate) {
  const current = getMilk(cowId, recordDate);
  if (current == null) return null;

  // record_date'ten ÖNCEKI son LOOKBACK_DAYS kaydın ortalaması (son doğumdan bu yana)
  const prev = db
    .prepare(
      `SELECT milk_liters FROM daily_records
       WHERE cow_id = ? AND record_date < ? AND record_date >= ? AND milk_liters IS NOT NULL
       ORDER BY record_date DESC
       LIMIT ?`
    )
    .all(cowId, recordDate, lactationStart(cowId, recordDate), LOOKBACK_DAYS);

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
       WHERE cow_id = ? AND record_date BETWEEN ? AND ? AND record_date >= ? AND milk_liters IS NOT NULL`
    )
    .all(cowId, start, recordDate, lactationStart(cowId, recordDate));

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
  const phase = phaseForDim(daysInMilk(cowId, recordDate));
  if (first <= 0 || drop / first < (phase === 'early' ? EARLY_TREND_THRESHOLD : TREND_THRESHOLD)) return null;
  if (Math.min(first - middle, middle - last) < drop * TREND_MIN_STEP) return null;

  const recent = db
    .prepare(
      `SELECT id FROM alerts
       WHERE cow_id = ? AND alert_type = 'milk_trend' AND record_date > ? AND record_date < ?`
    )
    .get(cowId, addDays(recordDate, -TREND_REPEAT_DAYS), addDays(recordDate, TREND_REPEAT_DAYS));
  if (recent) return null;

  // Beklenen azalma: ileri gebelik veya geç laktasyon. Büyük düşüş yine önemlidir.
  const latePregnancy = pregnancyDays(cowId, recordDate) >= LATE_PREGNANCY_DAYS;
  const lateLactation = phase === 'late';
  const expected = (latePregnancy && drop / first < LATE_PREGNANCY_THRESHOLD)
    || (lateLactation && drop / first < LATE_LACTATION_THRESHOLD);
  return createAlert({
    priority: expected ? 'watch' : 'high',
    cause: latePregnancy ? 'late_pregnancy' : lateLactation ? 'late_lactation' : null,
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
  const cause = heatCause(cowId, date, deviations);
  const existing = db
    .prepare("SELECT * FROM alerts WHERE cow_id = ? AND record_date = ? AND alert_type = 'activity'")
    .get(cowId, date);

  // Son günlerde uyarılmış ölçüm + yön (ör. yemlik süresi azalması). Takip uyarısı, sonradan önemli hale gelen
  // sapmanın bildirilmesini engellemez. Önemi yazılmamış eski kayıtlar önemli sayılır.
  const keyOf = (d) => d.metric + (d.diff_hours > 0 ? '+' : '-');
  const isWatch = (d) => d.priority === 'watch';
  const recent = db
    .prepare(
      `SELECT details FROM alerts
       WHERE cow_id = ? AND alert_type = 'activity' AND record_date > ? AND record_date < ?`
    )
    .all(cowId, addDays(date, -ACTIVITY_REPEAT_DAYS), date)
    .flatMap((a) => JSON.parse(a.details));
  const isRepeat = (d, list) => list.some((r) => keyOf(r) === keyOf(d) && (isWatch(d) || !isWatch(r)));
  const fresh = deviations.filter((d) => !isRepeat(d, recent));

  if (!fresh.length) {
    if (!existing || existing.is_read) return existing || null;
    db.prepare('DELETE FROM alerts WHERE id = ?').run(existing.id);
    return null;
  }

  const details = JSON.stringify(deviations);
  const priority = cause === 'heat' || fresh.some((d) => !isWatch(d)) ? 'high' : 'watch';
  if (!existing) return createAlert({ cow_id: cowId, alert_type: 'activity', record_date: date, details, priority, cause });

  if (details !== existing.details || priority !== existing.priority || cause !== existing.cause) {
    db.prepare('UPDATE alerts SET details = ?, priority = ?, cause = ? WHERE id = ?').run(details, priority, cause, existing.id);
    // Yeni bir belirti eklendiyse veya uyarı önemli hale geldiyse yeniden açılır, rapor yenilenir
    const before = JSON.parse(existing.details);
    const isNew = deviations.some((d) => !isRepeat(d, before));
    const report = needsReport({ priority, cause });
    if (!report && existing.ai_status !== 'yok') {
      // Takibe inen veya kızgınlık olduğu anlaşılan uyarının eski raporu geçersizdir, yenisi istenmez
      db.prepare("UPDATE alerts SET ai_report = NULL, ai_status = 'yok' WHERE id = ?").run(existing.id);
    }
    if (isNew || (report && !needsReport(existing))) {
      db.prepare('UPDATE alerts SET is_read = 0, ai_report = NULL, ai_status = ? WHERE id = ?')
        .run(report ? 'bekliyor' : 'yok', existing.id);
      if (report) triggerAiReport(existing.id);
    } else if (report && existing.ai_status === 'bekliyor') {
      // Hazırlanan rapor eski ayrıntıya göreydi ve kaydedilmeyecek: yeni ayrıntıyla yeniden istenir
      triggerAiReport(existing.id);
    }
  }
  return getAlert(existing.id);
}

/**
 * Su başında geçen süre kontrolü (boyun sensörü tahmini). Gün içinde yeni ölçüm gelirse o günün uyarısı güncellenir;
 * değer normale döndüyse okunmamış uyarı kaldırılır. Son 7 günde aynı yönde uyarı verildiyse yenisi açılmaz.
 * @returns {object|null} o güne ait geçerli uyarı veya null
 */
function evaluateDrinking(cowId, date) {
  const deviation = findDrinkingDeviation(cowId, date);
  const existing = db
    .prepare("SELECT * FROM alerts WHERE cow_id = ? AND record_date = ? AND alert_type = 'drinking'")
    .get(cowId, date);
  if (!deviation) {
    if (!existing || existing.is_read) return existing || null;
    db.prepare('DELETE FROM alerts WHERE id = ?').run(existing.id);
    return null;
  }

  const direction = Math.sign(deviation.diff_minutes);
  const sameDirection = (a) => Math.sign(JSON.parse(a.details).diff_minutes) === direction;
  const details = JSON.stringify(deviation);
  if (!existing) {
    const recent = db
      .prepare(
        `SELECT details FROM alerts
         WHERE cow_id = ? AND alert_type = 'drinking' AND record_date > ? AND record_date < ?`
      )
      .all(cowId, addDays(date, -DRINKING_REPEAT_DAYS), date);
    if (recent.some(sameDirection)) return null;
    return createAlert({ cow_id: cowId, alert_type: 'drinking', record_date: date, details, priority: 'high' });
  }
  if (details !== existing.details) {
    db.prepare('UPDATE alerts SET details = ? WHERE id = ?').run(details, existing.id);
    if (!sameDirection(existing)) {
      // Yön değişti (ör. azalma yerine artış): yeni bir belirti olarak yeniden açılır, rapor yenilenir
      db.prepare("UPDATE alerts SET is_read = 0, ai_report = NULL, ai_status = 'bekliyor' WHERE id = ?").run(existing.id);
      triggerAiReport(existing.id);
    } else if (existing.ai_status === 'bekliyor') {
      triggerAiReport(existing.id);
    }
  }
  return getAlert(existing.id);
}

/**
 * Kızgınlık gösterebilecek hayvanda belirgin az yatma varsa:
 * yemlik süresi de azaldıysa "heat" (olası kızgınlık), azalmadıysa "heat_or_health" (sağlık uyarısına not eklenir).
 */
function heatCause(cowId, date, deviations) {
  if (!deviations.some((d) => d.metric === 'lying_hours' && d.diff_hours < 0)) return null;
  if (!canBeInHeat(db.prepare('SELECT * FROM cows WHERE id = ?').get(cowId), date)) return null;
  const { feeding_hours: feeding } = measureChanges(cowId, date);
  const eatsLess = feeding && feeding.percent !== null && feeding.percent <= -HEAT_FEEDING_DROP_PERCENT;
  return eatsLess ? 'heat' : 'heat_or_health';
}

// Rapor hazırlığı, bekleyen istekler (ör. sensör verileri) işlendikten sonra başlar
const triggerAiReport = (alertId) => setImmediate(writeAiReport, alertId);

// AI raporunu asenkron üretir ve alerts kaydını günceller.
function writeAiReport(alertId) {
  const alert = getAlert(alertId);
  if (!alert || alert.ai_status !== 'bekliyor' || !needsReport(alert)) return; // bu sırada uyarı kalkmış veya takibe alınmış olabilir
  // Bu sırada uyarının ayrıntısı değiştiyse yeni rapor hazırlanıyordur; eski rapor onun üzerine yazılmaz
  const save = db.prepare(
    "UPDATE alerts SET ai_report = ?, ai_status = ? WHERE id = ? AND details IS ? AND ai_status = 'bekliyor'"
  );

  return generateReport(buildCowContext(alert.cow_id, alert))
    .then((report) => save.run(report, 'hazir', alertId, alert.details))
    .catch((err) => {
      console.error('AI rapor hatası:', err.message);
      save.run('Rapor üretilemedi: ' + err.message, 'hata', alertId, alert.details);
    });
}

// Sunucu açılışında: kapanma sırasında yarım kalan raporları sırayla yeniden hazırlar.
// Okunmuş veya sürüden ayrılan hayvanın uyarısı için ücretli istek gönderilmez.
async function resumePendingReports() {
  const ids = db
    .prepare(
      `SELECT a.id FROM alerts a JOIN cows c ON c.id = a.cow_id
       WHERE a.ai_status = 'bekliyor' AND a.is_read = 0 AND c.exit_type IS NULL ORDER BY a.id`
    )
    .all()
    .map((r) => r.id);
  db.prepare(
    `UPDATE alerts SET ai_status = 'hata', ai_report = 'Rapor yarım kaldı. Gerekirse yeniden deneyin.'
     WHERE ai_status = 'bekliyor' AND id NOT IN (SELECT value FROM json_each(?))`
  ).run(JSON.stringify(ids));
  if (ids.length) console.log(`   Yarım kalan ${ids.length} yapay zeka raporu yeniden hazırlanıyor`);
  for (const id of ids) {
    try {
      await writeAiReport(id);
    } catch (err) {
      console.error('AI rapor hatası:', err.message);
    }
  }
}

/** Hata veren raporu yeniden ister. Yalnızca "hata" durumundaki önemli uyarılarda çalışır. */
function retryReport(alertId) {
  const alert = getAlert(alertId);
  if (!alert) fail(404, 'Uyarı bulunamadı');
  if (alert.ai_status !== 'hata' || !needsReport(alert)) fail(409, 'Bu uyarının raporu yeniden istenemez');
  db.prepare("UPDATE alerts SET ai_status = 'bekliyor', ai_report = NULL WHERE id = ? AND ai_status = 'hata'").run(alertId);
  triggerAiReport(alertId);
  return getAlert(alertId);
}

// AI'a gönderilecek bağlam: uyarı, profil, son veriler, davranış sapmaları, sağlık, arınma, gebelik, yem.
function buildCowContext(cowId, alert) {
  const cow = withStatus(db.prepare('SELECT * FROM cows WHERE id = ?').get(cowId));
  // Uzun vadeli düşüşte 30 günün tamamı, diğerlerinde son 10 kayıt yeterli
  const records = db
    .prepare(
      `SELECT record_date, milk_liters, lying_hours, feeding_hours, drinking_minutes, drinking_visits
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
    drinking: drinkingContext(cowId, alert),
    lactation: getLactation(cow),
    pedigree: {
      mother_ear_tag: codeOf(cow, 'mother'),
      father_sire_code: codeOf(cow, 'father'),
      breed_purity: cow.breed_purity,
      mother: motherMilk(cow),
    },
    health,
    feed: feedForCow(cow),
    withdrawal: cow.gender === 'male' ? null : getMilkWithdrawal(cowId),
    meatWithdrawal: getMeatWithdrawal(cowId),
    lastCalving: lastCalving(cowId),
    pregnancy: getStatus(cowId),
    weights: getHistory(cowId, 5).reverse(),
  };
}

// Su içme uyarısında o günün, diğer uyarılarda son 3 gündeki en yeni su ölçümünün sapması
function drinkingContext(cowId, alert) {
  if (alert.alert_type === 'drinking') return { date: alert.record_date, deviation: JSON.parse(alert.details) };
  const row = db
    .prepare(
      `SELECT record_date FROM daily_records
       WHERE cow_id = ? AND record_date <= ? AND record_date > ? AND drinking_minutes IS NOT NULL
       ORDER BY record_date DESC LIMIT 1`
    )
    .get(cowId, alert.record_date, addDays(alert.record_date, -3));
  return row ? { date: row.record_date, deviation: findDrinkingDeviation(cowId, row.record_date) } : { date: null, deviation: null };
}

module.exports = {
  evaluateDrinking,
  resumePendingReports,
  retryReport,
  evaluateMilkDrop,
  evaluateMilkTrend,
  evaluateActivity,
  buildCowContext,
  LOOKBACK_DAYS,
  DROP_THRESHOLD,
};
