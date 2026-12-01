// Yaklaşan görevler / uyarılar (aşı, kuruya çekilme, doğum öncesi aşı).
const express = require('express');
const { getUpcomingTasks } = require('../services/upcomingTasks');
const { handle } = require('../utils/http');

const router = express.Router();

router.get('/', handle((req, res) => {
  res.json(getUpcomingTasks());
}));

module.exports = router;
