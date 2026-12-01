// Yapay zeka destekli neden-sonuç raporu.
// Süt düşüşü veya davranış uyarısı tetiklendiğinde hayvanın son verilerini Claude'a gönderir ve
// "olası nedenler + alınacak önlemler" içeren kısa, anlaşılır bir analiz üretir.

const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-4-8';

// API anahtarı yoksa uygulama yine çalışsın — rapor yerine bilgilendirici mesaj döner.
const hasKey = !!process.env.ANTHROPIC_API_KEY;
const client = hasKey ? new Anthropic() : null;

const SYSTEM_PROMPT = `Sen büyükbaş hayvan sağlığı ve verimliliği konusunda uzman bir veteriner danışmanısın.
Sana bir hayvanın uyarı nedeni, son günlerdeki verileri (süt verimi, yatma ve yemlikte geçirme süresi), periyodik tartımları, sağlık geçmişi,
kendi ortalamasından davranış sapmaları, aktif antibiyotik arınma durumu, gebelik durumu ve yem rasyonu verilecek.
Uyarı nedeni ani süt düşüşü, 30 günlük kademeli süt düşüşü veya yatma/yemlik süresinde sapma olabilir.

Görevin: verilere dayanarak "Bu durumun olası nedenleri neler olabilir ve ne gibi önlemler alınmalı?"
sorusunu yanıtlamak. Kısa, net ve çiftçinin anlayacağı sade bir Türkçe kullan.

"DAVRANIŞ SAPMALARI" bölümü varsa raporda mutlaka değerlendir. Yatma ve yemlik sürelerini öncelikle hayvanın kendi
önceki günleriyle karşılaştır. Genel referans olarak yetişkin süt ineği günde yaklaşık 10–14 saat yatar, 3–5 saat
yemlikte kalır; bunu buzağı ve besi hayvanı için kullanma. Bu değişimleri, gebelik dönemini (doğuma yaklaşınca
süt doğal olarak azalır), yakın zamandaki doğumu, laktasyonun ilerlemesini ve devam eden tedaviyi birlikte değerlendir. "-" ölçüm yok demektir, sıfır değildir.

Yanıtını şu Markdown yapısında ver:
## Olası Nedenler
- (madde madde, verilerle ilişkilendirerek)

## Önerilen Önlemler
- (uygulanabilir, somut adımlar)

## Aciliyet
(Düşük / Orta / Yüksek — tek kelime ve tek cümlelik gerekçe)

Kesin teşhis koymadığını, gerçek bir muayene için veterinere başvurulması gerektiğini uygun bir yerde belirt.
Uydurma veri ekleme; yalnızca verilen bilgilere dayan.`;

/**
 * @param {{alert: object, cow: object, records: object[], activity: object, health: object[], feed: object,
 *          withdrawal: object|null, meatWithdrawal: object|null, lastCalving: string|null, pregnancy: object, weights: object[]}} context
 * @returns {Promise<string>} Markdown formatında analiz raporu
 */
async function generateReport(context) {
  const userContent = buildPrompt(context);

  if (!client) {
    return (
      '> ⚠️ **Yapay zeka raporu üretilemedi:** `ANTHROPIC_API_KEY` tanımlı değil.\n\n' +
      'Rapor üretmek için `.env` dosyasına API anahtarınızı ekleyin. ' +
      'Tespit edilen ham veriler:\n\n```\n' +
      userContent +
      '\n```'
    );
  }

  const response = await client.messages.create({
    model: MODEL,
    max_tokens: 16000, // düşünme payı dahil üst sınır; rapor yarıda kesilmesin
    system: SYSTEM_PROMPT,
    thinking: { type: 'adaptive' },
    messages: [{ role: 'user', content: userContent }],
  });

  const textBlock = response.content.find((b) => b.type === 'text');
  return textBlock ? textBlock.text : 'Rapor içeriği alınamadı.';
}

const STATUS_LABELS = { lactating: 'Sağmal', dry: 'Kuruda', heifer: 'Düve', calf: 'Buzağı', fattening: 'Besi' };
const METRIC_LABELS = { lying_hours: 'Yatma süresi', feeding_hours: 'Yemlikte geçirilen süre' };

function alertText(a) {
  if (a.alert_type === 'activity') return `${a.record_date}: yatma veya yemlik süresinde belirgin sapma${a.cause === 'heat_or_health' ? ' (hayvan kızgınlıkta da olabilir)' : ''}`;
  if (a.alert_type === 'milk_trend') {
    return `Uzun vadeli (30 günlük) verim düşüşü, ${a.record_date} tarihine kadar: ilk 10 gün ort. ${a.avg_previous} L, son 10 gün ort. ${a.current_milk} L (%${a.drop_percent} düşüş)`;
  }
  return `${a.record_date}: ani süt düşüşü, ${a.current_milk} L (önceki ort. ${a.avg_previous} L, %${a.drop_percent} düşüş)`;
}

