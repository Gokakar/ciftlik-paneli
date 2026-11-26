// Günlük veri girişi ve uyarı listeleme uçları.
const express = require('express');
const db = require('../db');
const { evaluateMilkDrop } = require('../services/milkAnalysis');

const router = express.Router();

// Günlük kayıt ekle/güncelle. Kayıt sonrası verim düşüşü kontrolü otomatik tetiklenir.
router.post('/', (req, res) => {
  const { cow_id, record_date, milk_liters, weight_kg } = req.body;
  if (!cow_id || !record_date) {
    return res.status(400).json({ error: 'cow_id ve record_date zorunludur' });
  }
  const cow = db.prepare('SELECT id FROM cows WHERE id = ?').get(cow_id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  // Aynı gün varsa güncelle (UPSERT), yoksa ekle
  db.prepare(
    `INSERT INTO daily_records (cow_id, record_date, milk_liters, weight_kg)
     VALUES (@cow_id, @record_date, @milk_liters, @weight_kg)
     ON CONFLICT(cow_id, record_date) DO UPDATE SET
       milk_liters = excluded.milk_liters,
       weight_kg = excluded.weight_kg`
  ).run({
    cow_id,
    record_date,
    milk_liters: num(milk_liters),
    weight_kg: num(weight_kg),
  });

  // O günkü kilo girildiyse ineğin güncel kilosunu da güncelle
  if (num(weight_kg) != null) {
    db.prepare('UPDATE cows SET current_weight = ? WHERE id = ?').run(num(weight_kg), cow_id);
  }

  // Akıllı uyarı: verim düşüşü kontrolü
  const alert = evaluateMilkDrop(cow_id, record_date);

  const record = db
    .prepare('SELECT * FROM daily_records WHERE cow_id = ? AND record_date = ?')
    .get(cow_id, record_date);

  res.status(201).json({ record, alert });
});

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

const num = (v) => (v === '' || v == null ? null : Number(v));

module.exports = router;
