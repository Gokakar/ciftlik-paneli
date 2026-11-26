// İnek profilleri, sağlık kayıtları ve uyarılarla ilgili API uçları.
const express = require('express');
const db = require('../db');
const { BREED_GROUPS, GENDERS, breedType } = require('../breeds');

const router = express.Router();

// Irk ve cinsiyet seçenekleri (form açılır listeleri için)
router.get('/options', (req, res) => {
  res.json({ breedGroups: BREED_GROUPS, genders: GENDERS });
});

// Irk/cinsiyet doğrulaması — hata mesajı döner, sorun yoksa null
function validateChoices(breed, gender) {
  if (breed && !breedType(breed)) return 'Geçersiz ırk seçimi';
  if (gender && !GENDERS.some((g) => g.value === gender)) return 'Geçersiz cinsiyet seçimi';
  return null;
}

// Yanıtlara ırkın verim tipini ekle
const withType = (c) => c && { ...c, breed_type: breedType(c.breed) };

// Tüm inekleri özet bilgilerle listele (son süt verimi + açık uyarı sayısı dahil)
router.get('/', (req, res) => {
  const cows = db
    .prepare(
      `SELECT c.*,
        (SELECT milk_liters FROM daily_records d
           WHERE d.cow_id = c.id ORDER BY d.record_date DESC LIMIT 1) AS last_milk,
        (SELECT record_date FROM daily_records d
           WHERE d.cow_id = c.id ORDER BY d.record_date DESC LIMIT 1) AS last_record_date,
        (SELECT COUNT(*) FROM alerts a
           WHERE a.cow_id = c.id AND a.is_read = 0) AS open_alerts
       FROM cows c
       ORDER BY c.created_at DESC`
    )
    .all();
  res.json(cows.map(withType));
});

// Tek inek profili: temel bilgi + günlük kayıtlar + sağlık geçmişi + uyarılar
router.get('/:id', (req, res) => {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const records = db
    .prepare(
      'SELECT * FROM daily_records WHERE cow_id = ? ORDER BY record_date ASC'
    )
    .all(cow.id);
  const health = db
    .prepare('SELECT * FROM health_events WHERE cow_id = ? ORDER BY event_date DESC')
    .all(cow.id);
  const alerts = db
    .prepare('SELECT * FROM alerts WHERE cow_id = ? ORDER BY created_at DESC')
    .all(cow.id);

  res.json({ ...withType(cow), records, health, alerts });
});

// Yeni inek profili oluştur
router.post('/', (req, res) => {
  const { tag_number, name, breed, gender, birth_date, current_weight, health_status, notes } =
    req.body;
  if (!tag_number) return res.status(400).json({ error: 'Küpe numarası zorunludur' });
  if (!gender) return res.status(400).json({ error: 'Cinsiyet seçilmelidir' });
  const invalid = validateChoices(breed, gender);
  if (invalid) return res.status(400).json({ error: invalid });

  try {
    const info = db
      .prepare(
        `INSERT INTO cows (tag_number, name, breed, gender, birth_date, current_weight, health_status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tag_number,
        name || null,
        breed || null,
        gender,
        birth_date || null,
        current_weight ? Number(current_weight) : null,
        health_status || 'saglikli',
        notes || null
      );
    res.status(201).json(withType(db.prepare('SELECT * FROM cows WHERE id = ?').get(info.lastInsertRowid)));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Bu küpe numarası zaten kayıtlı' });
    }
    res.status(500).json({ error: err.message });
  }
});

// İnek profilini güncelle (kilo, sağlık durumu vb.)
router.put('/:id', (req, res) => {
  const cow = db.prepare('SELECT * FROM cows WHERE id = ?').get(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const { name, breed, gender, birth_date, current_weight, health_status, notes } = req.body;
  const invalid = validateChoices(breed, gender);
  if (invalid) return res.status(400).json({ error: invalid });
  db.prepare(
    `UPDATE cows SET name = ?, breed = ?, gender = ?, birth_date = ?, current_weight = ?, health_status = ?, notes = ?
     WHERE id = ?`
  ).run(
    name ?? cow.name,
    breed ?? cow.breed,
    gender ?? cow.gender,
    birth_date ?? cow.birth_date,
    current_weight != null ? Number(current_weight) : cow.current_weight,
    health_status ?? cow.health_status,
    notes ?? cow.notes,
    cow.id
  );
  res.json(withType(db.prepare('SELECT * FROM cows WHERE id = ?').get(cow.id)));
});

router.delete('/:id', (req, res) => {
  db.prepare('DELETE FROM cows WHERE id = ?').run(req.params.id);
  res.status(204).end();
});

// Sağlık kaydı ekle (hastalık / tedavi)
router.post('/:id/health', (req, res) => {
  const cow = db.prepare('SELECT id FROM cows WHERE id = ?').get(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const { event_date, diagnosis, treatment, is_resolved } = req.body;
  if (!diagnosis) return res.status(400).json({ error: 'Teşhis alanı zorunludur' });

  const info = db
    .prepare(
      `INSERT INTO health_events (cow_id, event_date, diagnosis, treatment, is_resolved)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      cow.id,
      event_date || new Date().toISOString().slice(0, 10),
      diagnosis,
      treatment || null,
      is_resolved ? 1 : 0
    );
  res.status(201).json(db.prepare('SELECT * FROM health_events WHERE id = ?').get(info.lastInsertRowid));
});

module.exports = router;
