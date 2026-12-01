// Aşı takibi uçları.
const express = require('express');
const vaccinations = require('../services/vaccinations');
const { handle } = require('../utils/http');

const router = express.Router();

router.post('/', handle((req, res) => {
  res.status(201).json(vaccinations.createVaccination(req.body));
}));

router.put('/:id/administered', handle((req, res) => {
  res.json(vaccinations.markAdministered(req.params.id, req.body));
}));

module.exports = router;
