// Bildirimler: kilo kontrolü ve doğum için 5 gün kala, 1 gün kala ve o gün.
// Bildirimler güncel görevlerden türetilir; veritabanında yalnızca "okundu" bilgisi durur.
// Böylece tarih değişince veya iş tamamlanınca eski bildirim kendiliğinden kalkar.
const db = require('../db');
const { getUpcomingTasks } = require('./upcomingTasks');

// Yeni bir görev türüne bildirim eklemek için buraya yazmak yeterlidir
const NOTIFY_TYPES = ['kilo_kontrolu', 'dogum'];
const FIRST_REMINDER_DAYS = 5;

// Her aşama ayrı bildirimdir. 5. gün kaçırıldıysa ilk hatırlatma 4., 3. veya 2. günde gösterilir.
function stageFor(daysLeft) {
  if (daysLeft === 0) return 0;
  if (daysLeft === 1) return 1;
  return daysLeft > 1 && daysLeft <= FIRST_REMINDER_DAYS ? FIRST_REMINDER_DAYS : null;
}

function getCurrent() {
  return getUpcomingTasks()
    .filter((t) => NOTIFY_TYPES.includes(t.type))
    .map((t) => ({ ...t, stage: stageFor(t.days_left) }))
    .filter((t) => t.stage !== null)
    .map((t) => ({ ...t, key: `${t.type}:${t.cow_id}:${t.due_date}:${t.stage}` }));
}

function getUnread() {
  const isRead = db.prepare('SELECT 1 FROM notification_reads WHERE key = ?');
  return getCurrent().filter((n) => !isRead.get(n.key));
}

// Yalnızca şu an geçerli bildirimler okundu yapılabilir; gelecek aşamalar etkilenmez
function markRead(keys) {
  const requested = new Set(Array.isArray(keys) ? keys : []);
  const insert = db.prepare('INSERT OR IGNORE INTO notification_reads (key) VALUES (?)');
  db.transaction(() => {
    for (const n of getCurrent()) if (requested.has(n.key)) insert.run(n.key);
  })();
  return getUnread();
}

module.exports = { getUnread, markRead };
