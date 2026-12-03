process.env.SQLITE_PATH = ':memory:';
process.env.ADMIN_PASSWORD = 'test-password-123';
process.env.CRON_SECRET = 'test-cron-secret';
process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret';

const assert = require('assert');
const http = require('http');
const app = require('../src/app');
const db = require('../src/db');

function request(port, method, path, body = null, cookie = '') {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, json, text: data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  await db.initDb();
  const server = app.listen(0);
  const { port } = server.address();

  try {
    // 1. Unauthenticated dashboard is blocked
    const unauth = await request(port, 'GET', '/api/dashboard');
    assert.strictEqual(unauth.status, 401, 'Unauthenticated dashboard should return 401');

    // 2. Login succeeds
    const login = await request(port, 'POST', '/api/auth/login', { password: 'test-password-123' });
    assert.strictEqual(login.status, 200, 'Login should succeed');
    const cookie = (login.headers['set-cookie'] || [])[0].split(';')[0];
    assert.ok(cookie.includes('gym_session='), 'Should set gym_session cookie');

    // 3. Dashboard loads with PKR settings and plans
    const dash = await request(port, 'GET', '/api/dashboard', null, cookie);
    assert.strictEqual(dash.status, 200);
    assert.strictEqual(dash.json.settings.currency, 'PKR');
    assert.ok(dash.json.plans.length >= 4, 'Should seed 4 PKR plans');

    // 4. Create new member with PENDING status
    const createRes = await request(
      port,
      'POST',
      '/api/members',
      {
        name: 'Ali Raza',
        phone: '03001239876',
        plan_id: dash.json.plans[0].id,
        payment_method: 'JazzCash',
        status: 'PENDING',
      },
      cookie
    );
    assert.strictEqual(createRes.status, 201);
    assert.strictEqual(createRes.json.member.phone, '923001239876', 'Phone should normalize to 923...');
    const renewToken = createRes.json.member.renew_token;

    // 5. Public renewal portal GET & submit online JazzCash TID
    const pubGet = await request(port, 'GET', `/api/public/renew/${renewToken}`);
    assert.strictEqual(pubGet.status, 200);
    assert.strictEqual(pubGet.json.member.name, 'Ali Raza');

    const pubSubmit = await request(port, 'POST', `/api/public/renew/${renewToken}/submit`, {
      plan_id: dash.json.plans[1].id,
      method: 'JazzCash',
      category: 'WALLET',
      reference_id: 'JC-77665544',
      proof_note: 'Paid via JazzCash app',
    });
    assert.strictEqual(pubSubmit.status, 200);
    assert.strictEqual(pubSubmit.json.status, 'VERIFYING');

    // 6. Admin verifies online payment -> flips to PAID
    const verifyRes = await request(
      port,
      'POST',
      `/api/payments/${pubSubmit.json.payment_id}/verify`,
      { action: 'approve' },
      cookie
    );
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.json.status, 'PAID');
    assert.strictEqual(verifyRes.json.member.status, 'PAID');

    // 7. Payment gateway webhook auto-marks PAID
    const whRes = await request(port, 'POST', '/api/webhooks/payment', {
      secret: 'test-webhook-secret',
      renew_token: renewToken,
      plan_id: dash.json.plans[0].id,
      method: 'Safepay',
      reference_id: 'SF-112233',
    });
    assert.strictEqual(whRes.status, 200);
    assert.strictEqual(whRes.json.status, 'PAID');

    // 8. Daily cron endpoint runs cleanly
    const cronRes = await request(port, 'GET', '/api/cron/daily?secret=test-cron-secret');
    assert.strictEqual(cronRes.status, 200);
    assert.strictEqual(cronRes.json.ok, true);
    assert.ok(cronRes.json.reportResult.reportMessage.includes('Daily 08:00 AM Report'));

    // 9. Static pages serve HTML
    const homeHtml = await request(port, 'GET', '/');
    assert.strictEqual(homeHtml.status, 200);
    assert.ok(homeHtml.text.includes('Gym Automation System'));

    const renewHtml = await request(port, 'GET', `/renew/${renewToken}`);
    assert.strictEqual(renewHtml.status, 200);
    assert.ok(renewHtml.text.includes('Online Gym Fee'));

    // 10. Settings update (tests boolean toggles in DB)
    const setRes = await request(
      port,
      'PUT',
      '/api/settings',
      {
        ...dash.json.settings,
        gym_name: 'Lahore Fitness Club',
        auto_reminder_enabled: true,
        auto_daily_report_enabled: false,
        auto_expire_enabled: true,
      },
      cookie
    );
    assert.strictEqual(setRes.status, 200);
    assert.strictEqual(setRes.json.settings.gym_name, 'Lahore Fitness Club');

    console.log('ALL SMOKE TESTS PASSED (10/10)');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
