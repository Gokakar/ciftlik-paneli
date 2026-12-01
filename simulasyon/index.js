// Çiftlik simülasyonunu başlatır.
//   npm run simulasyon        → canlı ekran: http://localhost:4000
//   npm run simulasyon:hizli  → ekran açmadan hızlıca çalıştırır, sonucu terminale yazar
// Gerçek veritabanından yalnızca yem rasyonu OKUNUR; tüm kayıtlar geçici bir veritabanına yapılır.

const fs = require('fs');
const http = require('http');
const path = require('path');
const Database = require('better-sqlite3');
const { Simulation } = require('./motor');
const { MANUAL } = require('./senaryolar');

const ROOT = path.join(__dirname, '..');
const LIVE_PORT = Number(process.env.SIM_PORT || 4000);
const APP_PORT = LIVE_PORT + 1;
const FAST = process.argv.includes('--hizli');
const seedArg = process.argv.find((a) => a.startsWith('--tohum='));
const SEED = seedArg ? Number(seedArg.split('=')[1]) : 1546;
const daysArg = process.argv.find((a) => a.startsWith('--gun='));
const DAYS = daysArg ? Number(daysArg.split('=')[1]) : 730;
if (!Number.isInteger(DAYS) || DAYS < 1 || DAYS > 730) {
  console.error('--gun 1 ile 730 arasında tam sayı olmalı');
  process.exit(1);
}
const SPEEDS = { yavas: 3000, normal: 1000, hizli: 50 }; // bir sanal günün en kısa süresi (ms)

function readRation() {
  const fallback = [
    { name: 'Mısır silajı', dry_matter_percent: 32, ration_percent: 50 },
    { name: 'Süt yemi', dry_matter_percent: 88, ration_percent: 35 },
    { name: 'Arpa', dry_matter_percent: 89, ration_percent: 10 },
    { name: 'Buğday', dry_matter_percent: 89, ration_percent: 5 },
  ];
  const result = { ration: fallback, otherRations: {} };
  let db;
  try {
    db = new Database(path.join(ROOT, 'ciftlik.db'), { readonly: true, fileMustExist: true });
    const columns = 'name, dry_matter_percent, ration_percent';
    // Panel güncellemeden sonra hiç açılmadıysa tek rasyon vardır, o da sağmal rasyonudur
    const separate = db.prepare('PRAGMA table_info(feed_ingredients)').all().some((c) => c.name === 'ration_type');
    const read = (type) => (separate
      ? db.prepare(`SELECT ${columns} FROM feed_ingredients WHERE ration_type = ? ORDER BY sort_order`).all(type)
      : db.prepare(`SELECT ${columns} FROM feed_ingredients ORDER BY sort_order`).all());
    const rows = read('lactating');
    if (rows.length) result.ration = rows;
    for (const type of separate ? ['dry', 'heifer', 'fattening'] : []) {
      const ingredients = read(type);
      const settings = db.prepare('SELECT dm_percent FROM feed_rations WHERE ration_type = ?').get(type);
      if (ingredients.length) result.otherRations[type] = { ingredients, dm_percent: settings ? settings.dm_percent : null };
    }
  } catch (e) {
    console.warn('Paneldeki rasyon okunamadı, varsayılan rasyon kullanılıyor:', e.message);
  } finally {
    if (db) db.close();
  }
  return result;
}

function localToday() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

const createSimulation = () =>
  new Simulation({ root: ROOT, port: APP_PORT, ...readRation(), startDate: localToday(), seed: SEED, totalDays: DAYS });

function printReport(sim) {
  const s = sim.summary();
  console.log(`\n${sim.day}/${sim.totalDays} gün, ${sim.totals.requests} istek, ${sim.totals.restarts} ani kapanma (tohum ${sim.seed})`);
  for (const [name, c] of Object.entries(sim.checks)) console.log(`  ${c.fail ? '❌' : '✅'} ${name}: ${c.ok} doğru, ${c.fail} hatalı`);
  console.log(`Toplam: ${s.ok} doğru, ${s.fail} hatalı kontrol`);
  for (const f of sim.failures.slice(0, 20)) console.log(`  ❌ ${f.day}. gün, ${f.category}: ${f.detail}`);
  console.log('\nGerçekçilik karnesi (n: örnek sayısı; küçük sayılarda oran şansa çok bağlıdır):');
  for (const r of sim.snapshot().report) {
    console.log(`  ${r.name}: ${r.value ?? '—'} ${r.value == null ? '' : r.unit}${r.n == null ? '' : ` (n=${r.n})`}  | kaynak: ${r.reference}`);
  }
  console.log(`Sürü: ${sim.animals.length} hayvan`);
  console.log(`\nZayıf noktalar (${s.observations}):`);
  for (const o of sim.observations.values()) console.log(`  ⚠️  ${o.title}\n     ${o.text}`);
}

// ---- Hızlı mod ----
async function runFast() {
  const sim = createSimulation();
  try {
    await sim.start();
    while (sim.day < sim.totalDays) {
      await sim.recoverDue();
      await sim.runDay();
    }
    printReport(sim);
    process.exitCode = sim.summary().fail ? 1 : 0;
  } finally {
    await sim.stop();
  }
}

