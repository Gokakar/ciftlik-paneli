// İnek profilleri, sağlık kayıtları ve uyarılarla ilgili API uçları.
const express = require('express');
const db = require('../db');
const { BREED_GROUPS, GENDERS, breedType } = require('../breeds');
const { getMilkWithdrawal, getMeatWithdrawal, parseWithdrawal } = require('../services/milkWithdrawal');
const { getColostrum, lastCalving } = require('../services/calving');
const openAlerts = require('../services/openAlerts');
const reproduction = require('../services/reproduction');
const vaccinations = require('../services/vaccinations');
const weights = require('../services/weights');
const bodyComposition = require('../services/bodyComposition');
const { STATUSES, EXIT_TYPES, resolveStatus, withStatus, requireInHerd } = require('../services/animalStatus');
const { createAnimal, updateMother, validateChoices } = require('../services/animals');
const { getAnimal, parseParent, parseBreedPurity, checkFamily, withCodes, getPedigree, BREED_PURITIES } = require('../services/pedigree');
const { recordExit, undoExit } = require('../services/herdExit');
const { getLactation, parseLactationInput } = require('../services/lactation');
const { today, isValidDate, requirePastDate } = require('../utils/dates');
const { fail, handle, isEmpty } = require('../utils/http');

const router = express.Router();

// Irk, cinsiyet ve durum seçenekleri (form açılır listeleri için)
router.get('/options', (req, res) => {
  res.json({ breedGroups: BREED_GROUPS, genders: GENDERS, statuses: STATUSES, exitTypes: EXIT_TYPES, breedPurities: BREED_PURITIES });
});

// Yanıtlara ırkın verim tipini, yaşı, güncel durumu, anne küpesini ve baba kodunu ekle
const withType = (c) => ({ ...withCodes(withStatus(c)), breed_type: breedType(c.breed) });

// Erkeklerde süt bilgisi ve süt uyarısı gösterilmez (cinsiyet sonradan düzeltilmiş olabilir)
const withoutMilk = (c) => (c.gender === 'male' ? { ...c, last_milk: null } : c);

// Varsayılan liste yalnızca sürüdekilerdir; ?scope=left ayrılanlar, ?scope=all hepsi
const SCOPES = { herd: 'WHERE c.exit_type IS NULL', left: 'WHERE c.exit_type IS NOT NULL', all: '' };

// Hayvanları özet bilgilerle listele (son süt verimi + açık uyarı sayısı dahil)
router.get('/', handle((req, res) => {
  const scope = req.query.scope || 'herd';
  if (!Object.hasOwn(SCOPES, scope)) fail(400, 'Geçersiz liste türü');
  const cows = db
    .prepare(
      `SELECT c.*,
        (SELECT milk_liters FROM daily_records d
           WHERE d.cow_id = c.id AND d.milk_liters IS NOT NULL ORDER BY d.record_date DESC LIMIT 1) AS last_milk,
        (SELECT record_date FROM daily_records d
           WHERE d.cow_id = c.id ORDER BY d.record_date DESC LIMIT 1) AS last_record_date
       FROM cows c ${SCOPES[scope]}
       ORDER BY c.exit_date DESC, c.created_at DESC`
    )
    .all();
  // open_alerts yalnızca hayvana özel önemli uyarılardır; takip ve sürü geneli uyarılar ayrı gösterilir
  const counts = openAlerts.countsByCow();
  const withAlerts = (c) => ({ ...c, open_alerts: counts.has(c.id) ? counts.get(c.id).important : 0 });
  res.json(cows.map(withType).map(withoutMilk).map(withAlerts));
}));

// Pedigri: 3 kuşak geriye anne-baba ağacı ve annenin ortalama süt verimi
router.get('/:id/pedigree', handle((req, res) => {
  res.json(getPedigree(req.params.id));
}));

