// Raporlar ve Bildirim Merkezi: günlük / aylık / yıllık raporlar, elle üretme ve CSV dışa aktarma.
const express = require('express');
const reports = require('../services/reportService');
const { fail, handle } = require('../utils/http');

const router = express.Router();

// Rapor listesi: ?type=daily|monthly|annual
router.get('/', handle((req, res) => {
  res.json(reports.listReports(req.query.type || null, req.query.limit));
}));

// Şimdi rapor üret: { type: 'daily' | 'monthly' | 'annual', period? } (period boşsa içinde bulunulan dönem)
router.post('/generate', handle((req, res) => {
  const { type, period } = req.body || {};
  res.status(201).json(reports.generate(type, period ? String(period) : null));
}));

router.get('/:id', handle((req, res) => {
  res.json(reports.getReport(req.params.id));
}));

// Yönetici özetini yeniden iste (hata verdiyse veya API anahtarı sonradan eklendiyse)
router.post('/:id/summary', handle((req, res) => {
  res.json(reports.retrySummary(req.params.id));
}));

// CSV (Excel) indir. PDF çıktısı tarayıcının yazdırma penceresinden alınır.
router.get('/:id/export', handle((req, res) => {
  const format = req.query.format || 'csv';
  if (format !== 'csv') fail(400, 'Yalnızca format=csv desteklenir. PDF için rapordaki "PDF / Yazdır" düğmesini kullanın');
  const { filename, content } = reports.toCsv(req.params.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(content);
}));

module.exports = router;
