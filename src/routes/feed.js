// Yem rasyonu uçları: karışım bileşenleri + inek başı / sürü geneli yem planı.
const express = require('express');
const db = require('../db');
const { planForCow, getIngredients, DM_MIN_PERCENT, DM_MAX_PERCENT } = require('../services/feedCalc');

const router = express.Router();

// Rasyon bileşenlerini listele
router.get('/ingredients', (req, res) => {
  res.json({ ingredients: getIngredients(), dm_min_percent: DM_MIN_PERCENT, dm_max_percent: DM_MAX_PERCENT });
});

// Rasyonu tümüyle kaydet (liste olarak gönderilir, eskisinin yerine geçer)
router.put('/ingredients', (req, res) => {
  const list = Array.isArray(req.body.ingredients) ? req.body.ingredients : null;
  if (!list || !list.length) return res.status(400).json({ error: 'En az bir besin girilmelidir' });

  const clean = [];
  for (const [idx, i] of list.entries()) {
    const name = String(i.name || '').trim();
    const dm = Number(i.dry_matter_percent);
    const share = Number(i.ration_percent);
    if (!name) return res.status(400).json({ error: `${idx + 1}. satırda besin adı boş` });
    if (!(dm > 0 && dm <= 100)) return res.status(400).json({ error: `${name}: kuru madde oranı 1–100 arası olmalı` });
    if (!(share >= 0 && share <= 100)) return res.status(400).json({ error: `${name}: karışım payı 0–100 arası olmalı` });
    clean.push({ name, dm, share, sort: idx });
  }

  const total = clean.reduce((s, i) => s + i.share, 0);
  if (Math.abs(total - 100) > 0.5) {
    return res.status(400).json({ error: `Karışım payları toplamı %100 olmalı (şu an %${Math.round(total * 10) / 10})` });
  }

  db.transaction(() => {
    db.prepare('DELETE FROM feed_ingredients').run();
    const ins = db.prepare(
      'INSERT INTO feed_ingredients (name, dry_matter_percent, ration_percent, sort_order) VALUES (?, ?, ?, ?)'
    );
    for (const i of clean) ins.run(i.name, i.dm, i.share, i.sort);
  })();

  res.json({ ingredients: getIngredients() });
});

// Tek inek için günlük yem planı
router.get('/cow/:id', (req, res) => {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });
  res.json({ plan: planForCow(cow) });
});

// Sürü geneli: her inek için plan + besin bazında günlük toplam
router.get('/plan', (req, res) => {
  const ingredients = getIngredients();
  const cows = db.prepare('SELECT * FROM cows ORDER BY tag_number').all();
  const totals = Object.fromEntries(ingredients.map((i) => [i.id, { name: i.name, dm_kg: 0, fresh_kg: 0 }]));

  const rows = cows.map((cow) => {
    const plan = planForCow(cow, ingredients);
    if (plan) {
      for (const it of plan.items) {
        totals[it.id].dm_kg += it.dm_kg;
        totals[it.id].fresh_kg += it.fresh_kg;
      }
    }
    return { id: cow.id, tag_number: cow.tag_number, name: cow.name, plan };
  });

  const totalList = Object.values(totals).map((t) => ({
    name: t.name,
    dm_kg: Math.round(t.dm_kg * 10) / 10,
    fresh_kg: Math.round(t.fresh_kg * 10) / 10,
  }));

  res.json({ cows: rows, totals: totalList });
});

module.exports = router;
