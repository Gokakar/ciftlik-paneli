// Erkek hayvanlar için et/yağ ölçümü girişi.
const express = require('express');
const { saveMeasurement } = require('../services/bodyComposition');
const { handle } = require('../utils/http');

const router = express.Router();

router.post('/', handle((req, res) => {
  res.status(201).json(saveMeasurement(req.body));
}));

module.exports = router;
