// Süt verimi düşüş analizi.
// Bir günlük kayıt girildiğinde, o ineğin önceki günlerinin ortalamasına kıyasla
// "büyük oranda" düşüş olup olmadığını hesaplar ve gerekirse uyarı + AI raporu üretir.

const db = require('../db');
const { generateReport } = require('./aiReport');
const { planForCow } = require('./feedCalc');

// Ortalama kaç güne bakılacak ve hangi eşikte uyarı verilecek (ortam değişkeninden ayarlanabilir)
const LOOKBACK_DAYS = Number(process.env.LOOKBACK_DAYS || 7);
const DROP_THRESHOLD = Number(process.env.DROP_THRESHOLD || 0.15); // %15

/**
 * Belirli bir inek ve gün için düşüş kontrolü yapar.
 * Düşüş eşiği aşılırsa alerts tablosuna kayıt açar ve arka planda AI raporu tetikler.
 * @returns {object|null} tespit edilen uyarı (varsa) yoksa null
 */
function evaluateMilkDrop(cowId, recordDate) {
  const current = db
    .prepare('SELECT milk_liters FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cowId, recordDate);

  if (!current || current.milk_liters == null) return null;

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

  const avgPrevious =
    prev.reduce((sum, r) => sum + r.milk_liters, 0) / prev.length;
  if (avgPrevious <= 0) return null;

  const dropRatio = (avgPrevious - current.milk_liters) / avgPrevious;

  // Düşüş yoksa veya eşiğin altındaysa (ufak dalgalanma) — uyarı yok
  if (dropRatio < DROP_THRESHOLD) return null;

  // Aynı gün için zaten uyarı açılmışsa tekrar açma
  const existing = db
    .prepare('SELECT id FROM alerts WHERE cow_id = ? AND record_date = ?')
    .get(cowId, recordDate);
  if (existing) return null;

  const dropPercent = Math.round(dropRatio * 1000) / 10; // 1 ondalık

  const info = db
    .prepare(
      `INSERT INTO alerts (cow_id, record_date, avg_previous, current_milk, drop_percent, ai_status)
       VALUES (?, ?, ?, ?, ?, 'bekliyor')`
    )
    .run(
      cowId,
      recordDate,
      Math.round(avgPrevious * 100) / 100,
      current.milk_liters,
      dropPercent
    );

  const alertId = info.lastInsertRowid;

  // Yapay zeka raporunu arka planda üret (kayıt isteğini bloklamadan)
  triggerAiReport(alertId, cowId);

  return db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId);
}

// AI raporunu asenkron üretir ve alerts kaydını günceller.
function triggerAiReport(alertId, cowId) {
  const context = buildCowContext(cowId);

  generateReport(context)
    .then((report) => {
      db.prepare('UPDATE alerts SET ai_report = ?, ai_status = ? WHERE id = ?').run(
        report,
        'hazir',
        alertId
      );
    })
    .catch((err) => {
      console.error('AI rapor hatası:', err.message);
      db.prepare('UPDATE alerts SET ai_report = ?, ai_status = ? WHERE id = ?').run(
        'Rapor üretilemedi: ' + err.message,
        'hata',
        alertId
      );
    });
}

// AI'a gönderilecek inek bağlamını (profil + son veriler + sağlık) hazırlar.
function buildCowContext(cowId) {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(cowId);
  const records = db
    .prepare(
      `SELECT record_date, milk_liters, weight_kg
       FROM daily_records WHERE cow_id = ?
       ORDER BY record_date DESC LIMIT 10`
    )
    .all(cowId);
  const health = db
    .prepare(
      `SELECT event_date, diagnosis, treatment, is_resolved
       FROM health_events WHERE cow_id = ?
       ORDER BY event_date DESC LIMIT 5`
    )
    .all(cowId);

  const feedPlan = planForCow(cow);

  return { cow, records: records.reverse(), health, feedPlan };
}

module.exports = { evaluateMilkDrop, buildCowContext, LOOKBACK_DAYS, DROP_THRESHOLD };
