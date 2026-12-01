// Simülasyon motoru.
// Uygulamayı ayrı bir süreçte, geçici bir veritabanıyla çalıştırır ve yalnızca HTTP API'sini kullanır.
// Beklenen sonuçları src/ kodunu KULLANMADAN kendi defterinden hesaplar ve sistemle karşılaştırır.
// Hayvanların yaşamı yasam.js'te, kaynaklı oranlar model.js'tedir. Model yazılımı sınar, gerçek verim tahmini yapmaz.

const { fork } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { HERD } = require('./suru');
const { buildScenarios } = require('./senaryolar');
const life = require('./yasam');

const DAY_MS = 86400000;
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
const r1 = (n) => Math.round(n * 10) / 10;
const near = (a, b, tolerance) => typeof a === 'number' && Math.abs(a - b) <= tolerance + 1e-9;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Aynı tohum (seed) hep aynı simülasyonu üretir; bulunan hata tekrar denenebilir
function createRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Panelde girilmemişse kullanılan deneme rasyonları. Yalnızca hesabı sınar, BESLEME ÖNERİSİ DEĞİLDİR.
const TEST_RATIONS = {
  dry: {
    dm_percent: 2,
    ingredients: [
      { name: 'Kuru ot', dry_matter_percent: 88, ration_percent: 70 },
      { name: 'Mısır silajı', dry_matter_percent: 32, ration_percent: 30 },
    ],
  },
  fattening: {
    dm_percent: null,
    ingredients: [
      { name: 'Besi yemi', dry_matter_percent: 88, ration_percent: 50 },
      { name: 'Arpa', dry_matter_percent: 89, ration_percent: 20 },
      { name: 'Saman', dry_matter_percent: 90, ration_percent: 30 },
    ],
  },
};
const STATUS_OF_GROUP = { sagmal: 'lactating', kuru: 'dry', duve: null, besi: 'fattening', boga: 'fattening', buzagi: 'calf' };

class Simulation {
  constructor({ root, port, ration, otherRations = {}, startDate, seed = 1546, totalDays = 730 }) {
    Object.assign(this, { root, port, startDate, seed, totalDays });
    this.base = `http://127.0.0.1:${port}/api`;
    this.random = createRandom(seed);
    this.originalRation = ration;
    this.ration = ration; // sağmal rasyonu
    this.otherRations = { ...TEST_RATIONS, ...otherRations };

    this.day = 0;
    this.date = startDate;
    this.animals = [];
    this.weather = null; // olağandışı hava: { name, temp, milk, intake, lying, until }
    this.climate = null; // günlük iklim (yasam.js hesaplar)
    this.stats = life.createStats();
    this.weighings = { total: 0, confirmed: 0, calves: 0 };
    this.scenarios = buildScenarios(startDate, totalDays);
    this.feedProblem = null; // { intake, until }
    this.sensorOutage = null; // { until, missed: [{ date, rows }] }
    this.readNotices = new Set();
    this.noticeStages = {}; // "tür|hayvan|tarih" → görülen aşamalar

    this.checks = {}; // kategori → { ok, fail }
    this.failures = [];
    this.observations = new Map();
    this.events = [];
    this.series = [];
    this.manual = [];
    this.feedTotals = new Map();
    this.totals = { milk: 0, tank: 0, diverted: 0, feedGiven: 0, feedEaten: 0, alerts: 0, behavior: 0, requests: 0, restarts: 0 };
  }

