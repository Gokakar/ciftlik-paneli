// Uygulama giriş noktası — Express sunucusu.
require('dotenv').config();
const path = require('path');
const express = require('express');

const cowsRouter = require('./routes/cows');
const dailyRouter = require('./routes/dailyRecords');
const { LOOKBACK_DAYS, DROP_THRESHOLD, resumePendingReports } = require('./services/milkAnalysis');
const auth = require('./auth');
const { CALF_AGE_DAYS } = require('./services/animalStatus');
const { COLOSTRUM_DAYS } = require('./services/calving');
const { refreshDueDates } = require('./services/reproduction');
const { MILK_MAX_LITERS } = require('./routes/dailyRecords');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// Erişim denetimi (bkz. auth.js): giriş uçları herkese açık, cihaz uçları anahtarla, diğerleri panel oturumuyla
app.use('/api/auth', auth.router);
app.use('/api/milking-gate', auth.requireDevice, require('./routes/milkingGate'));
app.use('/api/sensors', auth.requireDevice, require('./routes/sensors'));
app.use('/api', auth.requirePanel);

// Panel yapılandırmasını (eşik değerleri, AI durumu) istemciye bildir
app.get('/api/config', (req, res) => {
  res.json({
    lookbackDays: LOOKBACK_DAYS,
    dropThresholdPercent: Math.round(DROP_THRESHOLD * 100),
    calfAgeDays: CALF_AGE_DAYS,
    colostrumDays: COLOSTRUM_DAYS,
    milkMaxLiters: MILK_MAX_LITERS,
    aiEnabled: !!process.env.ANTHROPIC_API_KEY,
    model: process.env.ANTHROPIC_MODEL || 'claude-opus-4-8',
  });
});

app.use('/api/cows', cowsRouter);
app.use('/api/daily', dailyRouter);
app.use('/api/feed', require('./routes/feed'));
app.use('/api/reproduction', require('./routes/reproduction'));
app.use('/api/pedigree', require('./routes/pedigree'));
app.use('/api/vaccinations', require('./routes/vaccinations'));
app.use('/api/tasks', require('./routes/tasks'));
app.use('/api/weights', require('./routes/weights'));
app.use('/api/composition', require('./routes/bodyComposition'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/reports', require('./routes/reports'));

refreshDueDates(); // eski kayıtlarda beklenen doğum tarihleri ırka göre güncellensin
resumePendingReports(); // kapanma sırasında yarım kalan yapay zeka raporları yeniden hazırlansın
const reportService = require('./services/reportService');
reportService.resumePendingSummaries();
const reportsScheduled = reportService.startScheduler(); // günlük 20:00, aylık ve yıllık dönem sonunda

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🐄 Çiftlik paneli çalışıyor:  http://localhost:${PORT}`);
  console.log(
    `   Uyarı eşiği: %${Math.round(DROP_THRESHOLD * 100)} düşüş, ${LOOKBACK_DAYS} günlük ortalamaya göre`
  );
  console.log(
    `   Panel erişimi: ${auth.PANEL_PASSWORD ? 'şifreyle, her cihazdan' : 'yalnızca bu bilgisayardan (başka cihaz için .env içine PANEL_PASSWORD ekleyin)'}`
  );
  console.log(
    `   Cihaz uçları: ${auth.DEVICE_API_KEY ? 'X-Api-Key anahtarıyla' : 'yalnızca bu bilgisayardan (.env içinde DEVICE_API_KEY yok)'}`
  );
  console.log(`   Otomatik raporlar: ${reportsScheduled ? 'açık (günlük 20:00, aylık ve yıllık dönem bitince)' : 'kapalı (REPORT_SCHEDULE=off)'}`);
  console.log(
    `   Yapay zeka: ${process.env.ANTHROPIC_API_KEY ? 'aktif (' + (process.env.ANTHROPIC_MODEL || 'claude-opus-4-8') + ')' : 'devre dışı — ANTHROPIC_API_KEY yok'}`
  );
});
