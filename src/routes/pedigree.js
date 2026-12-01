// Soy ağacı: atalar, yavrular ve yavru sayıları.
const express = require('express');
const { getFamily } = require('../services/pedigree');
const { handle } = require('../utils/http');

const router = express.Router();

router.get('/:id', handle((req, res) => {
  res.json(getFamily(req.params.id));
}));

module.exports = router;
