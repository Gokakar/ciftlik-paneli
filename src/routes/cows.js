// İnek profilleri, sağlık kayıtları ve uyarılarla ilgili API uçları.
const express = require('express');
const db = require('../db');
const { BREED_GROUPS, GENDERS, breedType } = require('../breeds');
const { getActiveWithdrawal, parseWithdrawal } = require('../services/milkWithdrawal');
const reproduction = require('../services/reproduction');
const vaccinations = require('../services/vaccinations');
const weights = require('../services/weights');
const bodyComposition = require('../services/bodyComposition');
const { STATUSES, resolveStatus, withStatus } = require('../services/animalStatus');
const { today, isValidDate, requirePastDate } = require('../utils/dates');
const { fail, handle, isEmpty } = require('../utils/http');

const router = express.Router();

// Irk, cinsiyet ve durum seçenekleri (form açılır listeleri için)
router.get('/options', (req, res) => {
  res.json({ breedGroups: BREED_GROUPS, genders: GENDERS, statuses: STATUSES });
});

// Irk/cinsiyet doğrulaması — hata mesajı döner, sorun yoksa null
function validateChoices(breed, gender) {
  if (breed && !breedType(breed)) return 'Geçersiz ırk seçimi';
  if (gender && !GENDERS.some((g) => g.value === gender)) return 'Geçersiz cinsiyet seçimi';
  return null;
}

// Yanıtlara ırkın verim tipini, yaşı ve güncel durumu ekle
const withType = (c) => ({ ...withStatus(c), breed_type: breedType(c.breed) });
const getCow = (id) => db.prepare('SELECT * FROM cows WHERE id = ?').get(id);

// Erkeklerde süt bilgisi ve süt uyarısı gösterilmez (cinsiyet sonradan düzeltilmiş olabilir)
const withoutMilk = (c) => (c.gender === 'male' ? { ...c, last_milk: null } : c);

// Tüm inekleri özet bilgilerle listele (son süt verimi + açık uyarı sayısı dahil)
router.get('/', (req, res) => {
  const cows = db
    .prepare(
      `SELECT c.*,
        (SELECT milk_liters FROM daily_records d
           WHERE d.cow_id = c.id AND d.milk_liters IS NOT NULL ORDER BY d.record_date DESC LIMIT 1) AS last_milk,
        (SELECT record_date FROM daily_records d
           WHERE d.cow_id = c.id ORDER BY d.record_date DESC LIMIT 1) AS last_record_date,
        (SELECT COUNT(*) FROM alerts a
           WHERE a.cow_id = c.id AND a.is_read = 0
             AND (c.gender IS NOT 'male' OR a.alert_type = 'activity')) AS open_alerts
       FROM cows c
       ORDER BY c.created_at DESC`
    )
    .all();
  res.json(cows.map(withType).map(withoutMilk));
});

// Tek inek profili: temel bilgi + günlük kayıtlar + sağlık geçmişi + uyarılar
router.get('/:id', (req, res) => {
  const cow = getCow(req.params.id);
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

  res.json({
    ...withType(cow),
    records: cow.gender === 'male' ? records.map((r) => ({ ...r, milk_liters: null })) : records,
    health,
    alerts: cow.gender === 'male' ? alerts.filter((a) => a.alert_type === 'activity') : alerts,
    withdrawal: getActiveWithdrawal(cow.id),
    pregnancy: reproduction.getStatus(cow.id),
    reproduction: reproduction.listForCow(cow.id),
    vaccinations: vaccinations.listForCow(cow.id),
    weight_plan: weights.getPlan(cow.id),
    weight_history: weights.getHistory(cow.id),
    weight_gain: weights.getGain(cow.id),
    body_compositions: cow.gender === 'male' ? bodyComposition.listForCow(cow.id) : [],
  });
});

// Yeni inek profili oluştur
router.post('/', handle((req, res) => {
  const { tag_number, name, breed, gender, birth_date, current_weight, health_status, notes } =
    req.body;
  if (!tag_number) return res.status(400).json({ error: 'Küpe numarası zorunludur' });
  if (!gender) return res.status(400).json({ error: 'Cinsiyet seçilmelidir' });
  const invalid = validateChoices(breed, gender);
  if (invalid) return res.status(400).json({ error: invalid });
  const weight = isEmpty(current_weight) ? null : weights.parseWeight(current_weight);
  if (birth_date) requirePastDate(birth_date, 'Doğum tarihi');
  const status = resolveStatus({ gender, birth_date }, req.body.status);

  const create = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO cows (tag_number, name, breed, gender, birth_date, status, current_weight, health_status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tag_number,
        name || null,
        breed || null,
        gender,
        birth_date || null,
        status,
        weight,
        health_status || 'saglikli',
        notes || null
      );
    if (weight !== null) weights.addInitialWeight(info.lastInsertRowid, weight);
    return info.lastInsertRowid;
  });

  try {
    res.status(201).json(withType(getCow(create())));
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'Bu küpe numarası zaten kayıtlı' });
    }
    throw err;
  }
}));

