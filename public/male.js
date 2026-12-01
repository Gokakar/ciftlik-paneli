// Kilo grafiği (erkek ve buzağı), besi hayvanında canlı ağırlık artışı ve erkekte et/yağ oranı.
// Yardımcılar app.js ve herd.js'te tanımlıdır.

const WEIGHT_COLOR = '#2a78d6';
const MILK_COLOR = '#1f7a4d';
const COMPOSITION_PARTS = [
  ['meat_percent', 'Et', '#e34948'],
  ['fat_percent', 'Yağ', '#eda100'],
  ['other_percent', 'Kemik ve diğer', '#cbd5e1'],
];
const METHOD_LABELS = {
  ultrason: 'Ultrason ölçümü',
  karkas: 'Kesim sonrası karkas',
  uzman: 'Uzman değerlendirmesi',
};

// ---- Canlı ağırlık artışı (besi rasyonu bölümünde) ----
function gainTiles(gain) {
  if (!gain) return '<p class="text-slate-500 text-sm mb-3">Canlı ağırlık artışı için en az iki tartım gerekir.</p>';
  const tile = (title, g) => `
    <div class="rounded-lg p-3 ${g.daily_kg < 0 ? 'bg-red-50 text-red-700' : 'bg-sky-50 text-sky-800'}">
      <div class="text-xs">${title}</div>
      <div class="text-lg font-bold">${g.daily_kg > 0 ? '+' : ''}${g.daily_kg} kg/gün</div>
      <div class="text-xs">${g.days} günde ${g.kg > 0 ? '+' : ''}${g.kg} kg (${trDate(g.from)} – ${trDate(g.to)})</div>
    </div>`;
  return `
    <p class="text-sm font-semibold mb-2">Canlı ağırlık artışı</p>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
      ${tile('Son iki tartım arası', gain.last)}${tile('Tüm tartımlar', gain.total)}
    </div>
    ${gain.last.daily_kg <= 0 ? '<p class="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2 text-sm mb-3">Hayvan son dönemde kilo almadı. Tartımı, yemini ve sağlığını kontrol edin.</p>' : ''}
    <p class="text-sm font-semibold mb-2">Günlük yem miktarı</p>`;
}

// ---- Kilo grafiği ----
function weightChartSection(cow) {
  const list = cow.weight_history; // en yeni başta
  const last = list[0];
  const first = list[list.length - 1];
  let summary = '';
  if (list.length > 1) {
    const days = (Date.parse(last.weighed_date) - Date.parse(first.weighed_date)) / 86400000;
    const gain = Math.round(((last.weight_kg - first.weight_kg) / days) * 100) / 100;
    summary = `Günlük ortalama değişim: <b>${gain > 0 ? '+' : ''}${gain} kg</b> (${trDate(first.weighed_date)} – ${trDate(last.weighed_date)})`;
  } else if (last) {
    summary = 'Günlük değişimin hesaplanması için en az iki tartım gerekir.';
  }
  return `
    <div class="card">
      <div class="flex items-baseline justify-between gap-2 mb-1">
        ${sectionTitle('chart', 'Kilo Gelişimi (kg)')}
        ${last ? `<b class="text-lg">${last.weight_kg} kg</b>` : ''}
      </div>
      ${last ? `<p class="text-sm text-slate-600 mb-3">${summary}</p>
        <div class="chart-box"><canvas id="trendChart" role="img" aria-label="Kilo grafiği. Değerler Kilo sekmesinde listelenir."></canvas></div>`
      : `<p class="empty">Henüz kilo kaydı yok.${cow.exit_type ? '' : ' "Kilo gir" ile ilk tartımı ekleyin.'}</p>`}
    </div>`;
}