// Tek inek profili: temel bilgi + günlük kayıtlar + sağlık geçmişi + uyarılar
router.get('/:id', (req, res) => {
  const cow = getAnimal(req.params.id);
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

  const herdWide = new Set(openAlerts.listOpen(cow.id).filter((a) => a.herd_wide).map((a) => a.id));
  const visibleAlerts = cow.gender === 'male' ? alerts.filter((a) => ['activity', 'drinking'].includes(a.alert_type)) : alerts;

  res.json({
    ...withType(cow),
    records: cow.gender === 'male' ? records.map((r) => ({ ...r, milk_liters: null })) : records,
    health,
    alerts: visibleAlerts.map((a) => ({ ...a, herd_wide: herdWide.has(a.id) })),
    withdrawal: cow.gender === 'male' ? getMeatWithdrawal(cow.id) : getMilkWithdrawal(cow.id),
    meat_withdrawal: getMeatWithdrawal(cow.id),
    colostrum: cow.gender === 'male' ? null : getColostrum(cow.id),
    lactation: getLactation(cow),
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
  res.status(201).json(withType(createAnimal(req.body)));
}));

// İnek profilini güncelle (kilo, sağlık durumu vb.)
router.put('/:id', handle((req, res) => {
  const cow = getAnimal(req.params.id);
  if (!cow) return res.status(404).json({ error: 'İnek bulunamadı' });

  const { name, breed, gender, birth_date, current_weight, health_status, notes } = req.body;
  // Listeden önce serbest yazılmış eski ırk adı değiştirilmediyse olduğu gibi kalabilir
  validateChoices(breed === cow.breed ? null : breed, gender);
  if (gender === '') return res.status(400).json({ error: 'Cinsiyet seçilmelidir' });
  if (gender === 'male' && cow.gender !== 'male' && reproduction.listForCow(cow.id).length) {
    return res.status(409).json({ error: 'Tohumlama kaydı olan hayvan erkek yapılamaz' });
  }
  // Süt arınma tarihi kesim için geçerli olmayabilir
  if (gender === 'male' && cow.gender !== 'male' && (getMilkWithdrawal(cow.id) || getMeatWithdrawal(cow.id))) {
    return res.status(409).json({ error: 'Arınma süresi devam ederken hayvan erkek yapılamaz' });
  }
  // Gönderilmeyen alan korunur, boş gönderilen alan temizlenir
  const pick = (value, old) => (value === undefined ? old : value || null);
  const next = {
    ...cow,
    breed: pick(breed, cow.breed),
    gender: gender ?? cow.gender,
    birth_date: pick(birth_date, cow.birth_date),
  };
  if (next.birth_date && next.birth_date !== cow.birth_date) requirePastDate(next.birth_date, 'Doğum tarihi');
  if (next.birth_date && cow.exit_date && next.birth_date > cow.exit_date) {
    fail(400, 'Doğum tarihi sürüden ayrılma tarihinden sonra olamaz');
  }
  Object.assign(next, parseParent(req.body, 'mother', cow), parseParent(req.body, 'father', cow));
  checkFamily(next);
  next.breed_purity = parseBreedPurity(req.body.breed_purity, cow.breed_purity);
  next.status = resolveStatus(next, req.body.status);
  // Doğurmuş veya sağılmış hayvan düve olamaz; yaşa göre düveye dönmüşse durum boş bırakılır
  if (next.status === 'heifer' && (lastCalving(cow.id) || hasMilkRecords(cow.id))) {
    if (req.body.status === 'heifer') fail(409, 'Doğum veya süt kaydı olan hayvan düve yapılamaz');
    next.status = null;
  }
  if (next.status === 'calf' && withStatus(cow).status !== 'calf' && hasAdultRecords(cow.id)) {
    fail(409, 'Süt veya tohumlama kaydı olan hayvan buzağı yapılamaz. Doğum tarihini ve durumu kontrol edin');
  }
  // Elle girilen laktasyon bilgisi; erkeğe çevrilen hayvanda temizlenir
  Object.assign(next, parseLactationInput(req.body, next, cow.id));
  if (next.gender === 'male') Object.assign(next, { last_calving_date: null, lactation_number: 0 });
  if (!isEmpty(current_weight)) {
    requireInHerd(cow);
    next.current_weight = weights.parseWeight(current_weight);
    weights.confirmChange(cow, cow.current_weight, next.current_weight, req.body.forceSave);
  }

  db.prepare(
    `UPDATE cows SET name = ?, breed = ?, gender = ?, birth_date = ?, status = ?, current_weight = ?, health_status = ?, notes = ?,
       mother_id = ?, mother_name = ?, father_id = ?, father_name = ?, last_calving_date = ?, lactation_number = ?,
       breed_purity = ?
     WHERE id = ?`
  ).run(
    pick(name, cow.name),
    next.breed,
    next.gender,
    next.birth_date,
    next.status,
    next.current_weight,
    health_status ?? cow.health_status,
    notes ?? cow.notes,
    next.mother_id,
    next.mother_name,
    next.father_id,
    next.father_name,
    next.last_calving_date,
    next.lactation_number,
    next.breed_purity,
    cow.id
  );
  if (next.breed !== cow.breed) reproduction.refreshDueDates(cow.id);
  if (next.mother_id !== cow.mother_id) updateMother(next);
  res.json(withType(getAnimal(cow.id)));
}));

const hasMilkRecords = (cowId) =>
  !!db.prepare('SELECT 1 FROM daily_records WHERE cow_id = ? AND milk_liters IS NOT NULL').get(cowId);
const hasAdultRecords = (cowId) => reproduction.listForCow(cowId).length > 0 || hasMilkRecords(cowId);

// Doğum Gerçekleşti: { calving_date, calves?, sire_id?, sire_name? }. Gebelik kaydı varsa doğum ona da işlenir.
router.post('/:id/calving', handle((req, res) => {
  const result = reproduction.recordCalvingForCow(req.params.id, req.body);
  const cow = getAnimal(req.params.id);
  res.status(201).json({ ...result, cow: { ...withType(cow), lactation: getLactation(cow) } });
}));

// Sürüden çıkar (satıldı / öldü / kesildi). Bütün kayıtlar saklanır.
router.put('/:id/exit', handle((req, res) => {
  res.json(withType(recordExit(req.params.id, req.body)));
}));

// Yanlışlıkla çıkarılan hayvanı sürüye geri al
router.delete('/:id/exit', handle((req, res) => {
  res.json(withType(undoExit(req.params.id)));
}));

// Silme kapalıdır: geçmiş, istatistikler ve soy ağacı bozulmasın
router.delete('/:id', handle(() => {
  fail(405, 'Hayvan kayıtları silinmez. Satılan, ölen veya kesilen hayvanı "Sürüden Çıkar" ile işaretleyin');
}));

// Sağlık kaydı ekle (hastalık / tedavi)
router.post('/:id/health', handle((req, res) => {
  const cow = requireInHerd(getAnimal(req.params.id));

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
