// Sensör veri girişi (ESP32, pedometre vb.).
const express = require('express');
const { saveActivity } = require('../services/sensorActivity');
const { handle } = require('../utils/http');

const router = express.Router();

router.post('/activity', handle((req, res) => {
  const { created, record, alert } = saveActivity(req.body);
  res.status(created ? 201 : 200).json({ record, alert });
}));

module.exports = router;