  // ---- Altyapı ----
  async start() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ciftlik-simulasyon-'));
    this.dbPath = path.join(this.dir, 'sanal.db');
    await this.startServer();
    this.config = (await this.call('GET', '/config')).b;
    await this.setup();
  }

  async startServer() {
    this.server = fork(path.join(this.root, 'src', 'server.js'), [], {
      cwd: this.root,
      execArgv: ['-r', path.join(__dirname, 'saat.js')],
      // Boş anahtar: simülasyon ücretli yapay zeka isteği göndermez
      env: { ...process.env, DB_PATH: this.dbPath, PORT: String(this.port), SIM_DATE: this.date, ANTHROPIC_API_KEY: '' },
      silent: true,
    });
    this.serverErrors = '';
    this.server.stdout.resume();
    this.server.stderr.on('data', (d) => { this.serverErrors = (this.serverErrors + d).slice(-4000); });
    for (let i = 0; i < 100; i++) {
      if (this.server.exitCode !== null) break;
      try {
        if ((await fetch(this.base + '/config')).ok) return;
      } catch { /* henüz açılmadı */ }
      await sleep(100);
    }
    throw new Error('Sanal sunucu açılamadı: ' + this.serverErrors);
  }

  // Elektrik kesintisi gibi: düzgün kapanma fırsatı vermeden sonlandırır
  async killServer() {
    const exited = new Promise((resolve) => this.server.once('exit', resolve));
    this.server.kill('SIGKILL');
    await exited;
  }

  async stop() {
    if (this.server && this.server.exitCode === null && this.server.signalCode === null) await this.killServer();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  setClock(date) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Sanal saat yanıt vermedi')), 5000);
      this.server.once('message', () => { clearTimeout(timer); resolve(); });
      this.server.send({ day: date });
    });
  }

  async call(method, url, body) {
    this.totals.requests++;
    const res = await fetch(this.base + url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    if (res.status >= 500) this.check('Sunucu hatası yok', false, `${method} ${url} → ${res.status}`);
    return { s: res.status, b: parsed };
  }

  // Başarılı olması gereken istek
  async must(method, url, body) {
    const res = await this.call(method, url, body);
    const ok = res.s >= 200 && res.s < 300;
    this.check('Geçerli işlemler kabul edilir', ok, `${method} ${url} → ${res.s} ${JSON.stringify(res.b).slice(0, 150)}`);
    if (!ok) throw new Error(`Beklenmeyen ret: ${method} ${url} → ${res.s}`);
    return res.b;
  }

  // Reddedilmesi gereken istek
  async mustReject(status, method, url, body, label) {
    const res = await this.call(method, url, body);
    return this.check('Hatalı işlemler reddedilir', res.s === status, `${label}: ${status} beklendi, ${res.s} geldi`);
  }

  check(category, ok, detail) {
    const c = (this.checks[category] ||= { ok: 0, fail: 0 });
    if (ok) c.ok++;
    else {
      c.fail++;
      if (this.failures.length < 200) this.failures.push({ day: this.day, date: this.date, category, detail: String(detail).slice(0, 400) });
      this.event('hata', '❌', `${category}: ${detail}`);
    }
    return ok;
  }

  // Kod kurallarına uysa da gerçek çiftlikte sorun olabilecek davranış
  observe(key, title, text, suggestion) {
    if (!this.observations.has(key)) this.event('uyari', '⚠️', `Zayıf nokta: ${title}`);
    this.observations.set(key, { key, title, text, suggestion, day: this.day });
  }

  event(level, icon, text) {
    this.events.push({ id: this.events.length + 1, day: this.day, date: this.date, level, icon, text: String(text).slice(0, 300) });
  }

  byRole(role) { return this.animals.find((a) => a.role === role); }
  isMale(a) { return a.gender === 'male'; }
  dayDate(n) { return addDays(this.startDate, n); }
  addDays(date, n) { return addDays(date, n); }
  daysBetween(from, to) { return daysBetween(from, to); }
  activityFor(a) { return life.activityFor(this, a); }

  // ---- Kurulum ----
  async setup() {
    const db = new Database(this.dbPath, { readonly: true });
    const n = db.prepare('SELECT COUNT(*) AS n FROM cows').get().n;
    db.close();
    this.check('Gerçek veriden yalıtım', n === 0 && this.dbPath.startsWith(os.tmpdir()), `Sanal veritabanı boş değil (${n})`);

    life.updateClimate(this);
    await this.applyRation(this.originalRation);
    for (const [type, r] of Object.entries(this.otherRations)) await this.must('PUT', '/feed/ingredients', { type, ...r });
    for (const def of HERD) await this.addAnimal(def);
    const males = this.animals.filter((a) => this.isMale(a)).length;
    this.check('Sürü kaydı', this.animals.length === 30 && males === 8, `${this.animals.length} hayvan, ${males} erkek`);

    // Tüm sürüye 30 günde bir kilo kontrolü (ilki 8. gün)
    const next = this.dayDate(8);
    const planned = await this.must('PUT', '/weights/plan', { cow_id: 'all', next_date: next, interval_days: 30 });
    this.check('Sürü kaydı', planned.planned === 30, `Plan yapılan: ${planned.planned}`);
    for (const a of this.animals) a.plan = { next, interval: 30 };

    await this.verifyState();
    this.event('bilgi', '🏡', 'Sanal çiftlik kuruldu: 22 dişi, 8 erkek. Sağmal yem oranları panelindeki rasyondan alındı; panelde yoksa besi ve kuru dönem için deneme rasyonu kullanılıyor.');
    this.snapshotSeries({ milk: 0, feed: 0 });
  }

  async addAnimal(def, { withWeight = true } = {}) {
    const index = (this.tagCounter = (this.tagCounter || 0) + 1);
    const a = {
      ...def,
      tag: `SIM-${String(index).padStart(2, '0')}`,
      sysWeight: withWeight ? def.weight : null,
      days: {}, // tarih → { milk, lying, feeding } (sisteme kabul edilen kayıtlar)
      milkLog: [], // süt kayıtları, tarih sırasıyla
      alertDates: [], // ani süt düşüşü
      trendDates: [], // 30 günlük düşüş
      behavior: {}, // tarih → sapan ölçüm ve yönler (davranış uyarısı)
      withdrawals: [],
      inseminations: [],
      vaccines: [],
      plan: null,
      healthStatus: 'saglikli',
      sick: null,
      sneaky: 1,
      dryDay: def.group === 'kuru' ? 0 : null,
      calvedDay: null,
      today: {},
    };
    life.initAnimal(this, a);
    const created = await this.must('POST', '/cows', {
      tag_number: a.tag, name: a.name, gender: a.gender, breed: a.breed, birth_date: a.hideBirthDate ? '' : a.birthDate,
      status: STATUS_OF_GROUP[a.group] || '',
      current_weight: withWeight ? a.weight : '',
    });
    a.id = created.id;
    this.animals.push(a);
    if (this.day > 0 && withWeight) await this.planWeighing(a, addDays(this.date, 30));

    if (a.due) {
      const due = this.dayDate(a.due);
      const rec = await this.must('POST', '/reproduction', { cow_id: a.id, insemination_date: addDays(due, -280), is_pregnant: 1 });
      a.inseminations.push({ id: rec.id, date: addDays(due, -280), due, result: 1, calved: null, attempt: 1, preexisting: true });
      this.check('Üreme hesabı', rec.expected_calving_date === due, `${a.name}: beklenen doğum ${rec.expected_calving_date}, olması gereken ${due}`);
    }
    // Başlangıçta şap aşıları farklı günlere dağıtılır. Buzağının ilk aşısı 120. gündedir (örnek takvim).
    let next = addDays(this.date, 4 + (index - 1) * 3);
    if (this.day > 0) next = addDays(this.date, a.born ? 120 : 60);
    const last = addDays(next, -180);
    const v = await this.must('POST', '/vaccinations', {
      cow_id: a.id, vaccine_name: 'Şap', next_due_date: next, ...(last >= a.birthDate ? { last_administered_date: last } : {}),
    });
    a.vaccines.push({ id: v.id, name: 'Şap', next, delay: index === 5 ? 4 : 0 });
    a.today.changed = true;
    return a;
  }

  async planWeighing(a, next, interval = 30) {
    await this.must('PUT', '/weights/plan', { cow_id: a.id, next_date: next, interval_days: interval });
    a.plan = { next, interval };
  }

  // Ölen veya satılan hayvan: kaydı silinir, hiçbir yerde izi kalmamalı
  async deleteAnimal(a) {
    await this.must('DELETE', '/cows/' + a.id);
    this.animals = this.animals.filter((x) => x !== a);
    const left = (await this.call('GET', '/tasks')).b.filter((t) => t.cow_id === a.id).length
      + (await this.call('GET', '/notifications')).b.filter((t) => t.cow_id === a.id).length
      + (await this.call('GET', '/daily/alerts')).b.filter((t) => t.cow_id === a.id).length;
    this.check('Silinen hayvandan kayıt kalmaz', left === 0, `${a.name}: ${left} görev, bildirim veya uyarı kaldı`);
    const gate = await this.call('GET', '/milking-gate/' + a.tag);
    this.check('Sağım kapısı', gate.s === 404 && gate.b.action === 'DIVERT_MILK', `${a.name}: silinen küpede süt ayrılmadı`);
  }

  async dryOff(a) {
    a.group = 'kuru';
    a.dryDay = this.day;
    a.today.changed = true;
    await this.must('PUT', '/cows/' + a.id, { status: 'dry' });
    await this.mustReject(400, 'POST', '/daily', { cow_id: a.id, record_date: this.date, milk_liters: 10 }, 'Kurudaki ineğe süt kaydı');
    this.event('bilgi', '🌙', `${a.name} kuruya ayrıldı: süt girişi kapandı, kuru dönem rasyonuna geçti`);
  }

  async applyRation(ration) {
    await this.must('PUT', '/feed/ingredients', { ingredients: ration });
    this.ration = ration;
    this.feedTotals = new Map(ration.map((i) => [i.name, { dm: 0, fresh: 0 }]));
  }

  // ---- Bağımsız defterden beklenen sonuçlar ----
  activePregnancy(a) { return a.inseminations.find((i) => i.result === 1 && !i.calved) || null; }
  activeWithdrawal(a) {
    const until = a.withdrawals.reduce((latest, d) => (d > latest ? d : latest), '');
    return until && until >= this.date ? until : null;
  }
  lastMilk(a) { return a.milkLog.length ? a.milkLog[a.milkLog.length - 1] : null; }

  expectedTasks() {
    const out = [];
    for (const a of this.animals) {
      const preg = this.activePregnancy(a);
      if (preg) {
        const left = daysBetween(this.date, preg.due);
        if (left <= 60) out.push(['kuruya_cekilme', a.id, preg.due, left]);
        if (left <= 30) out.push(['dogum_oncesi_asi', a.id, preg.due, left]);
        if (left <= 5) out.push(['dogum', a.id, preg.due, left]);
      }
      for (const v of a.vaccines) {
        const left = v.next ? daysBetween(this.date, v.next) : Infinity;
        if (left <= 5) out.push(['yaklasan_asi', a.id, v.next, left]);
      }
      const weighLeft = a.plan ? daysBetween(this.date, a.plan.next) : Infinity;
      if (weighLeft <= 5) out.push(['kilo_kontrolu', a.id, a.plan.next, weighLeft]);
    }
    return out.map((t) => t.join('|')).sort();
  }

  expectedNotices() {
    return this.expectedTasks()
      .map((t) => t.split('|'))
      .filter(([type, , , left]) => (type === 'dogum' || type === 'kilo_kontrolu') && Number(left) >= 0)
      .map(([type, id, due, left]) => [type, id, due, Number(left) <= 1 ? Number(left) : 5].join('|'))
      .filter((key) => !this.readNotices.has(key))
      .sort();
  }

  // Kural: önceki en fazla 7 kaydın (en az 3) ortalamasına göre %15+ düşüş
  expectedDrop(a, milk) {
    const previous = a.milkLog.slice(-this.config.lookbackDays);
    if (previous.length < 3) return null;
    const avg = previous.reduce((x, y) => x + y, 0) / previous.length;
    const drop = (avg - milk) / avg;
    return drop >= this.config.dropThresholdPercent / 100 ? drop * 100 : null;
  }

  // Kural: 30 günün ilk, orta ve son 10 gün ortalaması düzenli azalıyor, toplam düşüş %15+ (10 günde bir uyarı)
  expectedTrend(a, milk) {
    if (a.trendDates.some((d) => daysBetween(d, this.date) < 10)) return null;
    const periods = [[], [], []];
    for (let ago = 29; ago >= 1; ago--) {
      const row = a.days[addDays(this.date, -ago)];
      if (row && row.milk != null) periods[2 - Math.floor(ago / 10)].push(row.milk);
    }
    periods[2].push(milk);
    if (periods.some((p) => p.length < 3)) return null;
    const [first, middle, last] = periods.map((p) => p.reduce((x, y) => x + y, 0) / p.length);
    const drop = first - last;
    const steady = first - middle >= drop * 0.2 && middle - last >= drop * 0.2;
    return drop / first >= 0.15 && steady ? (drop / first) * 100 : null;
  }

  // Kural: önceki 14 günün (en az 3 ölçüm) ortalamasından 2 saatten veya %25'ten fazla (ve en az yarım saat) sapma
  expectedBehavior(a, date) {
    const row = a.days[date];
    const previous = [];
    for (let ago = 14; ago >= 1; ago--) {
      const d = addDays(date, -ago);
      if (a.days[d]) previous.push(d);
    }
    const keys = [];
    for (const key of ['lying', 'feeding']) {
      const values = previous.map((d) => a.days[d][key]).filter((v) => v != null);
      if (values.length < 3 || row[key] == null) continue;
      const avg = values.reduce((x, y) => x + y, 0) / values.length;
      const diff = Math.abs(row[key] - avg);
      if (diff >= 0.5 - 1e-6 && (diff > 2 + 1e-6 || diff / avg > 0.25 + 1e-8)) keys.push(key + (row[key] > avg ? '+' : '-'));
    }
    // Son 6 günde aynı ölçüm ve yön için uyarıldıysa tekrar uyarılmaz
    const warned = [1, 2, 3, 4, 5, 6].flatMap((ago) => a.behavior[addDays(date, -ago)] || []);
    return keys.some((k) => !warned.includes(k)) ? keys : null;
  }

  // ---- Bir gün ----
  async runDay() {
    this.day++;
    this.date = this.dayDate(this.day);
    await this.setClock(this.date);
    for (const a of this.animals) a.today = {};

    await this.morningNotices();
    for (const s of this.scenarios.filter((x) => x.day === this.day)) await this.runScenario(s);
    for (const s of this.manual.splice(0)) await this.runScenario({ ...s, title: 'Senin başlattığın: ' + s.title });
    life.updateClimate(this);
    await this.restoreSensors();
    await this.farmerWork();
    await life.purchases(this);
    this.animals.forEach(life.updateCondition);
    const milk = await this.milking();
    await this.sendSensors();
    const feed = await this.feeding();
    await this.verifyState();

    this.growAndRecover();
    this.observeAlerts();
    this.snapshotSeries({ milk: milk.milk, feed: r1(feed) });
    if (this.day === this.totalDays) await this.finish();
  }

  async runScenario(s) {
    this.event('senaryo', s.icon, s.title);
    await s.run(this);
  }

  // Sabah: iş yapılmadan önce görev ve bildirimler (0. gün bildirimi de görülebilsin)
  async morningNotices() {
    await this.verifyTasks('sabah');
    const notices = (await this.call('GET', '/notifications')).b;
    const keyOf = (n) => [n.type, n.cow_id, n.due_date, n.stage].join('|');
    const actual = notices.map(keyOf).sort();
    const expected = this.expectedNotices();
    this.check('Bildirimler (5 / 1 / 0 gün)', same(actual, expected),
      `sistem: ${actual.filter((x) => !expected.includes(x))} | eksik: ${expected.filter((x) => !actual.includes(x))}`);

    for (const n of notices) {
      const key = [n.type, n.cow_id, n.due_date].join('|');
      (this.noticeStages[key] ||= new Set()).add(n.stage);
    }
    const urgent = notices.filter((n) => n.type === 'dogum' || n.stage === 0);
    for (const n of urgent.slice(0, 3)) {
      const what = n.type === 'dogum' ? 'Doğum' : 'Tartım';
      this.event('bildirim', '🔔', `${what} bildirimi (${n.days_left === 0 ? 'bugün' : n.days_left + ' gün kaldı'}): ${n.name}`);
    }
    if (urgent.length > 3) this.event('bildirim', '🔔', `${urgent.length - 3} bildirim daha geldi`);

    // Her 4 günde bir çiftçi bildirimleri okumaz; okunmayan ertesi gün durmalı
    if (this.day % 4 === 0 || !notices.length) return;
    const rest = await this.must('POST', '/notifications/read', { keys: notices.map((n) => n.key) });
    actual.forEach((k) => this.readNotices.add(k));
    this.check('Bildirimler (5 / 1 / 0 gün)', rest.length === 0, 'Okundu yapılan bildirim kaldı');
  }

  // Hayvanın günlük yaşamı (doğum, tohumlama, hastalık, satış), sonra zamanı gelen aşı ve tartım
  async farmerWork() {
    for (const a of [...this.animals]) {
      if (!(await life.liveOneDay(this, a))) continue;

      for (const v of a.vaccines) {
        if (!v.next || this.date < addDays(v.next, v.delay)) continue;
        if (v.delay) this.event('bilgi', '💉', `${a.name}: ${v.delay} gün geciken aşı yapıldı`);
        const next = addDays(this.date, 180);
        await this.must('PUT', `/vaccinations/${v.id}/administered`, { last_administered_date: this.date, next_due_date: next });
        Object.assign(v, { next, delay: 0 });
      }

      const late = a.role === 'boga' && !a.lateWeighingDone ? 3 : 0; // ilk tartımı 3 gün gecikir
      if (a.plan && this.date >= addDays(a.plan.next, late)) {
        if (late) {
          a.lateWeighingDone = true;
          this.event('bilgi', '⚖️', `${a.name}: 3 gün geciken tartım yapıldı`);
        }
        await this.weigh(a);
      }
    }
  }

  async weigh(a, extra = {}) {
    const weight = life.scaleReading(this, a);
    a.today.changed = true;
    this.weighings.total++;
    const body = { cow_id: a.id, weight_kg: weight, ...extra };
    // Önceki günün tartımından 50 kg'dan veya %15'ten fazla fark onaysız kaydedilmemeli
    const previous = a.lastWeighing && a.lastWeighing.date < this.date ? a.lastWeighing.weight : a.sysWeight;
    const diff = previous ? Math.abs(weight - previous) : 0;
    if (diff > 50 || (previous && (diff / previous) * 100 > 15)) {
      const first = await this.call('POST', '/weights', body);
      this.check('Kilo onayı', first.s === 409 && first.b.requiresConfirmation === true,
        `${a.name}: ${previous} → ${weight} kg onaysız kabul edildi (${first.s})`);
      body.forceSave = true;
      this.weighings.confirmed++;
      if (a.group === 'buzagi') this.weighings.calves++;
      const { total, confirmed, calves } = this.weighings;
      if (confirmed >= 10) {
        this.observe('kiloOnayi', 'Doğru kilolarda da sık sık onay isteniyor',
          `Doğru girilen ${total} tartımın ${confirmed} tanesinde (%${Math.round((confirmed / total) * 100)}) onay istendi; ${calves} tanesi buzağıydı. Buzağı ayda %15'ten fazla büyüyebilir, inek doğumda 50 kg'dan fazla kaybedebilir. Çok sık çıkan onay, gerçek yazım hatasının gözden kaçmasına yol açabilir.`,
          'Onay sınırı yaşa, geçen gün sayısına ve yakın zamanda doğum olup olmadığına göre ayarlansın.');
      }
    }
    const res = await this.must('POST', '/weights', body);
    a.lastWeighing = { date: this.date, weight };
    a.sysWeight = weight;
    const interval = a.plan ? a.plan.interval : null;
    const next = extra.next_date || (interval ? addDays(this.date, interval) : null);
    a.plan = next ? { next, interval } : null;
    this.check('Kilo kaydı ve planı', (res.plan ? res.plan.next_date : null) === next,
      `${a.name}: sonraki tartım ${res.plan && res.plan.next_date}, olması gereken ${next}`);
  }

  // Sağım: önce kapı kararı, sonra süt kaydı ve uyarı kontrolü
  async milking() {
    const sum = { milk: 0, tank: 0, diverted: 0, alerts: 0 };
    for (const a of this.animals) {
      const gate = await this.call('GET', '/milking-gate/' + a.tag);
      const unsafe = this.activeWithdrawal(a);
      const expected = this.isMale(a) || unsafe ? 'DIVERT_MILK' : 'ALLOW_TANK';
      this.check('Sağım kapısı', gate.s === 200 && gate.b.action === expected && gate.b.alert === (expected === 'DIVERT_MILK'),
        `${a.name}: ${gate.b.action}, olması gereken ${expected}`);
      a.today.gate = gate.b.action;
      if (a.group !== 'sagmal') continue;

      const milk = life.produceMilk(this, a);
      this.stats.milkDays++;
      this.stats.milkTotal += milk;
      const expectedDrop = this.expectedDrop(a, milk);
      const expectedTrend = this.expectedTrend(a, milk);
      const { alert, trend_alert: trend } = await this.must('POST', '/daily', { cow_id: a.id, record_date: this.date, milk_liters: milk });
      this.check('Süt düşüşü uyarısı',
        expectedDrop === null ? alert === null : !!alert && near(alert.drop_percent, expectedDrop, 0.051),
        `${a.name}: sistem ${alert ? '%' + alert.drop_percent : 'uyarı yok'}, olması gereken ${expectedDrop === null ? 'uyarı yok' : '%' + r1(expectedDrop)}`);
      this.check('30 günlük düşüş uyarısı',
        expectedTrend === null ? trend === null : !!trend && near(trend.drop_percent, expectedTrend, 0.051),
        `${a.name}: sistem ${trend ? '%' + trend.drop_percent : 'uyarı yok'}, olması gereken ${expectedTrend === null ? 'uyarı yok' : '%' + r1(expectedTrend)}`);
      if (trend) {
        a.trendDates.push(this.date);
        a.today.alert = trend.drop_percent;
        this.totals.alerts++;
        this.event('uyari', '📉', `30 günlük düşüş uyarısı: ${a.name} %${trend.drop_percent}`);
        this.trendAlerts = (this.trendAlerts || 0) + 1;
        const pregnancy = this.activePregnancy(a);
        const pregnantDays = pregnancy ? daysBetween(pregnancy.date, this.date) : 0;
        if (!a.sick && !a.sneakyUntil && a.sneaky === 1 && pregnantDays >= 120) {
          this.naturalTrends = (this.naturalTrends || 0) + 1;
          this.observe('dogalDusus', 'Gebelikteki doğal süt azalması da uyarı veriyor',
            `30 günlük ${this.trendAlerts} uyarının ${this.naturalTrends} tanesi, gebeliği 120 günü geçmiş ve hasta olmayan ineklerde çıktı. Örneğin ${a.name} ${pregnantDays} günlük gebeydi. Bu dönemde sütün azalması beklenir.`,
            'İleri gebelikte uyarı, beklenen azalmaya göre yumuşatılsın veya nedeni "gebelik" olarak gösterilsin.');
        }
      }
      (a.days[this.date] ||= {}).milk = milk;
      a.milkLog.push(milk);
      if (a.sick && (alert || trend)) a.sick.noticed = true;
      if (alert && a.calvedDay !== null && this.day - a.calvedDay <= 7) {
        this.observe('yeniLaktasyon', 'Yeni doğuran inek, doğumdan önceki sütüyle karşılaştırılıyor',
          `${a.name} doğumun ${this.day - a.calvedDay}. gününde ani süt düşüşü uyarısı aldı. Karşılaştırılan kayıtların bir kısmı veya tamamı doğumdan önceki dönemden olabilir.`,
          'Süt karşılaştırması son doğumdan sonraki kayıtlarla sınırlansın.');
      }
      a.today.milk = milk;
      sum.milk += milk;

      const toTank = gate.b.action === 'ALLOW_TANK';
      this.check('Tanka antibiyotikli süt girmez', !(toTank && unsafe), `${a.name}: arınma ${unsafe} tarihine kadar sürüyor`);
      const fresh = a.calvedDay !== null && this.day - a.calvedDay < 5;
      if (toTank && fresh) {
        this.observe('kolostrum', 'Yeni doğum yapan ineğin sütü tanka yönlendiriliyor',
          `${a.name} ${this.day - a.calvedDay}. gününde (ağız sütü dönemi), ama kapı ALLOW_TANK dedi. Simülasyonda bu süt elle ayrıldı.`,
          'Doğumdan sonra veterinerin veya süt alıcısının belirttiği süre boyunca kapı sütü ayırsın.');
      }
      if (toTank && !fresh) sum.tank += milk;
      else sum.diverted += milk;

      if (alert) {
        a.alertDates.push(this.date);
        a.today.alert = alert.drop_percent;
        sum.alerts++;
      }
    }
    if (sum.alerts) {
      const names = this.animals.filter((a) => a.alertDates.includes(this.date)).map((a) => `${a.name} %${a.today.alert}`);
      this.event('uyari', '📉', `Süt düşüşü uyarısı (${sum.alerts}): ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    }
    if (sum.alerts >= 8) this.observeFlood('süt', sum.alerts);
    for (const k of Object.keys(sum)) {
      this.totals[k] += sum[k];
      sum[k] = r1(sum[k]);
    }
    return sum;
  }

  async postActivity(a, date, row) {
    const res = await this.must('POST', '/sensors/activity', {
      earTag: a.tag, lying_hours: row.lying, feeding_hours: row.feeding, record_date: date,
    });
    Object.assign((a.days[date] ||= {}), row);
    const expected = this.expectedBehavior(a, date);
    if (expected) a.behavior[date] = expected;
    else delete a.behavior[date];
    const actual = res.alert && JSON.parse(res.alert.details)
      .map((d) => d.metric.replace('_hours', '') + (d.diff_hours > 0 ? '+' : '-'));
    this.check('Davranış uyarısı', same(actual, expected), `${a.name} ${date}: sistem ${actual}, olması gereken ${expected}`);
    if (expected && date === this.date) a.today.behavior = true;
    return res;
  }

  // Gerçek sensörler gibi hepsi aynı anda gönderir
  async sendSensors() {
    const rows = this.animals.map((a) => [a, this.activityFor(a)]);
    if (this.sensorOutage) {
      this.sensorOutage.missed.push({ date: this.date, rows });
      return;
    }
    await Promise.all(rows.map(([a, row]) => {
      Object.assign(a.today, row);
      a.today.behavior = false;
      return this.postActivity(a, this.date, row);
    }));
    const warned = this.animals.filter((a) => a.today.behavior);
    this.totals.behavior += warned.length;
    for (const a of warned) {
      this.stats.behavior.total++;
      this.stats.behavior[life.behaviorCause(this, a)]++;
      if (a.sick) a.sick.noticed = true;
      if (a.today.heat) this.stats.heatsWarned++;
    }
    if (warned.length) {
      const names = warned.map((a) => a.name);
      this.event('uyari', '🩺', `Davranış uyarısı (${names.length}): ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}`);
    }
    if (warned.length >= 8) this.observeFlood('davranış', warned.length);
  }

  observeFlood(kind, count) {
    this.floodDays = (this.floodDays || new Set()).add(this.day);
    this.observe('uyariSeli', 'Sürü geneli sorunda uyarılar birikiyor',
      `${this.floodDays.size} günde, günde 8 veya daha fazla hayvana ayrı uyarı açıldı (son olarak ${count} ${kind} uyarısı). Ortak neden tek bakışta görünmüyor.`,
      'Aynı gün çok sayıda hayvanda sorun olursa tek bir "sürü geneli" uyarısı gösterilsin.');
  }

  // Davranış uyarılarının simülasyondaki gerçek nedenleri
  observeAlerts() {
    const b = this.stats.behavior;
    if (b.total >= 60 && b.nedensiz / b.total >= 0.2) {
      const percent = (n) => `%${Math.round((n / b.total) * 100)}`;
      this.observe('yersizUyari', 'Davranış uyarılarının bir kısmı normal günlük dalgalanma',
        `${b.total} davranış uyarısının nedenleri: ${percent(b.hastalik)} hastalık, ${percent(b.cevre)} hava veya yem, ${percent(b.kizginlik)} kızgınlık, ${percent(b.dogum)} doğum sonrası; ${percent(b.nedensiz)} için simülasyonda özel bir neden yoktu. Sonuç, modeldeki günlük dalgalanma varsayımına bağlıdır.`,
        'Sınır her hayvanın kendi dalgalanmasına göre belirlensin veya sapma iki gün sürerse uyarı verilsin. Gerçek sensör verisiyle yeniden ayarlansın.');
    }
    if (this.stats.heatsWarned >= 10) {
      this.observe('kizginlik', 'Kızgınlık, sağlık sorunu gibi gösteriliyor',
        `${this.stats.heatsWarned} kızgınlık gününde "sağlık kontrolü önerilir" uyarısı çıktı. Modelde inek kızgınlıkta daha az yatıyor ve daha az yem yiyor. Bu bilgi tohumlama zamanını yakalamak için kullanılabilirdi.`,
        'Boş ve tohumlama zamanı gelmiş hayvanda az yatma "olası kızgınlık" olarak da gösterilsin.');
    }
  }

  async restoreSensors() {
    if (!this.sensorOutage || this.day < this.sensorOutage.until) return;
    const { missed } = this.sensorOutage;
    this.sensorOutage = null;
    for (const { date, rows } of missed) {
      await Promise.all(rows.filter(([a]) => this.animals.includes(a)).map(([a, row]) => this.postActivity(a, date, row)));
    }
    this.event('bilgi', '📡', `Sensörler düzeldi, ${missed.length} günün birikmiş verisi gönderildi`);
    await this.verifyHistory('Sensör kesintisi sonrası');
  }

  // Yem: sistemin planı bağımsız hesapla karşılaştırılır, sonra plandaki kadar verilir
  async feeding() {
    const given = new Map(this.ration.map((i) => [i.name, 0]));
    let totalFresh = 0;
    for (const a of this.animals) {
      const feed = (await this.call('GET', '/feed/cow/' + a.id)).b;
      const { plan } = feed;
      this.checkFeed(a, feed);
      a.today.plan = plan;
      if (!plan) continue;
      const intake = life.intakeFactor(this, a);
      if (a.group === 'duve') {
        this.observe('duveYem', 'Düvelere sağmal inek rasyonu hesaplanıyor',
          `Örneğin ${a.name} (${a.sysWeight} kg) hiç doğurmadı, ama süt yemi dahil sağmal karışımından günde ${plan.total_fresh_kg} kg yaş yem hesaplandı. Sistemde düve durumu ve düve rasyonu yok.`,
          'Düve durumu ve veteriner veya zooteknistle belirlenen ayrı bir düve rasyonu eklensin.');
      }
      for (const item of plan.items) {
        const t = this.rationType(a) === 'lactating' && this.feedTotals.get(item.name);
        if (t) { t.dm += item.dm_kg; t.fresh += item.fresh_kg; }
        given.set(item.name, (given.get(item.name) || 0) + item.fresh_kg);
        this.totals.feedGiven += item.fresh_kg;
        this.totals.feedEaten += item.fresh_kg * intake;
        totalFresh += item.fresh_kg;
      }
      a.today.intake = intake;
    }

    const herd = (await this.call('GET', '/feed/plan')).b;
    const totalsOk = herd.totals.length === given.size && herd.totals.every((t) => near(t.fresh_kg, given.get(t.name), 0.051));
    this.check('Sürü yem toplamı', totalsOk, JSON.stringify(herd.totals));

    // Verilen kuru maddenin payları rasyondaki oranlara uymalı
    const dmTotal = [...this.feedTotals.values()].reduce((s, t) => s + t.dm, 0);
    const shareTotal = this.ration.reduce((s, i) => s + i.ration_percent, 0);
    for (const i of this.ration) {
      const actual = (this.feedTotals.get(i.name).dm / dmTotal) * 100;
      const target = (i.ration_percent / shareTotal) * 100;
      this.check('Yem oranları', near(actual, target, 0.1), `${i.name}: verilen %${actual.toFixed(2)}, hedef %${target.toFixed(2)}`);
    }
    return totalFresh;
  }

  // Buzağıda null; durumu seçilmemiş düvede sağmal rasyonu
  rationType(a) {
    const status = STATUS_OF_GROUP[a.group];
    return status === 'calf' ? null : status || 'lactating';
  }

  checkFeed(a, feed) {
    const { plan } = feed;
    const type = this.rationType(a);
    this.check('Doğru rasyon', feed.ration_type === type, `${a.name}: ${feed.ration_type}, olması gereken ${type}`);
    if (type === null) {
      this.check('Buzağıda yetişkin planı kapalı', plan === null && feed.reason === 'calf' && /buzağı programı/.test(feed.message),
        `${a.name}: ${JSON.stringify(feed).slice(0, 150)}`);
      return;
    }
    if (type === 'dry') {
      this.check('Doğru rasyon', /veteriner hekim/.test(feed.note || ''), `${a.name}: kuru dönem notu yok`);
    }
    if (!a.sysWeight) {
      this.check('Yem hesabı', plan === null, `${a.name}: kilosu yok ama plan üretildi`);
      return;
    }
    if (!this.check('Yem hesabı', !!plan, `${a.name}: plan üretilmedi`)) return;
    const milk = type === 'lactating' ? this.lastMilk(a) : null;
    let percent = milk === null ? 3 : 2.5 + Math.min(Math.max(milk / 40, 0), 1);
    if (type !== 'lactating') percent = this.otherRations[type].dm_percent ?? 3;
    const ration = type === 'lactating' ? this.ration : this.otherRations[type].ingredients;
    this.check('Yem hesabı', near(plan.dm_percent, percent, type === 'lactating' ? 0.051 : 0),
      `${a.name}: kuru madde oranı %${plan.dm_percent}, olması gereken yaklaşık %${percent.toFixed(2)}`);

    const target = (a.sysWeight * plan.dm_percent) / 100;
    this.check('Yem hesabı', near(plan.dm_target_kg, target, 0.051), `${a.name}: hedef ${plan.dm_target_kg} kg, olması gereken ${target.toFixed(2)} kg`);
    const shareTotal = ration.reduce((s, i) => s + i.ration_percent, 0);
    const itemsOk = plan.items.length === ration.length && ration.every((i) => {
      const item = plan.items.find((x) => x.name === i.name);
      const dm = (target * i.ration_percent) / shareTotal;
      return item && near(item.dm_kg, dm, 0.0051) && near(item.fresh_kg, dm / (i.dry_matter_percent / 100), 0.0051);
    });
    this.check('Yem hesabı', itemsOk, `${a.name}: besin miktarları hatalı ${JSON.stringify(plan.items)}`);
  }

  // ---- Doğrulama ----
  async verifyTasks(label) {
    const actual = (await this.call('GET', '/tasks')).b.map((t) => [t.type, t.cow_id, t.due_date, t.days_left].join('|')).sort();
    const expected = this.expectedTasks();
    this.check('Görev listesi', same(actual, expected),
      `${label}: fazla ${actual.filter((x) => !expected.includes(x))} | eksik ${expected.filter((x) => !actual.includes(x))}`);
  }

  async verifyState() {
    await this.verifyTasks('akşam');

    const all = this.animals.flatMap((a) => a.inseminations);
    const pregnant = all.filter((i) => i.result === 1).length;
    const stats = (await this.call('GET', '/reproduction/stats')).b;
    this.check('Gebelik oranı',
      stats.total_inseminations === all.length && stats.pregnant === pregnant &&
      (all.length ? near(stats.pregnancy_rate, (pregnant / all.length) * 100, 0.051) : stats.pregnancy_rate === null),
      `${JSON.stringify(stats)}, olması gereken ${pregnant}/${all.length}`);
    this.pregnancyRate = stats.pregnancy_rate;

    const list = (await this.call('GET', '/cows')).b;
    this.check('Hayvan kayıtları', same(list.map((c) => c.id).sort(), this.animals.map((a) => a.id).sort()),
      `Listede ${list.length} hayvan var, olması gereken ${this.animals.length}`);
    // Geçmiş uzadıkça ayrıntı yanıtları büyür: ilk aydan sonra o gün değişenler her gün, diğerleri 4 günde bir
    for (const a of this.animals) {
      if (this.day > 30 && !a.today.changed && (a.id + this.day) % 4) continue;
      this.checkAnimal(a, (await this.call('GET', '/cows/' + a.id)).b);
    }
  }

  checkAnimal(a, c) {
    const preg = this.activePregnancy(a);
    const lastIns = [...a.inseminations].sort((x, y) => x.date.localeCompare(y.date)).pop();
    let status = 'kayit_yok';
    if (preg) status = 'gebe';
    else if (lastIns) status = lastIns.result === null ? 'bekliyor' : 'bos';

    const rec = c.records.find((r) => r.record_date === this.date);
    const mine = a.days[this.date];
    const expected = {
      kilo: a.sysWeight,
      cinsiyet: a.gender,
      durum: STATUS_OF_GROUP[a.group],
      saglik: a.healthStatus,
      arinma: this.activeWithdrawal(a),
      tartim: a.plan ? a.plan.next : null,
      gebelik: status,
      uyari: [a.alertDates, a.trendDates, Object.keys(a.behavior)].map((list) => list.length),
      kayit: mine ? [mine.milk ?? null, mine.lying ?? null, mine.feeding ?? null] : null,
    };
    const actual = {
      kilo: c.current_weight,
      cinsiyet: c.gender,
      durum: c.status,
      saglik: c.health_status,
      arinma: c.withdrawal ? c.withdrawal.until : null,
      tartim: c.weight_plan ? c.weight_plan.next_date : null,
      gebelik: c.pregnancy.status,
      uyari: ['milk_drop', 'milk_trend', 'activity'].map((type) => c.alerts.filter((x) => x.alert_type === type).length),
      kayit: rec ? [rec.milk_liters, rec.lying_hours, rec.feeding_hours] : null,
    };
    const diff = Object.keys(expected).filter((k) => !same(expected[k], actual[k]));
    this.check('Hayvan kayıtları', !diff.length,
      `${a.name}: ${diff.map((k) => `${k}: sistem ${JSON.stringify(actual[k])}, defter ${JSON.stringify(expected[k])}`).join('; ')}`);
  }

  // Tüm günlerin kaydı + veritabanı bütünlüğü
  async verifyHistory(label) {
    for (const a of this.animals) {
      const c = (await this.call('GET', '/cows/' + a.id)).b;
      const actual = c.records.map((r) => [r.record_date, r.milk_liters, r.lying_hours, r.feeding_hours]);
      const expected = Object.keys(a.days).sort().map((d) => [d, a.days[d].milk ?? null, a.days[d].lying ?? null, a.days[d].feeding ?? null]);
      this.check('Veri kaybı yok', same(actual, expected), `${label}, ${a.name}: sistemde ${actual.length}, defterde ${expected.length} kayıt var veya değerler farklı`);
    }
    const db = new Database(this.dbPath, { readonly: true });
    const integrity = db.pragma('integrity_check', { simple: true });
    const orphans = db.pragma('foreign_key_check').length;
    db.close();
    this.check('Veritabanı bütünlüğü', integrity === 'ok' && orphans === 0, `${label}: ${integrity}, sahipsiz kayıt ${orphans}`);
  }

  // ---- Gün sonu ----
  growAndRecover() {
    for (const a of this.animals) {
      life.updateWeight(this, a);
      if (a.sneakyUntil && this.day >= a.sneakyUntil) a.sneakyUntil = null;
      if (a.sneakyUntil) a.sneaky *= 0.975;
      else if (a.sneaky < 1) a.sneaky = Math.min(1, a.sneaky * 1.03); // yavaş iyileşme
    }
    if (this.weather && this.day >= this.weather.until) {
      this.event('bilgi', '🌤️', `${this.weather.name} sona erdi`);
      this.weather = null;
    }
    if (this.feedProblem && this.day >= this.feedProblem.until) {
      this.event('bilgi', '🌾', 'Bozuk yem atıldı, iştah normale dönüyor');
      this.feedProblem = null;
    }
  }

  // meatDays: dişide sistemin tutmadığı kesim arınması; yalnızca simülasyonun defterinde
  async makeSick(a, { name, days, milk = 1, intake = 1, lying, withdrawalDays, meatDays = withdrawalDays, resolved = 0 }) {
    a.today.changed = true;
    const until = withdrawalDays ? addDays(this.date, withdrawalDays) : null;
    const key = this.isMale(a) ? 'meat_withdrawal_until' : 'milk_withdrawal_until';
    await this.must('POST', `/cows/${a.id}/health`, {
      event_date: this.date, diagnosis: name, treatment: until ? 'Antibiyotik' : 'Destek tedavisi',
      is_resolved: resolved, is_antibiotic: until ? 1 : 0, ...(until ? { [key]: until } : {}),
    });
    if (until) {
      a.withdrawals.push(until);
      const meatUntil = addDays(this.date, meatDays);
      if (!a.meatUntil || meatUntil > a.meatUntil) a.meatUntil = meatUntil;
    }
    if (days) {
      if (a.sick) life.closeSickness(this, a);
      a.sick = { name, milk, intake, lying, until: this.day + days };
      await this.setHealth(a, 'tedavi');
    }
    this.event('olay', '🤒', `${a.name}: ${name}${until ? `, arınma ${until} dahil` : ''}`);
  }

  async setHealth(a, status) {
    await this.must('PUT', '/cows/' + a.id, { health_status: status });
    a.healthStatus = status;
  }

  async recoverDue() {
    for (const a of this.animals) {
      if (!a.sick || this.day < a.sick.until) continue;
      this.event('bilgi', '💚', `${a.name} iyileşti${this.activeWithdrawal(a) ? ', ama arınma süresi sürüyor' : ''}`);
      life.closeSickness(this, a);
      a.sick = null;
      await this.setHealth(a, 'saglikli');
    }
  }

  async finish() {
    await this.verifyHistory('Simülasyon sonu');
    // Zamanında yapılan her tartım ve doğumda üç aşama da görülmüş olmalı
    let complete = 0;
    for (const [key, stages] of Object.entries(this.noticeStages)) {
      if (!stages.has(0)) continue;
      complete++;
      this.check('Bildirimler (5 / 1 / 0 gün)', stages.has(1) && stages.has(5), `${key}: yalnızca ${[...stages]} görüldü`);
    }
    this.event('bilgi', '🏁', `Simülasyon bitti. ${complete} tartım/doğumda 5, 1 ve 0. gün bildirimleri kontrol edildi.`);
  }

  snapshotSeries(row) {
    this.series.push({ day: this.day, date: this.date, ...row, herd: this.animals.length, label: this.climate.name });
  }

  summary() {
    const values = Object.values(this.checks);
    return {
      ok: values.reduce((s, c) => s + c.ok, 0),
      fail: values.reduce((s, c) => s + c.fail, 0),
      observations: this.observations.size,
    };
  }

  // Canlı ekrana gönderilen görünüm
  snapshot() {
    const shareTotal = this.ration.reduce((s, i) => s + i.ration_percent, 0);
    const dmTotal = [...this.feedTotals.values()].reduce((s, t) => s + t.dm, 0);
    return {
      day: this.day, totalDays: this.totalDays, date: this.date, seed: this.seed,
      weather: this.climate.name,
      temp: this.climate.temp,
      report: life.report(this),
      born: this.stats.born - this.stats.stillborn,
      sensorsDown: !!this.sensorOutage,
      feedProblem: !!this.feedProblem,
      pregnancyRate: this.pregnancyRate,
      summary: this.summary(),
      totals: Object.fromEntries(Object.entries(this.totals).map(([k, v]) => [k, r1(v)])),
      checks: this.checks,
      failures: this.failures.slice(-50),
      observations: [...this.observations.values()],
      events: this.events.slice(-150),
      series: this.series,
      scenarios: this.scenarios.map(({ day, icon, title }) => ({ day, icon, title })),
      feed: this.ration.map((i) => ({
        name: i.name,
        target: r1((i.ration_percent / shareTotal) * 100),
        actual: dmTotal ? r1((this.feedTotals.get(i.name).dm / dmTotal) * 100) : null,
        fresh: r1(this.feedTotals.get(i.name).fresh),
      })),
      animals: this.animals.map((a) => {
        const preg = this.activePregnancy(a);
        return {
          id: a.id, tag: a.tag, name: a.name, gender: a.gender, breed: a.breed, group: a.group,
          age: life.ageOf(this, a), parity: a.parity, mother: a.mother || null, born: !!a.born, sneaky: a.sneaky < 1,
          weight: r1(a.trueWeight), sysWeight: a.sysWeight,
          milk: a.today.milk ?? null, lying: a.today.lying ?? null, feeding: a.today.feeding ?? null,
          gate: a.today.gate ?? null, alert: a.today.alert ?? null, behavior: !!a.today.behavior, intake: a.today.intake ?? 1,
          sick: a.sick ? a.sick.name : null, withdrawal: this.activeWithdrawal(a),
          daysToCalving: preg ? daysBetween(this.date, preg.due) : null,
          nextWeighing: a.plan ? a.plan.next : null,
          feed: a.today.plan ? { percent: a.today.plan.dm_percent, dm: a.today.plan.dm_target_kg, fresh: a.today.plan.total_fresh_kg, items: a.today.plan.items } : null,
        };
      }),
    };
  }
}

module.exports = { Simulation, addDays };
