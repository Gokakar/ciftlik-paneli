// Tohumlama, gebelik sonucu, doğum ve gebelik oranı uçları.
const express = require('express');
const repro = require('../services/reproduction');
const { handle } = require('../utils/http');

const router = express.Router();

router.get('/stats', handle((req, res) => {
  res.json(repro.getStats());
}));

router.post('/', handle((req, res) => {
  res.status(201).json(repro.createInsemination(req.body));
}));

router.put('/:id/result', handle((req, res) => {
  res.json(repro.setPregnancyResult(req.params.id, req.body.is_pregnant));
}));

router.put('/:id/calving', handle((req, res) => {
  res.json(repro.recordCalving(req.params.id, req.body.actual_calving_date));
}));

module.exports = router;
