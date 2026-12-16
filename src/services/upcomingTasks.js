// Yaklaşan görevler. Kayıtlardan her istekte yeniden hesaplanır, ayrıca saklanmaz;
// böylece tarih veya sonuç değişince uyarı kendiliğinden güncellenir. Tarihi geçenler de listede kalır.
const db = require('../db');
const { today, daysUntil } = require('../utils/dates');

const DRY_OFF_DAYS = 60;
const PRE_CALVING_VACCINE_DAYS = 30;
const VACCINE_DAYS = 5;
const REMINDER_DAYS = 5; // kilo kontrolü ve doğum

/** on: görevlerin hangi güne göre hesaplanacağı (varsayılan bugün; raporlarda raporun günü) */
function getUpcomingTasks(on = today()) {
  const tasks = [];
  const add = (row, type, title, message, dueDate, daysLeft) =>
    tasks.push({
      type,
      title,
      message,
      cow_id: row.cow_id,
      tag_number: row.tag_number,
      name: row.name,
      due_date: dueDate,
      days_left: daysLeft,
    });

  const pregnancies = db
    .prepare(
      `SELECT r.cow_id, r.expected_calving_date AS due, c.tag_number, c.name
       FROM reproduction_records r JOIN cows c ON c.id = r.cow_id
       WHERE r.is_pregnant = 1 AND r.actual_calving_date IS NULL AND c.exit_type IS NULL`
    )
    .all();
  for (const p of pregnancies) {
    const left = daysUntil(p.due, on);
    if (left <= DRY_OFF_DAYS) {
      add(p, 'kuruya_cekilme', 'Kuruya Çekilme', 'Kuruya çekilme ve anyonik beslenmeye geçiş zamanı', p.due, left);
    }
    if (left <= PRE_CALVING_VACCINE_DAYS) {
      add(p, 'dogum_oncesi_asi', 'Doğum Öncesi Aşı', 'Doğum öncesi aşıların yapılma zamanı', p.due, left);
    }
    if (left <= REMINDER_DAYS) {
      add(p, 'dogum', 'Yaklaşan Doğum', 'Doğum hazırlığını yapın ve ineği takip edin', p.due, left);
    }
  }

  const vaccines = db
    .prepare(
      `SELECT v.cow_id, v.vaccine_name, v.next_due_date AS due, c.tag_number, c.name
       FROM vaccinations v JOIN cows c ON c.id = v.cow_id
       WHERE v.next_due_date IS NOT NULL AND c.exit_type IS NULL`
    )
    .all();
  for (const v of vaccines) {
    const left = daysUntil(v.due, on);
    if (left <= VACCINE_DAYS) add(v, 'yaklasan_asi', 'Yaklaşan Aşı', v.vaccine_name, v.due, left);
  }

  const weighings = db
    .prepare(
      `SELECT w.cow_id, w.next_date AS due, c.tag_number, c.name
       FROM weight_plans w JOIN cows c ON c.id = w.cow_id
       WHERE c.exit_type IS NULL`
    )
    .all();
  for (const w of weighings) {
    const left = daysUntil(w.due, on);
    if (left <= REMINDER_DAYS) add(w, 'kilo_kontrolu', 'Kilo Kontrolü', 'Hayvanı tartıp kilosunu girin', w.due, left);
  }

  return tasks.sort((a, b) => a.days_left - b.days_left);
}

module.exports = { getUpcomingTasks };
