// Sensör veri girişi (ESP32, pedometre vb.).
const express = require('express');
const { saveActivity, saveActivityBatch } = require('../services/sensorActivity');
const { handle } = require('../utils/http');

const router = express.Router();

router.post('/activity', handle((req, res) => {
  const { created, record, alert, drinking_alert: drinkingAlert } = saveActivity(req.body);
  res.status(created ? 201 : 200).json({ record, alert, drinking_alert: drinkingAlert });
}));

// Toplu gönderim: { records: [{ earTag, lying_hours, feeding_hours, drinking_minutes, drinking_visits, record_date }, ...] }
router.post('/activity/batch', handle((req, res) => {
  const results = saveActivityBatch(req.body.records);
  const saved = results.filter((r) => r.ok).length;
  res.json({ saved, failed: results.length - saved, results });
}));

module.exports = router;