// ---- Canlı mod ----
async function runLive() {
  let sim = null;
  let status = 'hazirlaniyor'; // hazirlaniyor | duraklatildi | calisiyor | bitti | hata
  let speed = 'normal';
  let error = null;
  let busy = null; // süren gün; aynı anda iki gün işlenmez
  let resetting = false;
  let timer = null;
  const clients = new Set();

  const view = () => ({ status, speed, error, sim: sim && status !== 'hazirlaniyor' ? sim.snapshot() : null });
  const broadcast = () => {
    const data = `data: ${JSON.stringify(view())}\n\n`;
    for (const res of clients) res.write(data);
  };

  async function reset() {
    if (resetting) return;
    resetting = true;
    clearTimeout(timer);
    status = 'hazirlaniyor';
    error = null;
    broadcast();
    try {
      if (busy) await busy;
      if (sim) await sim.stop();
      sim = createSimulation();
      await sim.start();
      status = 'duraklatildi';
    } catch (e) {
      console.error(e);
      error = e.message;
      status = 'hata';
      // Yarım kalan çiftliğin görünümü hazırlanamaz; ekranda yalnızca hata gösterilir
      if (sim) await sim.stop().catch((err) => console.error(err));
      sim = null;
    }
    resetting = false;
    broadcast();
  }

  function step() {
    if (busy || resetting || !sim || ['bitti', 'hata'].includes(status)) return busy;
    busy = (async () => {
      try {
        await sim.recoverDue();
        await sim.runDay();
        if (sim.day >= sim.totalDays && !resetting) {
          status = 'bitti';
          printReport(sim);
        }
      } catch (e) {
        console.error(e);
        if (!resetting) {
          sim.check('Beklenmeyen hata yok', false, e.message);
          error = e.message;
          status = 'hata';
        }
      }
    })().finally(() => {
      busy = null;
      if (!resetting) broadcast();
    });
    return busy;
  }

  async function loop() {
    if (status !== 'calisiyor') return;
    const started = performance.now();
    await step();
    if (status !== 'calisiyor') return;
    clearTimeout(timer);
    timer = setTimeout(loop, Math.max(50, SPEEDS[speed] - (performance.now() - started)));
  }

  function control({ action, value }) {
    if (action === 'baslat' && status === 'duraklatildi') {
      status = 'calisiyor';
      loop();
    } else if (action === 'duraklat' && status === 'calisiyor') {
      status = 'duraklatildi';
      clearTimeout(timer);
    } else if (action === 'adim' && status === 'duraklatildi') step();
    else if (action === 'hiz' && Object.hasOwn(SPEEDS, value)) speed = value;
    else if (action === 'olay' && Object.hasOwn(MANUAL, value) && ['duraklatildi', 'calisiyor'].includes(status)) {
      if (!sim.manual.includes(MANUAL[value])) {
        sim.manual.push(MANUAL[value]);
        sim.event('bilgi', '🕹️', `${MANUAL[value].title} bir sonraki gün başlayacak`);
      }
    } else if (action === 'sifirla') reset();
    else return false;
    if (!resetting) broadcast();
    return true;
  }

  // Panel, sanal sunucunun tarihini kullansın (tarayıcının gerçek tarihi yerine)
  function panelHtml(html) {
    const script = `<script>(() => {
      const RealDate = Date, start = performance.now();
      window.__simDay = ${JSON.stringify(sim.date)};
      const now = () => RealDate.parse(window.__simDay + 'T12:00:00') + Math.min(performance.now() - start, 21600000);
      window.Date = class extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(now()); }
        static now() { return now(); }
      };
    })();</script>`;
    return html.replace('<head>', '<head>' + script);
  }

  function proxy(req, res, { target = req.url, transform } = {}) {
    const headers = { ...req.headers, host: `127.0.0.1:${APP_PORT}` };
    if (transform) {
      delete headers['if-none-match'];
      delete headers['if-modified-since'];
    }
    const out = http.request({ host: '127.0.0.1', port: APP_PORT, path: target, method: req.method, headers }, (r) => {
      if (!transform) {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
        return;
      }
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => {
        res.writeHead(r.statusCode, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(transform(Buffer.concat(chunks).toString('utf8')));
      });
    });
    out.on('error', () => {
      if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Sanal sunucu şu an kapalı' }));
    });
    req.pipe(out);
  }

  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      fs.createReadStream(path.join(__dirname, 'canli.html')).pipe(res);
    } else if (req.method === 'GET' && url === '/sim/akis') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(view())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
    } else if (req.method === 'POST' && url === '/sim/kontrol') {
      // Özel başlık: başka bir web sitesi simülasyonu kumanda edemesin
      if (req.headers['x-simulasyon'] !== '1') return res.writeHead(403).end();
      let body = '';
      req.on('data', (c) => { if (body.length < 2000) body += c; });
      req.on('end', () => {
        let ok = false;
        try { ok = control(JSON.parse(body)); } catch { /* geçersiz istek */ }
        res.writeHead(ok ? 204 : 409).end();
      });
    } else if (status === 'hazirlaniyor' || !sim) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Simülasyon hazırlanıyor');
    } else if (!['GET', 'HEAD'].includes(req.method)) {
      // Elle yapılan kayıt bağımsız defteri bozar; gömülü panel yalnızca izlemek içindir
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Simülasyon sırasında panel yalnızca izlenebilir' }));
    } else if (url === '/panel') {
      proxy(req, res, { target: '/', transform: panelHtml });
    } else {
      proxy(req, res);
    }
  });

  const shutdown = async () => {
    clearTimeout(timer);
    status = 'duraklatildi';
    try {
      if (busy) await busy;
      if (sim) await sim.stop();
    } finally {
      process.exit();
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown); // terminal penceresi kapatılınca

  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `${LIVE_PORT} portu dolu. Simülasyon zaten açık olabilir.` : e);
    process.exit(1);
  });
  server.listen(LIVE_PORT, '127.0.0.1', () => {
    console.log(`🧪 Canlı simülasyon:  http://localhost:${LIVE_PORT}`);
    console.log('   Gerçek verin kullanılmaz. Kapatmak için Ctrl + C');
    reset();
  });
}

(FAST ? runFast() : runLive()).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