// Hayvanın bağlamını okunabilir bir metne çevirir.
function buildPrompt({ alert, cow, records, activity, health, feed, withdrawal, meatWithdrawal, lastCalving, pregnancy, weights }) {
  const lines = [];
  lines.push(`UYARI NEDENİ\n- ${alertText(alert)}`);
  lines.push(`\nHAYVAN PROFİLİ`);
  lines.push(`- Küpe No: ${cow.tag_number}${cow.name ? ' (' + cow.name + ')' : ''}`);
  if (cow.gender) lines.push(`- Cinsiyet: ${cow.gender === 'male' ? 'Erkek' : 'Dişi'}`);
  if (cow.status) lines.push(`- Dönem: ${STATUS_LABELS[cow.status]}`);
  if (cow.age_days != null) lines.push(`- Yaş: ${cow.age_days} gün`);
  if (cow.breed) lines.push(`- Irk: ${cow.breed}`);
  if (cow.current_weight) lines.push(`- Güncel Kilo: ${cow.current_weight} kg`);
  lines.push(`- Güncel Sağlık Durumu: ${cow.health_status}`);
  if (cow.gender !== 'male') {
    lines.push(`- Gebelik Durumu: ${pregnancyText(pregnancy)}`);
    if (lastCalving) lines.push(`- Son Doğum: ${lastCalving}`);
    lines.push(`- Aktif Antibiyotik / Süt Arınması: ${withdrawalText(withdrawal)}`);
  }
  lines.push(`- Aktif Antibiyotik / Kesim Arınması: ${withdrawalText(meatWithdrawal)}`);

  if (activity.deviations.length) {
    lines.push(`\nDAVRANIŞ SAPMALARI (${activity.date}, hayvanın kendi önceki 14 günlük ortalamasına göre):`);
    for (const d of activity.deviations) {
      const percent = d.diff_percent == null ? '' : `, %${Math.abs(d.diff_percent)}`;
      lines.push(
        `- ${METRIC_LABELS[d.metric]}: ${d.current} saat (ortalama ${d.average} saat; ${Math.abs(d.diff_hours)} saat${percent} ${
          d.diff_hours > 0 ? 'artış' : 'azalış'
        })`
      );
    }
  }

  lines.push(`\nSON GÜNLERİN VERİLERİ (tarih | süt L | yatma saat | yemlik saat):`);
  for (const r of records) {
    lines.push(
      `- ${r.record_date} | ${cow.gender === 'male' ? '-' : fmt(r.milk_liters)} | ${fmt(r.lying_hours)} | ${fmt(r.feeding_hours)}`
    );
  }

  if (weights.length) {
    lines.push(`\nSON TARTIMLAR (tarih | kilo kg):`);
    for (const w of weights) lines.push(`- ${w.weighed_date} | ${w.weight_kg}`);
  }

  const feedPlan = feed.plan;
  if (feed.message) lines.push(`\nYEM: ${feed.message}.`);
  if (feed.note) lines.push(`\nYEM NOTU: ${feed.note}.`);
  if (feedPlan) {
    lines.push(
      `\nHESAPLANAN GÜNLÜK YEM, ${feed.ration_label} (canlı ağırlığın %${feedPlan.dm_percent}'i = ${feedPlan.dm_target_kg} kg kuru madde):`
    );
    for (const it of feedPlan.items) {
      lines.push(`- ${it.name}: ${it.fresh_kg} kg yaş (${it.dm_kg} kg kuru madde, karışımın %${it.ration_percent}'i)`);
    }
  }

  if (health && health.length) {
    lines.push(`\nSAĞLIK GEÇMİŞİ (son kayıtlar):`);
    for (const h of health) {
      lines.push(
        `- ${h.event_date}: ${h.diagnosis}${h.treatment ? ' | Tedavi: ' + h.treatment : ''} | ${
          h.is_resolved ? 'İyileşti' : 'Devam ediyor'
        }${h.is_antibiotic ? ' | Antibiyotik, arınma bitişi: süt ' + fmt(h.milk_withdrawal_until) + ', kesim ' + fmt(h.meat_withdrawal_until) : ''}`
      );
    }
  } else {
    lines.push(`\nSAĞLIK GEÇMİŞİ: Kayıt yok.`);
  }

  return lines.join('\n');
}

function withdrawalText(w) {
  return w ? `VAR, ${w.until} tarihine kadar (${w.diagnosis}${w.treatment ? ', ' + w.treatment : ''})` : 'Yok';
}

function pregnancyText(p) {
  if (p.status === 'gebe') {
    const when =
      p.days_to_calving >= 0 ? `${p.days_to_calving} gün kaldı` : `${-p.days_to_calving} gün geçti`;
    return `Gebe (tohumlama ${p.insemination_date}, beklenen doğum ${p.expected_calving_date}, ${when})`;
  }
  if (p.status === 'bekliyor') return `${p.insemination_date} tarihinde tohumlandı, sonuç bekleniyor`;
  if (p.status === 'bos') return 'Gebe değil';
  return 'Kayıt yok';
}

const fmt = (v) => (v == null ? '-' : v);

module.exports = { generateReport };
