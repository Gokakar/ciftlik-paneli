// Periyodik aşı takibi. Her inek + aşı için tek satır tutulur: son yapılan ve sıradaki tarih.
const db = require('../db');
const { requireInHerd } = require('./animalStatus');
const { isValidDate, requirePastDate } = require('../utils/dates');
const { fail } = require('../utils/http');

const getOne = (id) => db.prepare('SELECT * FROM vaccinations WHERE id = ?').get(id);
const requireCow = (id) => requireInHerd(db.prepare('SELECT * FROM cows WHERE id = ?').get(id));
const normalize = (s) => s.trim().toLocaleLowerCase('tr');

function listForCow(cowId) {
  return db
    .prepare('SELECT * FROM vaccinations WHERE cow_id = ? ORDER BY next_due_date IS NULL, next_due_date')
    .all(cowId);
}

function parseDates(body) {
  const last = body.last_administered_date || null;
  const next = body.next_due_date || null;
  if (last) requirePastDate(last, 'Son aşı tarihi');
  if (next && !isValidDate(next)) fail(400, 'Sonraki aşı tarihi geçersiz (YYYY-AA-GG)');
  if (last && next && next <= last) fail(400, 'Sonraki aşı tarihi son aşıdan sonra olmalı');
  return { last, next };
}

function createVaccination(body) {
  const cow = requireCow(Number(body.cow_id));
  const name = typeof body.vaccine_name === 'string' ? body.vaccine_name.trim() : '';
  if (!name) fail(400, 'Aşı adı zorunludur');
  const { last, next } = parseDates(body);
  if (!last && !next) fail(400, 'Son aşı veya sonraki aşı tarihinden en az biri girilmelidir');
  if (listForCow(cow.id).some((v) => normalize(v.vaccine_name) === normalize(name))) {
    fail(409, 'Bu aşı zaten takipte. Listedeki "Yapıldı" ile güncelleyin');
  }
  const info = db
    .prepare(
      `INSERT INTO vaccinations (cow_id, vaccine_name, last_administered_date, next_due_date)
       VALUES (?, ?, ?, ?)`
    )
    .run(cow.id, name, last, next);
  return getOne(info.lastInsertRowid);
}

// Aşı yapıldı: son tarihi ve (varsa) sıradaki tarihi yeniler
function markAdministered(id, body) {
  const rec = getOne(id);
  if (!rec) fail(404, 'Aşı kaydı bulunamadı');
  requireCow(rec.cow_id);
  const { last, next } = parseDates(body);
  if (!last) fail(400, 'Aşının yapıldığı tarih zorunludur');
  db.prepare('UPDATE vaccinations SET last_administered_date = ?, next_due_date = ? WHERE id = ?').run(
    last,
    next,
    rec.id
  );
  return getOne(rec.id);
}

module.exports = { listForCow, createVaccination, markAdministered };