// Üzerine gelinen tartımı gösteren dikey çizgi
const crosshairPlugin = {
  id: 'crosshair',
  beforeDatasetsDraw(c) {
    const active = c.tooltip && c.tooltip.getActiveElements()[0];
    if (!active) return;
    const { ctx, chartArea } = c;
    ctx.save();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(active.element.x, chartArea.top);
    ctx.lineTo(active.element.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

const weightChartConfig = (history) => timeChartConfig({
  points: [...history].reverse().map((w) => ({ x: Date.parse(w.weighed_date), y: w.weight_kg })),
  label: 'Kilo',
  unit: 'kg',
  color: WEIGHT_COLOR,
});

// Süt ve kilo grafiği. Kayıtlar düzensiz aralıklı olabildiği için yatay eksen gerçek zamana göre ölçeklenir
function timeChartConfig({ points, label, unit, color }) {
  const day = 86400000;
  const many = points.length > 20; // çok kayıtta noktalar yalnızca üzerine gelince görünür
  const dateText = (ms) => new Date(ms).toLocaleDateString('tr-TR', { timeZone: 'UTC', day: 'numeric', month: 'short', year: '2-digit' });
  const min = points[0].x;
  const max = points[points.length - 1].x;
  const single = min === max;
  const step = Math.max(1, Math.ceil((max - min) / day / 5)) * day;
  return {
    type: 'line',
    data: {
      datasets: [{
        label,
        data: points,
        borderColor: color,
        backgroundColor: color + '1a',
        borderWidth: 2,
        borderCapStyle: 'round',
        borderJoinStyle: 'round',
        fill: true,
        pointRadius: many ? 0 : 5,
        pointHoverRadius: 6,
        pointHitRadius: 14,
        pointBackgroundColor: color,
        pointHoverBackgroundColor: color,
        pointHoverBorderColor: '#ffffff',
        pointBorderColor: '#ffffff',
        pointBorderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      clip: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: (items) => `${items[0].parsed.y} ${unit}`,
            label: (item) => dateText(item.parsed.x),
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: single ? min - day : min,
          max: single ? max + day : max,
          grid: { display: false },
          ticks: { stepSize: single ? day : step, maxRotation: 0, autoSkip: true, callback: (v) => dateText(v) },
        },
        y: { grace: '15%', grid: { color: '#e2e8f0' }, ticks: { precision: 0 } },
      },
    },
    plugins: [crosshairPlugin],
  };
}

// ---- Et / yağ oranı ----
function compositionSection(cow) {
  const [last, ...older] = cow.body_compositions;
  const addButton = `<button onclick="openComposition(${cow.id})" class="link-btn">+ Ölçüm Ekle</button>`;
  const header = `
    <div class="card-head">
      ${sectionTitle('chart', 'Et / Yağ Oranı')}${addButton}
    </div>`;
  if (!last) {
    return `<div class="card">${header}
      <p class="empty">Henüz ölçüm yok. Bu oran yalnızca kiloya bakılarak bilinemez. Ultrason, karkas veya uzman değerlendirmesinden gelen yüzdeleri girin.</p>
    </div>`;
  }
  const parts = COMPOSITION_PARTS.filter(([key]) => last[key] > 0);
  const label = parts.map(([key, name]) => `${name} %${last[key]}`).join(', ');
  return `
    <div class="card">${header}
      <p class="mb-3"><b class="text-2xl">${last.meat_fat_ratio} : 1</b> <span class="text-sm text-slate-600">et / yağ (1 birim yağa ${last.meat_fat_ratio} birim et)</span></p>
      <div class="flex gap-0.5 h-2 mb-3" role="img" aria-label="${label}">
        ${parts.map(([key, name, color], i) => `<span title="${name} %${last[key]}" class="${i === 0 ? 'rounded-l-full' : ''} ${i === parts.length - 1 ? 'rounded-r-full' : ''}" style="flex:${last[key]} 1 0;background:${color}"></span>`).join('')}
      </div>
      <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm mb-2">
        ${parts.map(([key, name, color]) => `<span class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-sm" style="background:${color}"></span>${name} <b>%${last[key]}</b></span>`).join('')}
      </div>
      <p class="text-xs text-slate-500">${METHOD_LABELS[last.method]} · ${trDate(last.measured_date)}. Kemik ve diğer, kalan paydır.</p>
      ${older.length ? `<div class="mt-3 max-h-40 overflow-y-auto">${older.map((m) => `
        <div class="border-t py-1.5 text-sm flex flex-wrap justify-between gap-2">
          <span>${trDate(m.measured_date)} · ${METHOD_LABELS[m.method]}</span>
          <span>Et %${m.meat_percent} · Yağ %${m.fat_percent} · <b>${m.meat_fat_ratio} : 1</b></span>
        </div>`).join('')}</div>` : ''}
    </div>`;
}

function openComposition(cowId) {
  showModal('Et / Yağ Ölçümü', `
    ${pastDateField('Ölçüm Tarihi *', 'measured_date', true, today())}
    ${field('Et (kas) oranı % *', 'meat_percent', 'number', true)}
    ${field('Yağ oranı % *', 'fat_percent', 'number', true)}
    ${selectField('Yöntem *', 'method', [['', '— Seçiniz —'], ...Object.entries(METHOD_LABELS)])}
    <p class="text-xs text-slate-500 mb-2">İki yüzde de aynı ölçümden ve aynı bütün üzerinden (ör. karkas) olmalı. Ultrasonun verdiği yağ kalınlığı (mm) veya mermerleşme değeri, yağ oranı yerine girilmez.</p>
    ${btn('Kaydet', 'saveComposition')}
  `);
  document.getElementById('saveComposition').onclick = () =>
    saveAndRefresh('POST', '/api/composition', {
      cow_id: cowId,
      ...formData(['measured_date', 'meat_percent', 'fat_percent', 'method']),
    });
}
