// Okunmamış uyarılar: hayvan başına özet ve aynı gün sürünün önemli bir kısmında çıkan (sürü geneli) uyarılar.
// Gruplar her istekte uyarılardan hesaplanır; hayvanın kendi uyarısı silinmez.
const db = require('../db');

// Aynı gün ve türde: en az bu kadar hayvan VE ölçülen hayvanların en az bu oranı
const HERD_MIN_ANIMALS = 5;
const HERD_MIN_SHARE = 0.2;

const MEASURED = {
  activity: 'lying_hours IS NOT NULL OR feeding_hours IS NOT NULL',
  drinking: 'drinking_minutes IS NOT NULL',
  milk_drop: 'milk_liters IS NOT NULL',
};

const keyOf = (a) => `${a.record_date}|${a.alert_type}`;

/** Sürüdeki hayvanların okunmamış uyarıları; herd_wide: sürü geneli bir sorunun parçası mı */
function listOpen(cowId = null) {
  const alerts = db
    .prepare(
      `SELECT a.*, c.tag_number, c.name FROM alerts a JOIN cows c ON c.id = a.cow_id
       WHERE a.is_read = 0 AND c.exit_type IS NULL
         AND (c.gender IS NOT 'male' OR a.alert_type IN ('activity', 'drinking'))
         AND (@cowId IS NULL OR a.cow_id = @cowId)
       ORDER BY a.record_date DESC, a.id DESC`
    )
    .all({ cowId });
  const events = findHerdEvents(alerts);
  return alerts.map((a) => ({ ...a, herd_wide: a.cause !== 'heat' && events.has(keyOf(a)) }));
}

// Okunmuş uyarılar da sayılır: birkaçı kapatılınca grup dağılmasın. Kızgınlık hayvana özeldir, sayılmaz.
function findHerdEvents(alerts) {
  const events = new Map();
  for (const type of Object.keys(MEASURED)) {
    const affected = db.prepare(
      `SELECT COUNT(DISTINCT cow_id) AS n FROM alerts
       WHERE record_date = ? AND alert_type = ? AND cause IS NOT 'heat'`
    );
    const measured = db.prepare(`SELECT COUNT(*) AS n FROM daily_records WHERE record_date = ? AND (${MEASURED[type]})`);
    for (const date of new Set(alerts.filter((a) => a.alert_type === type).map((a) => a.record_date))) {
      const n = affected.get(date, type).n;
      if (n < HERD_MIN_ANIMALS) continue;
      const total = measured.get(date).n;
      if (n >= total * HERD_MIN_SHARE) events.set(`${date}|${type}`, { affected: n, measured: total });
    }
  }
  return events;
}

/** Hayvan başına okunmamış uyarı sayıları: önemli, takip ve sürü geneli */
function summarize(alerts) {
  const count = (test) => alerts.filter(test).length;
  return {
    important: count((a) => !a.herd_wide && a.priority === 'high'),
    watch: count((a) => !a.herd_wide && a.priority === 'watch'),
    herd: count((a) => a.herd_wide),
  };
}

function groupByCow(alerts) {
  const groups = new Map();
  for (const a of alerts) {
    if (!groups.has(a.cow_id)) groups.set(a.cow_id, []);
    groups.get(a.cow_id).push(a);
  }
  return groups;
}

/** Uyarı bölümü: sürü geneli gruplar ve uyarısı olan her hayvan için bir kutu (içerik kutu açılınca istenir) */
function getOverview() {
  const open = listOpen();
  const herdAlerts = open.filter((a) => a.herd_wide);
  const events = findHerdEvents(herdAlerts);
  const herd = [...events].map(([key, event]) => {
    const alerts = herdAlerts.filter((a) => keyOf(a) === key);
    return {
      record_date: alerts[0].record_date,
      alert_type: alerts[0].alert_type,
      ...event,
      ids: alerts.map((a) => a.id),
      animals: alerts.map(({ cow_id, tag_number, name }) => ({ cow_id, tag_number, name })),
    };
  }).sort((a, b) => b.record_date.localeCompare(a.record_date));

  const animals = [...groupByCow(open.filter((a) => !a.herd_wide)).values()].map((alerts) => {
    const { important, watch } = summarize(alerts);
    const { cow_id, tag_number, name, record_date } = alerts[0];
    return { cow_id, tag_number, name, last_date: record_date, important, watch };
  });
  // Önemli uyarısı olanlar önce
  animals.sort((a, b) => (b.important > 0) - (a.important > 0) || b.last_date.localeCompare(a.last_date));
  return { herd, animals };
}

/** Hayvan listesi için: inek id → uyarı sayıları */
const countsByCow = () => new Map([...groupByCow(listOpen())].map(([id, alerts]) => [id, summarize(alerts)]));

function markRead(ids) {
  const update = db.prepare('UPDATE alerts SET is_read = 1 WHERE id = ?');
  db.transaction(() => ids.forEach((id) => update.run(id)))();
}

module.exports = { listOpen, getOverview, countsByCow, markRead };
