const { fail } = require('./http');

// Tarih yardımcıları. Tüm tarihler YYYY-MM-DD metnidir.
// "Bugün" sunucunun YEREL saatine göredir (UTC kullanılırsa Türkiye'de 00:00–03:00 arası dünü gösterir).

const DAY_MS = 24 * 60 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Biçimi ve takvimde gerçekten var olduğunu denetler (ör. 2026-02-30 geçersiz)
function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);
}

// Verilen tarihe kalan gün (geçmişse negatif)
function daysUntil(date, from = today()) {
  return Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
}

// Gerçekleşmiş bir olayın tarihi: geçerli olmalı ve bugünden ileri olmamalı
function requirePastDate(date, label) {
  if (!isValidDate(date)) fail(400, `${label} geçersiz (YYYY-AA-GG)`);
  if (date > today()) fail(400, `${label} ileri bir tarih olamaz`);
  return date;
}

module.exports = { today, isValidDate, requirePastDate, addDays, daysUntil };
