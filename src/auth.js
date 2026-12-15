// Erişim denetimi.
//   Panel:   PANEL_PASSWORD varsa her yerden şifreyle girilir. Yoksa panel yalnızca bu bilgisayardan açılır.
//   Cihazlar: sensör ve sağım kapısı uçları DEVICE_API_KEY ile ("X-Api-Key" başlığı) çağrılır.
//            Anahtar yoksa yalnızca bu bilgisayardan çağrılabilir. Panele giriş yapmış kullanıcı da çağırabilir.
const crypto = require('crypto');
const express = require('express');

const PANEL_PASSWORD = process.env.PANEL_PASSWORD || '';
const DEVICE_API_KEY = process.env.DEVICE_API_KEY || '';

const COOKIE = 'oturum';
const SESSION_DAYS = 30;
const MAX_FAILED = 5; // bu kadar hatalı denemeden sonra bekletilir
const LOCK_MS = 60 * 1000;

// Oturum anahtarı şifreden türetilir: şifre değişince eski oturumlar geçersiz olur
const signingKey = crypto.createHash('sha256').update('ciftlik-panel-oturum:' + PANEL_PASSWORD).digest();
const sign = (value) => crypto.createHmac('sha256', signingKey).update(value).digest('hex');

// Uzunluk farkı da sızdırmadan karşılaştırır
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLocal = (req) => LOCAL_ADDRESSES.has(req.socket.remoteAddress);

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function newSession() {
  const expires = String(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  return `${expires}.${sign(expires)}`;
}

function hasSession(req) {
  if (!PANEL_PASSWORD) return false;
  const token = readCookie(req, COOKIE);
  if (!token) return false;
  const [expires, signature] = token.split('.');
  return !!signature && Number(expires) > Date.now() && safeEqual(signature, sign(expires));
}

const canUsePanel = (req) => (PANEL_PASSWORD ? hasSession(req) : isLocal(req));

function denyPanel(res) {
  if (PANEL_PASSWORD) return res.status(401).json({ error: 'Oturum açmanız gerekiyor', loginRequired: true });
  return res.status(403).json({
    error: 'Panel yalnızca bu bilgisayardan açılabilir. Başka cihazdan girmek için .env dosyasına PANEL_PASSWORD ekleyin.',
  });
}

// Panelin API uçları için
function requirePanel(req, res, next) {
  if (canUsePanel(req)) return next();
  denyPanel(res);
}

// Sensör ve sağım kapısı uçları için
function requireDevice(req, res, next) {
  const key = req.get('X-Api-Key');
  if (DEVICE_API_KEY && key && safeEqual(key, DEVICE_API_KEY)) return next();
  if (canUsePanel(req)) return next();
  if (!DEVICE_API_KEY && isLocal(req)) return next();
  const error = DEVICE_API_KEY
    ? 'Geçersiz veya eksik cihaz anahtarı (X-Api-Key)'
    : 'Cihaz anahtarı tanımlı değil; bu uç yalnızca bu bilgisayardan çağrılabilir. .env dosyasına DEVICE_API_KEY ekleyin.';
  // Sağım kapısı yanıt alamazsa sütü ayırmalıdır; ret yanıtı da aynı şeyi söyler
  res.status(401).json({ error, action: 'DIVERT_MILK', alert: true, reason: error });
}

// Hatalı şifre denemelerini adres başına sınırlar
const failures = new Map(); // adres -> { count, until }
function loginBlocked(ip) {
  const f = failures.get(ip);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}
function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count++;
  if (f.count >= MAX_FAILED) Object.assign(f, { count: 0, until: Date.now() + LOCK_MS });
  failures.set(ip, f);
}

const cookie = (value, maxAgeSeconds) =>
  `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;

const router = express.Router();

// Panel açılırken: giriş gerekiyor mu, oturum açık mı?
router.get('/', (req, res) => {
  res.json({ passwordEnabled: !!PANEL_PASSWORD, allowed: canUsePanel(req) });
});

router.post('/login', (req, res) => {
  if (!PANEL_PASSWORD) return res.status(400).json({ error: 'Panel şifresi tanımlı değil' });
  const wait = loginBlocked(req.ip);
  if (wait) return res.status(429).json({ error: `Çok fazla hatalı deneme. ${wait} saniye sonra tekrar deneyin.` });
  const password = req.body && req.body.password;
  if (typeof password !== 'string' || !safeEqual(password, PANEL_PASSWORD)) {
    recordFailure(req.ip);
    return res.status(401).json({ error: 'Şifre yanlış', loginRequired: true });
  }
  failures.delete(req.ip);
  res.setHeader('Set-Cookie', cookie(newSession(), SESSION_DAYS * 24 * 60 * 60));
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  res.setHeader('Set-Cookie', cookie('', 0));
  res.json({ ok: true });
});

module.exports = { router, requirePanel, requireDevice, PANEL_PASSWORD, DEVICE_API_KEY };
