// Kilo kontrolü ve doğum bildirimleri.
const express = require('express');
const notifications = require('../services/notifications');
const { handle } = require('../utils/http');

const router = express.Router();

router.get('/', handle((req, res) => {
  res.json(notifications.getUnread());
}));

// Gövde: { "keys": ["..."] } — kalan okunmamışları döner
router.post('/read', handle((req, res) => {
  res.json(notifications.markRead(req.body.keys));
}));

module.exports = router;
