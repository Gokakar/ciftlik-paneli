// Yem rasyonu uçları: sağmal / kuru dönem / düve / besi karışımları + hayvan başı ve sürü geneli yem planı.
const express = require('express');
const db = require('../db');
const { feedForCow, getRation, getRations, RATION_LABELS, CUSTOM_ONLY, DM_MIN_PERCENT, DM_MAX_PERCENT } = require('../services/feedCalc');
const { requireInHerd } = require('../services/animalStatus');
const { fail, handle, isEmpty, toNumber } = require('../utils/http');

const router = express.Router();

// Tür belirtilmezse sağmal rasyonu kullanılır
function rationType(value) {
  const type = value || 'lactating';
  if (!Object.hasOwn(RATION_LABELS, type)) fail(400, 'Geçersiz rasyon türü');
  return type;
}

// Rasyon bileşenlerini listele (?type=lactating | dry | heifer | fattening)
router.get('/ingredients', handle((req, res) => {
  res.json({ ...getRation(rationType(req.query.type)), dm_min_percent: DM_MIN_PERCENT, dm_max_percent: DM_MAX_PERCENT });
}));

// Rasyonu tümüyle kaydet (liste olarak gönderilir, aynı türdeki eskisinin yerine geçer).
// Sağmal dışındaki rasyonlar boş listeyle silinebilir.
router.put('/ingredients', handle((req, res) => {
  const type = rationType(req.body.type);
  const list = Array.isArray(req.body.ingredients) ? req.body.ingredients : null;
  if (!list || (!list.length && type === 'lactating')) fail(400, 'En az bir besin girilmelidir');

  const clean = list.map((i, idx) => {
    const name = String(i.name || '').trim();
    const dm = Number(i.dry_matter_percent);
    const share = Number(i.ration_percent);
    if (!name) fail(400, `${idx + 1}. satırda besin adı boş`);
    if (!(dm > 0 && dm <= 100)) fail(400, `${name}: kuru madde oranı 1–100 arası olmalı`);
    if (!(share >= 0 && share <= 100)) fail(400, `${name}: karışım payı 0–100 arası olmalı`);
    return { name, dm, share };
  });

  const total = clean.reduce((s, i) => s + i.share, 0);
  if (clean.length && Math.abs(total - 100) > 0.5) {
    fail(400, `Karışım payları toplamı %100 olmalı (şu an %${Math.round(total * 10) / 10})`);
  }

  // Sağmalda oran süt veriminden hesaplanır; diğerlerinde girilir
  let dmPercent = null;
  if (type !== 'lactating' && clean.length && !isEmpty(req.body.dm_percent)) {
    dmPercent = toNumber(req.body.dm_percent);
    if (!(dmPercent >= 1 && dmPercent <= 4)) fail(400, 'Günlük kuru madde, canlı ağırlığın %1–4 arasında olmalı');
  }
  if (CUSTOM_ONLY.includes(type) && clean.length && dmPercent === null) {
    fail(400, `${RATION_LABELS[type]} için uzmanınızın belirttiği günlük kuru madde oranını girin`);
  }

  db.transaction(() => {
    db.prepare('DELETE FROM feed_ingredients WHERE ration_type = ?').run(type);
    db.prepare('DELETE FROM feed_rations WHERE ration_type = ?').run(type);
    const ins = db.prepare(
      `INSERT INTO feed_ingredients (ration_type, name, dry_matter_percent, ration_percent, sort_order)
       VALUES (?, ?, ?, ?, ?)`
    );
    clean.forEach((i, idx) => ins.run(type, i.name, i.dm, i.share, idx));
    if (dmPercent !== null) {
      db.prepare('INSERT INTO feed_rations (ration_type, dm_percent) VALUES (?, ?)').run(type, dmPercent);
    }
  })();

  res.json(getRation(type));
}));

// Tek hayvan için günlük yem planı
router.get('/cow/:id', handle((req, res) => {
  const cow = requireInHerd(db.prepare('SELECT * FROM cows WHERE id = ?').get(req.params.id));
  res.json({ gender: cow.gender, ...feedForCow(cow) });
}));

// Sürü geneli: her hayvan için kendi rasyonuyla plan + besin bazında günlük toplam
router.get('/plan', handle((req, res) => {
  const rations = getRations();
  const cows = db.prepare('SELECT * FROM cows WHERE exit_type IS NULL ORDER BY tag_number').all();

  // Aynı besin birden çok rasyonda olabilir; toplam, besin adına göre tutulur
  const totals = new Map(rations.lactating.ingredients.map((i) => [i.name, { dm_kg: 0, fresh_kg: 0 }]));
  const rows = cows.map((cow) => {
    const feed = feedForCow(cow, rations);
    for (const it of feed.plan ? feed.plan.items : []) {
      const total = totals.get(it.name) || { dm_kg: 0, fresh_kg: 0 };
      total.dm_kg += it.dm_kg;
      total.fresh_kg += it.fresh_kg;
      totals.set(it.name, total);
    }
    return { id: cow.id, tag_number: cow.tag_number, name: cow.name, ...feed };
  });

  const round1 = (n) => Math.round(n * 10) / 10;
  res.json({
    cows: rows,
    totals: [...totals].map(([name, t]) => ({ name, dm_kg: round1(t.dm_kg), fresh_kg: round1(t.fresh_kg) })),
  });
}));

module.exports = router;
