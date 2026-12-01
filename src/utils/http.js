// Servislerin anlamlı HTTP hatası verebilmesi için küçük yardımcılar.

// Servis içinden çağrılır: fail(400, 'mesaj'). data yanıta eklenir (ör. requiresConfirmation)
function fail(status, message, data) {
  throw Object.assign(new Error(message), { status, data });
}

// Route işleyicisini sarar; fail() hatalarını JSON yanıta çevirir
const handle = (fn) => (req, res) => {
  try {
    fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Sunucu hatası', ...err.data });
  }
};

// Form/JSON'dan gelen evet-hayır değeri ("0" ve "false" hayır sayılır)
const toBool = (v) => v === true || v === 1 || v === '1' || v === 'true';

const isEmpty = (v) => v === undefined || v === null || v === '';

// Yalnızca sayı veya sayı yazan metin kabul edilir; diğerleri NaN olur
const toNumber = (v) =>
  typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN;

module.exports = { fail, handle, toBool, isEmpty, toNumber };
