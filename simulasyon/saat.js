// Yalnızca simülasyon sunucusuna yüklenir (node -r saat.js): takvimi sanal tarihe çeker.
// Uygulamanın kodu değişmez; "bugün" bilgisini aldığı Date sanal günü döndürür.
const net = require('net');

const RealDate = Date;
const MAX_ELAPSED = 6 * 60 * 60 * 1000; // gün ortasından başlar, kendiliğinden ertesi güne geçmez
let base;
let startedAt;

function setDay(day) {
  base = RealDate.parse(day + 'T12:00:00');
  startedAt = performance.now();
}
const simNow = () => base + Math.min(performance.now() - startedAt, MAX_ELAPSED);

setDay(process.env.SIM_DATE);

global.Date = class extends RealDate {
  constructor(...args) {
    if (args.length) super(...args);
    else super(simNow());
  }
  static now() {
    return simNow();
  }
};

// Sanal sunucuya yalnızca bu bilgisayardan erişilebilsin
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  return listen.call(this, Number(port), '127.0.0.1', ...rest);
};

process.on('message', (msg) => {
  if (!msg || !msg.day) return;
  setDay(msg.day);
  process.send({ day: msg.day });
});
// Simülasyon kapanırsa sunucu arkada açık kalmasın
process.on('disconnect', () => process.exit());