// İnek profilini güncelle (kilo, sağlık durumu vb.)
router.put('/:id', handle((req, res) => {
  const cow = getCow(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const { name, breed, gender, birth_date, current_weight, health_status, notes } = req.body;
  // Listeden önce serbest yazılmış eski ırk adı değiştirilmediyse olduğu gibi kalabilir
  const invalid = validateChoices(breed === cow.breed ? null : breed, gender);
  if (invalid) return res.status(400).json({ error: invalid });
  if (gender === '') return res.status(400).json({ error: 'Cinsiyet seçilmelidir' });
  if (gender === 'male' && cow.gender !== 'male' && reproduction.listForCow(cow.id).length) {
    return res.status(409).json({ error: 'Tohumlama kaydı olan hayvan erkek yapılamaz' });
  }
  // Süt arınma tarihi kesim için geçerli olmayabilir
  if (gender === 'male' && cow.gender !== 'male' && getActiveWithdrawal(cow.id)) {
    return res.status(409).json({ error: 'Arınma süresi devam ederken hayvan erkek yapılamaz' });
  }
  // Gönderilmeyen alan korunur, boş gönderilen alan temizlenir
  const pick = (value, old) => (value === undefined ? old : value || null);
  const next = { ...cow, gender: gender ?? cow.gender, birth_date: pick(birth_date, cow.birth_date) };
  if (next.birth_date && next.birth_date !== cow.birth_date) requirePastDate(next.birth_date, 'Doğum tarihi');
  next.status = resolveStatus(next, req.body.status);
  if (next.status === 'calf' && withStatus(cow).status !== 'calf' && hasAdultRecords(cow.id)) {
    fail(409, 'Süt veya tohumlama kaydı olan hayvan buzağı yapılamaz. Doğum tarihini ve durumu kontrol edin');
  }
  if (!isEmpty(current_weight)) {
    next.current_weight = weights.parseWeight(current_weight);
    weights.confirmChange(cow.current_weight, next.current_weight, req.body.forceSave);
  }

  db.prepare(
    `UPDATE cows SET name = ?, breed = ?, gender = ?, birth_date = ?, status = ?, current_weight = ?, health_status = ?, notes = ?
     WHERE id = ?`
  ).run(
    pick(name, cow.name),
    pick(breed, cow.breed),
    next.gender,
    next.birth_date,
    next.status,
    next.current_weight,
    health_status ?? cow.health_status,
    notes ?? cow.notes,
    cow.id
  );
  res.json(withType(getCow(cow.id)));
}));

const hasAdultRecords = (cowId) =>
  reproduction.listForCow(cowId).length > 0 ||
  !!db.prepare('SELECT 1 FROM daily_records WHERE cow_id = ? AND milk_liters IS NOT NULL').get(cowId);

router.delete('/:id', (req, res) => {
  db.prepare('DELETE FROM cows WHERE id = ?').run(req.params.id);
  res.status(204).end();
});

// Sağlık kaydı ekle (hastalık / tedavi)
router.post('/:id/health', handle((req, res) => {
  const cow = db.prepare('SELECT id, gender FROM cows WHERE id = ?').get(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const { diagnosis, treatment, is_resolved } = req.body;
  if (!diagnosis) return res.status(400).json({ error: 'Teşhis alanı zorunludur' });
  const eventDate = req.body.event_date || today();
  if (!isValidDate(eventDate)) return res.status(400).json({ error: 'Kayıt tarihi geçersiz' });
  const withdrawal = parseWithdrawal(req.body, eventDate, cow.gender);

  const info = db
    .prepare(
      `INSERT INTO health_events
         (cow_id, event_date, diagnosis, treatment, is_resolved, is_antibiotic,
          milk_withdrawal_until, meat_withdrawal_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cow.id,
      eventDate,
      diagnosis,
      treatment || null,
      is_resolved ? 1 : 0,
      withdrawal.is_antibiotic,
      withdrawal.milk_withdrawal_until,
      withdrawal.meat_withdrawal_until
    );
  res.status(201).json(db.prepare('SELECT * FROM health_events WHERE id = ?').get(info.lastInsertRowid));
}));

module.exports = router;
