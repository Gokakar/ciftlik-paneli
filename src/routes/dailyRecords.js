// Günlük veri girişi ve uyarı listeleme uçları.
const express = require('express');
const db = require('../db');
const { evaluateMilkDrop, evaluateMilkTrend } = require('../services/milkAnalysis');
const { isCalf, currentStatus } = require('../services/animalStatus');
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
router.post('/', handle((req, res) => {
  const { cow_id, record_date, milk_liters } = req.body;
  if (!cow_id || !record_date) {
    return res.status(400).json({ error: 'cow_id ve record_date zorunludur' });
  }
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(cow_id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });
  if (cow.gender === 'male') return res.status(400).json({ error: 'Erkek hayvana süt kaydı girilemez' });
  const milk = parseMilk(milk_liters);
  requirePastDate(record_date, 'Kayıt tarihi');
  if (isCalf(cow)) fail(400, 'Buzağı dönemindeki hayvana süt kaydı girilemez');
  if (isCalf(cow, record_date)) fail(400, 'Hayvan bu kayıt tarihinde henüz buzağı dönemindeydi');
  if (currentStatus(cow) === 'dry') {
    fail(400, 'Bu inek kuruda, süt kaydı girilemez. Yeniden sağılıyorsa önce Düzenle bölümünden durumunu Sağmal yapın');
  }

  // Aynı gün varsa güncelle (UPSERT), yoksa ekle
  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, milk_liters)
     VALUES (@cow_id, @record_date, @milk_liters)
     ON CONFLICT(cow_id, record_date) DO UPDATE SET
       milk_liters = excluded.milk_liters`
  ).run({
    cow_id,
    record_date,
    milk_liters: milk,
  });

  // Akıllı uyarılar: ani düşüş (alert) ve 30 günlük düşüş (trend_alert)
  const alert = evaluateMilkDrop(cow_id, record_date);
  const trendAlert = evaluateMilkTrend(cow_id, record_date);

  const record = db
    .prepare('SELECT * FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cow_id, record_date);

  res.status(201).json({ record, alert, trend_alert: trendAlert });
}));

// Bir uyarının güncel halini getir (AI raporu hazır mı diye yoklamak için)
router.get('/alerts/:id', (req, res) => {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(req.params.id);
  if (!alert) return res.status(404).json({ error: 'Uyarı bulunamadı' });
  res.json(alert);
});

// Tüm açık uyarılar (dashboard uyarı paneli)
router.get('/alerts', (req, res) => {
  const alerts = db
    .prepare(
      `SELECT a.*, c.tag_number, c.name
       FROM alerts a JOIN cows c ON c.id = a.cow_id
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
