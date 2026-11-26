// Yapay zeka destekli neden-sonuç raporu.
// Süt düşüşü uyarısı tetiklendiğinde ineğin son verilerini Claude'a gönderir ve
// "olası nedenler + alınacak önlemler" içeren kısa, anlaşılır bir analiz üretir.

const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-4-8';

// API anahtarı yoksa uygulama yine çalışsın — rapor yerine bilgilendirici mesaj döner.
const hasKey = !!process.env.ANTHROPIC_API_KEY;
const client = hasKey ? new Anthropic() : null;

const SYSTEM_PROMPT = `Sen büyükbaş hayvan (süt ineği) sağlığı ve verimliliği konusunda uzman bir veteriner danışmanısın.
Sana bir ineğin son günlerdeki verileri (süt verimi, kilo, sağlık geçmişi) ve kilosuna göre önerilen yem rasyonu verilecek.
İnekte süt veriminde belirgin bir düşüş tespit edildi.

Görevin: verilere dayanarak "Bu düşüşün olası nedenleri neler olabilir ve ne gibi önlemler alınmalı?"
sorusunu yanıtlamak. Kısa, net ve çiftçinin anlayacağı sade bir Türkçe kullan.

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
 * @param {{cow: object, records: object[], health: object[]}} context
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
    max_tokens: 1500,
    system: SYSTEM_PROMPT,
    thinking: { type: 'adaptive' },
    messages: [{ role: 'user', content: userContent }],
  });

  const textBlock = response.content.find((b) => b.type === 'text');
  return textBlock ? textBlock.text : 'Rapor içeriği alınamadı.';
}

// İnek bağlamını okunabilir bir metne çevirir.
function buildPrompt({ cow, records, health, feedPlan }) {
  const lines = [];
  lines.push(`İNEK PROFİLİ`);
  lines.push(`- Küpe No: ${cow.tag_number}${cow.name ? ' (' + cow.name + ')' : ''}`);
  if (cow.gender) lines.push(`- Cinsiyet: ${cow.gender === 'erkek' ? 'Erkek' : 'Dişi'}`);
  if (cow.breed) lines.push(`- Irk: ${cow.breed}`);
  if (cow.current_weight) lines.push(`- Güncel Kilo: ${cow.current_weight} kg`);
  lines.push(`- Güncel Sağlık Durumu: ${cow.health_status}`);

  lines.push(`\nSON GÜNLERİN VERİLERİ (tarih | süt L | kilo kg):`);
  for (const r of records) {
    lines.push(`- ${r.record_date} | ${fmt(r.milk_liters)} | ${fmt(r.weight_kg)}`);
  }

  if (feedPlan) {
    lines.push(
      `\nÖNERİLEN GÜNLÜK YEM RASYONU (canlı ağırlığın %${feedPlan.dm_percent}'i = ${feedPlan.dm_target_kg} kg kuru madde):`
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
        }`
      );
    }
  } else {
    lines.push(`\nSAĞLIK GEÇMİŞİ: Kayıt yok.`);
  }

  return lines.join('\n');
}

const fmt = (v) => (v == null ? '-' : v);

module.exports = { generateReport };
