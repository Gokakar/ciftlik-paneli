// Sağım kapısı: küpe okununca sütün tanka mı, ayrı hatta mı gideceğini söyler.
const express = require('express');
const { gateDecision } = require('../services/milkWithdrawal');
const { handle } = require('../utils/http');

const router = express.Router();

router.get('/:earTag', handle((req, res) => {
  const decision = gateDecision(req.params.earTag.trim());
  if (decision) return res.json(decision);
  // Tanınmayan küpe: arınma durumu bilinemez, güvenli taraf sütü ayırmaktır
  const reason = 'Küpe numarası kayıtlı değil, güvenlik için süt ayrılmalı';
  res.status(404).json({ action: 'DIVERT_MILK', alert: true, reason, error: reason });
}));

module.exports = router;
