// Kilo kontrol planı ve tartım uçları.
const express = require('express');
const weights = require('../services/weights');
const { handle } = require('../utils/http');

const router = express.Router();

// Tartım sonucu
router.post('/', handle((req, res) => {
  res.status(201).json(weights.recordWeight(req.body));
}));

// Plan oluştur/değiştir (cow_id: inek id'si veya "all")
router.put('/plan', handle((req, res) => {
  res.json(weights.savePlan(req.body));
}));

router.delete('/plan/:cowId', handle((req, res) => {
  weights.deletePlan(req.params.cowId);
  res.status(204).end();
}));

module.exports = router;
