// Günlük veri girişi ve uyarı listeleme uçları.
const express = require('express');
const db = require('../db');
const { evaluateMilkDrop, evaluateMilkTrend, evaluateDrinking, retryReport } = require('../services/milkAnalysis');
const { parseDrinkingMinutes, parseDrinkingVisits } = require('../services/drinkingAnalysis');
const { isCalf, currentStatus, requireInHerd } = require('../services/animalStatus');
const openAlerts = require('../services/openAlerts');
const { requirePastDate } = require('../utils/dates');
const { fail, handle, isEmpty, toNumber } = require('../utils/http');

const MILK_MAX_LITERS = 80; // bir ineğin günlük sütü için makul üst sınır

const router = express.Router();

// Boş bırakılan miktar kaydı temizler (null)
function parseMilk(value) {
  if (isEmpty(value)) return null;
  const liters = toNumber(value);
  if (!(liters >= 0 && liters <= MILK_MAX_LITERS)) {
    fail(400, `Süt miktarı 0 ile ${MILK_MAX_LITERS} litre arasında bir sayı olmalı`);
  }
  return liters;
}

// Günlük kayıt ekle/güncelle. Kayıt sonrası ani ve 30 günlük verim düşüşü kontrol edilir.
// drinking_minutes / drinking_visits isteğe bağlıdır (sensör tahmini; elle deneme için). Boş bırakılırsa var olan değer korunur.
router.post('/', handle((req, res) => {
  const { cow_id, record_date, milk_liters } = req.body;
  const drinking = parseDrinkingMinutes(req.body.drinking_minutes);
  const visits = parseDrinkingVisits(req.body.drinking_visits);
  const hasDrinking = drinking !== null || visits !== null;
  if (!cow_id || !record_date) {
    return res.status(400).json({ error: 'cow_id ve record_date zorunludur' });
  }
  const cow = requireInHerd(db.prepare('SELECT * FROM cows WHERE id = ?').get(cow_id));
  if (cow.gender === 'male') return res.status(400).json({ error: 'Erkek hayvana süt kaydı girilemez' });
  const milk = parseMilk(milk_liters);
  requirePastDate(record_date, 'Kayıt tarihi');
  if (isCalf(cow)) fail(400, 'Buzağı dönemindeki hayvana süt kaydı girilemez');
  if (isCalf(cow, record_date)) fail(400, 'Hayvan bu kayıt tarihinde henüz buzağı dönemindeydi');
  if (currentStatus(cow) === 'heifer') {
    fail(400, 'Düveye süt kaydı girilemez. Doğurduysa önce doğumu kaydedin veya Düzenle bölümünden durumunu Sağmal yapın');
  }
  if (currentStatus(cow) === 'dry') {
    fail(400, 'Bu inek kuruda, süt kaydı girilemez. Yeniden sağılıyorsa önce Düzenle bölümünden durumunu Sağmal yapın');
  }

  const find = db.prepare('SELECT * FROM daily_records WHERE cow_id = ? AND record_date = ?');
  if (hasDrinking) {
    const existing = find.get(cow_id, record_date);
    const total = (existing?.lying_hours ?? 0) + (existing?.feeding_hours ?? 0) + (drinking ?? existing?.drinking_minutes ?? 0) / 60;
    if (total > 24 + 1e-9) fail(400, 'Yatma, yemlik ve su başında geçen sürenin toplamı 24 saati aşamaz');
  }

  // Aynı gün varsa güncelle (UPSERT), yoksa ekle. Süt boş ve yalnızca su verisi girildiyse o günün sütü silinmez.
  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, milk_liters, drinking_minutes, drinking_visits)
     VALUES (@cow_id, @record_date, @milk_liters, @drinking, @visits)
     ON CONFLICT(cow_id, record_date) DO UPDATE SET
       milk_liters = CASE WHEN @keepMilk THEN milk_liters ELSE excluded.milk_liters END,
       drinking_minutes = COALESCE(excluded.drinking_minutes, drinking_minutes),
       drinking_visits = COALESCE(excluded.drinking_visits, drinking_visits)`
  ).run({
    cow_id,
    record_date,
    milk_liters: milk,
    drinking,
    visits,
    keepMilk: milk === null && hasDrinking ? 1 : 0,
  });

  // Akıllı uyarılar: ani düşüş (alert), 30 günlük düşüş (trend_alert) ve su içme süresi (drinking_alert)
  const alert = evaluateMilkDrop(cow_id, record_date);
  const trendAlert = evaluateMilkTrend(cow_id, record_date);
  const drinkingAlert = hasDrinking ? evaluateDrinking(cow.id, record_date) : null;

  res.status(201).json({ record: find.get(cow_id, record_date), alert, trend_alert: trendAlert, drinking_alert: drinkingAlert });
}));

// Okunmamış uyarılar: sürü geneli gruplar + uyarısı olan hayvanlar (içerik hariç)
router.get('/alerts/open', handle((req, res) => {
  res.json(openAlerts.getOverview());
}));

// Bir hayvanın okunmamış uyarıları, içerikleriyle
router.get('/alerts/open/:cowId', handle((req, res) => {
  res.json(openAlerts.listOpen(Number(req.params.cowId)));
}));

// Birden çok uyarıyı okundu yap: { ids: [1, 2] }
router.post('/alerts/read', handle((req, res) => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || !ids.every(Number.isInteger)) fail(400, 'ids bir sayı listesi olmalı');
  openAlerts.markRead(ids);
  res.json({ ok: true });
}));

// Hata veren yapay zeka raporunu yeniden iste
router.post('/alerts/:id/retry', handle((req, res) => {
  res.json(retryReport(Number(req.params.id)));
}));

// Bir uyarının güncel halini getir (AI raporu hazır mı diye yoklamak için)
router.get('/alerts/:id', (req, res) => {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(req.params.id);
  if (!alert) return res.status(404).json({ error: 'Uyarı bulunamadı' });
  res.json(alert);
});

// Sürüdeki hayvanların tüm uyarıları (okunmamışlar önce)
router.get('/alerts', (req, res) => {
  const alerts = db
    .prepare(
      `SELECT a.*, c.tag_number, c.name
       FROM alerts a JOIN cows c ON c.id = a.cow_id
       WHERE c.exit_type IS NULL
       ORDER BY a.is_read ASC, a.created_at DESC`
    )
    .all();
  res.json(alerts);
});

// Uyarıyı okundu işaretle
router.put('/alerts/:id/read', (req, res) => {
  db.prepare('UPDATE alerts SET is_read = 1 WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
module.exports.MILK_MAX_LITERS = MILK_MAX_LITERS;
