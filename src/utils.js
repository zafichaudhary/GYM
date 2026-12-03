const crypto = require('crypto');

const SESSION_SECRET = process.env.SESSION_SECRET || 'gym-local-dev-secret-change-in-prod';

/**
 * Normalize Pakistani mobile/WhatsApp numbers to 923XXXXXXXXX format.
 */
function normalizePakistanPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('92') && digits.length >= 12) {
    return digits.slice(0, 12);
  }
  if (digits.startsWith('03') && digits.length >= 11) {
    return '92' + digits.slice(1, 11);
  }
  if (digits.startsWith('3') && digits.length === 10) {
    return '92' + digits;
  }
  return digits;
}

function formatPKR(amount) {
  const num = Number(amount || 0);
  return 'Rs. ' + num.toLocaleString('en-PK');
}

function daysUntil(targetYmd, todayYmd) {
  const t1 = new Date(targetYmd + 'T00:00:00Z').getTime();
  const t0 = new Date(todayYmd + 'T00:00:00Z').getTime();
  return Math.round((t1 - t0) / (24 * 60 * 60 * 1000));
}

function buildWhatsAppLink(phone, message) {
  const cleanPhone = normalizePakistanPhone(phone);
  const encoded = encodeURIComponent(message || '');
  return `https://wa.me/${cleanPhone}?text=${encoded}`;
}

async function sendWhatsAppCloudMessage(phone, message) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const cleanPhone = normalizePakistanPhone(phone);
  const waLink = buildWhatsAppLink(cleanPhone, message);

  if (!token || !phoneNumberId || !cleanPhone) {
    return { delivered: false, mode: 'WA_LINK', waLink };
  }

  try {
    const https = require('https');
    const body = JSON.stringify({
      messaging_product: 'whatsapp',
      to: cleanPhone,
      type: 'text',
      text: { body: message },
    });

    const result = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'graph.facebook.com',
          path: `/v20.0/${phoneNumberId}/messages`,
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => resolve({ statusCode: res.statusCode, data }));
        }
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });

    const ok = result.statusCode >= 200 && result.statusCode < 300;
    return { delivered: ok, mode: ok ? 'CLOUD_API' : 'WA_LINK', waLink, raw: result.data };
  } catch (err) {
    return { delivered: false, mode: 'WA_LINK', waLink, error: err.message };
  }
}

function signSession(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function getBaseUrl(req) {
  if (process.env.APP_BASE_URL && process.env.APP_BASE_URL.trim()) {
    return process.env.APP_BASE_URL.trim().replace(/\/$/, '');
  }
  if (!req) return 'http://localhost:' + (process.env.PORT || 3000);
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

module.exports = {
  normalizePakistanPhone,
  formatPKR,
  daysUntil,
  buildWhatsAppLink,
  sendWhatsAppCloudMessage,
  signSession,
  verifySession,
  getBaseUrl,
};
