require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');

const db = require('./db');
const automation = require('./automation');
const {
  normalizePakistanPhone,
  formatPKR,
  buildWhatsAppLink,
  sendWhatsAppCloudMessage,
  signSession,
  verifySession,
  getBaseUrl,
} = require('./utils');

const app = express();
app.use(express.json({ limit: '4mb' }));
app.use(cookieParser());

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
app.use(express.static(PUBLIC_DIR));

// Auth & health routes do not need DB initialization to render the login screen
app.post('/api/auth/login', (req, res) => {
  const { password } = req.body || {};
  if (!password || password !== getAdminPassword()) {
    return res.status(401).json({ error: 'Ghalat password! Dobara try karein.' });
  }
  const token = signSession({ role: 'admin', exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  res.cookie('gym_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('gym_session');
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const token = req.cookies && req.cookies.gym_session;
  const session = verifySession(token);
  res.json({
    authenticated: Boolean(session && session.role === 'admin'),
    usingDefaultPassword: !process.env.ADMIN_PASSWORD,
  });
});

// Ensure DB schema + seed are initialized before handling database-backed API requests
app.use('/api', async (req, res, next) => {
  try {
    await db.initDb();
    next();
  } catch (err) {
    console.error('Database init failed:', err);
    res.status(500).json({ error: 'Database initialization failed', detail: err.message });
  }
});

function getAdminPassword() {
  return process.env.ADMIN_PASSWORD || 'admin123';
}

function requireAdmin(req, res, next) {
  const token = req.cookies && req.cookies.gym_session;
  const session = verifySession(token);
  if (!session || session.role !== 'admin') {
    return res.status(401).json({ error: 'Unauthorized. Please login first.' });
  }
  req.admin = session;
  next();
}

function computeNextValidTill(currentValidTill, durationDays) {
  const today = db.getTodayPKT();
  const base = currentValidTill && currentValidTill >= today ? currentValidTill : today;
  return db.addDaysYMD(base, durationDays);
}

/**
 * Shared helper to finalize a payment as PAID, update member status/validity,
 * and prepare/send the WhatsApp confirmation receipt.
 */
async function finalizePaidMembership({
  member,
  plan,
  amount,
  method,
  category,
  referenceId = '',
  proofNote = '',
  existingPaymentId = null,
  extendValidity = true,
  baseUrl = 'http://localhost:3000',
}) {
  const today = db.getTodayPKT();
  const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
  const gymName = settings ? settings.gym_name : 'Iron Fit Gym';

  const durationDays = plan ? Number(plan.duration_days) : 30;
  const planName = plan ? plan.name : member.plan_name;
  const planId = plan ? plan.id : member.plan_id;
  const finalAmount = Number(amount || (plan ? plan.price : member.fee_amount));
  const nextValidTill = extendValidity
    ? computeNextValidTill(member.valid_till, durationDays)
    : member.valid_till;

  if (existingPaymentId) {
    await db.run(
      `UPDATE payments SET status = 'PAID', paid_at = $1, reference_id = COALESCE(NULLIF($2, ''), reference_id) WHERE id = $3`,
      [today, referenceId, existingPaymentId]
    );
  } else {
    await db.run(
      `INSERT INTO payments (
        member_id, member_name, plan_id, plan_name, amount, method, category, reference_id, proof_note, status, paid_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'PAID',$10)`,
      [member.id, member.name, planId, planName, finalAmount, method, category, referenceId, proofNote, today]
    );
  }

  await db.run(
    `UPDATE members
     SET status = 'PAID', plan_id = $1, plan_name = $2, fee_amount = $3, valid_till = $4, payment_method = $5, updated_at = $6
     WHERE id = $7`,
    [planId, planName, finalAmount, nextValidTill, method, new Date().toISOString(), member.id]
  );

  const updatedMember = await db.get('SELECT * FROM members WHERE id = $1', [member.id]);
  const renewUrl = `${baseUrl}/renew/${updatedMember.renew_token}`;

  const receiptMsg =
    `Assalam-o-Alaikum ${updatedMember.name} ✅\n` +
    `Aapki *${gymName}* ki payment *${formatPKR(finalAmount)}* (${method}${referenceId ? ` · Ref: ${referenceId}` : ''}) receive ho gayi hai.\n` +
    `Plan: *${planName}*\n` +
    `Valid Till: *${nextValidTill}*\n` +
    `Status: *PAID*\n` +
    `Digital Card / Renewal Link: ${renewUrl}`;

  const delivery = await sendWhatsAppCloudMessage(updatedMember.phone, receiptMsg);
  await db.run(
    `INSERT INTO notification_logs (member_id, member_name, phone, type, channel, message, status)
     VALUES ($1,$2,$3,'PAID_RECEIPT','WHATSAPP',$4,$5)`,
    [
      updatedMember.id,
      updatedMember.name,
      updatedMember.phone,
      receiptMsg,
      delivery.delivered ? 'SENT_CLOUD_API' : 'PREPARED_WA_LINK',
    ]
  );

  return {
    member: updatedMember,
    receiptMessage: receiptMsg,
    waLink: delivery.waLink,
  };
}

// ==================== PUBLIC RENEWAL PORTAL APIs ====================
app.get('/api/public/renew/:token', async (req, res) => {
  try {
    const member = await db.get('SELECT * FROM members WHERE renew_token = $1', [req.params.token]);
    if (!member) {
      return res.status(404).json({ error: 'Invalid or expired renewal link.' });
    }
    const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
    const plansRes = await db.query('SELECT * FROM plans ORDER BY duration_days ASC');
    const paymentsRes = await db.query(
      'SELECT id, plan_name, amount, method, category, reference_id, status, paid_at, created_at FROM payments WHERE member_id = $1 ORDER BY id DESC LIMIT 10',
      [member.id]
    );

    res.json({
      member: {
        id: member.id,
        name: member.name,
        phone: member.phone,
        plan_id: member.plan_id,
        plan_name: member.plan_name,
        fee_amount: member.fee_amount,
        join_date: member.join_date,
        valid_till: member.valid_till,
        status: member.status,
      },
      gym: {
        gym_name: settings.gym_name,
        owner_whatsapp: settings.owner_whatsapp,
        currency: settings.currency,
        jazzcash_number: settings.jazzcash_number,
        jazzcash_title: settings.jazzcash_title,
        easypaisa_number: settings.easypaisa_number,
        easypaisa_title: settings.easypaisa_title,
        nayapay_sadapay: settings.nayapay_sadapay,
        bank_name: settings.bank_name,
        bank_account_title: settings.bank_account_title,
        bank_iban: settings.bank_iban,
        raast_id: settings.raast_id,
        safepay_checkout_url: settings.safepay_checkout_url,
      },
      plans: plansRes.rows,
      recentPayments: paymentsRes.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/public/renew/:token/submit', async (req, res) => {
  try {
    const member = await db.get('SELECT * FROM members WHERE renew_token = $1', [req.params.token]);
    if (!member) {
      return res.status(404).json({ error: 'Invalid renewal link.' });
    }

    const { plan_id, method, category, reference_id, proof_note, proof_image } = req.body || {};
    if (!method) {
      return res.status(400).json({ error: 'Payment method select karein.' });
    }

    const isCash = category === 'CASH';
    if (!isCash && (!reference_id || String(reference_id).trim().length < 3)) {
      return res.status(400).json({ error: 'Online payment ka Transaction ID (TID / Reference) darj karein.' });
    }

    let plan = null;
    if (plan_id) {
      plan = await db.get('SELECT * FROM plans WHERE id = $1', [Number(plan_id)]);
    }
    const planName = plan ? plan.name : member.plan_name;
    const planId = plan ? plan.id : member.plan_id;
    const amount = plan ? Number(plan.price) : Number(member.fee_amount);

    const paymentStatus = isCash ? 'PENDING' : 'VERIFYING';
    const inserted = await db.run(
      `INSERT INTO payments (
        member_id, member_name, plan_id, plan_name, amount, method, category, reference_id, proof_note, proof_image, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [
        member.id,
        member.name,
        planId,
        planName,
        amount,
        method,
        category || 'WALLET',
        String(reference_id || '').trim(),
        String(proof_note || '').trim(),
        String(proof_image || '').slice(0, 2500000),
        paymentStatus,
      ]
    );

    await db.run(
      `UPDATE members SET status = $1, plan_id = $2, plan_name = $3, fee_amount = $4, payment_method = $5, updated_at = $6 WHERE id = $7`,
      [paymentStatus, planId, planName, amount, method, new Date().toISOString(), member.id]
    );

    const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
    const ownerWaMsg =
      `🔔 *New Online Payment Submitted*\n` +
      `Member: *${member.name}* (${member.phone})\n` +
      `Plan: *${planName}* (${formatPKR(amount)})\n` +
      `Method: *${method}*\n` +
      `TID/Ref: *${reference_id || 'Cash at Reception'}*\n` +
      `Admin dashboard mein 1-click verify karein.`;

    res.json({
      ok: true,
      payment_id: inserted.rows[0].id,
      status: paymentStatus,
      owner_wa_link: buildWhatsAppLink(settings.owner_whatsapp, ownerWaMsg),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== PAYMENT GATEWAY WEBHOOK (Safepay / PayFast) ====================
app.post('/api/webhooks/payment', async (req, res) => {
  try {
    const expectedSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (expectedSecret) {
      const provided = req.headers['x-webhook-secret'] || req.query.secret || (req.body && req.body.secret);
      if (provided !== expectedSecret) {
        return res.status(401).json({ error: 'Invalid webhook secret' });
      }
    }

    const { member_id, renew_token, plan_id, amount, method, reference_id } = req.body || {};
    let member = null;
    if (member_id) {
      member = await db.get('SELECT * FROM members WHERE id = $1', [Number(member_id)]);
    } else if (renew_token) {
      member = await db.get('SELECT * FROM members WHERE renew_token = $1', [renew_token]);
    }
    if (!member) {
      return res.status(404).json({ error: 'Member not found for webhook' });
    }

    const plan = plan_id
      ? await db.get('SELECT * FROM plans WHERE id = $1', [Number(plan_id)])
      : await db.get('SELECT * FROM plans WHERE id = $1', [Number(member.plan_id)]);

    const result = await finalizePaidMembership({
      member,
      plan,
      amount: amount || (plan ? plan.price : member.fee_amount),
      method: method || 'Online Gateway',
      category: 'GATEWAY',
      referenceId: reference_id || `GW-${Date.now()}`,
      proofNote: 'Auto-confirmed via payment gateway webhook',
      extendValidity: true,
      baseUrl: getBaseUrl(req),
    });

    res.json({ ok: true, status: 'PAID', valid_till: result.member.valid_till });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== CRON ENDPOINT (Vercel Cron / cron-job.org) ====================
app.all('/api/cron/daily', async (req, res) => {
  try {
    const expected = process.env.CRON_SECRET || 'gym-cron-secret-2026';
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const provided = req.query.secret || bearer;

    if (provided !== expected) {
      return res.status(401).json({ error: 'Invalid cron secret' });
    }

    const result = await automation.runFullDailyAutomation(getBaseUrl(req));
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== PROTECTED ADMIN APIs ====================
app.get('/api/dashboard', requireAdmin, async (req, res) => {
  try {
    const baseUrl = getBaseUrl(req);
    const summary = await automation.computeDailySummary(baseUrl);
    const plansRes = await db.query('SELECT * FROM plans ORDER BY duration_days ASC');
    const logsRes = await db.query('SELECT * FROM notification_logs ORDER BY id DESC LIMIT 40');

    res.json({
      ...summary,
      plans: plansRes.rows,
      logs: logsRes.rows,
      dbInfo: db.getDbInfo(),
      baseUrl,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/members', requireAdmin, async (req, res) => {
  try {
    const { name, phone, email, plan_id, join_date, status, payment_method, reference_id, notes } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Member ka naam zaroori hai.' });
    }
    const cleanPhone = normalizePakistanPhone(phone);
    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({ error: 'Valid Pakistan WhatsApp number darj karein (e.g. 03001234567).' });
    }

    const plan = plan_id
      ? await db.get('SELECT * FROM plans WHERE id = $1', [Number(plan_id)])
      : await db.get('SELECT * FROM plans ORDER BY duration_days ASC LIMIT 1');
    if (!plan) {
      return res.status(400).json({ error: 'Valid membership plan select karein.' });
    }

    const joinYmd = join_date || db.getTodayPKT();
    const validTill = db.addDaysYMD(joinYmd, plan.duration_days);
    const memberStatus = status === 'PENDING' ? 'PENDING' : 'PAID';
    const method = payment_method || 'JazzCash';
    const renewToken = crypto.randomBytes(6).toString('hex');

    const inserted = await db.run(
      `INSERT INTO members (
        name, phone, email, plan_id, plan_name, fee_amount, join_date, valid_till, status, payment_method, renew_token, notes
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [
        String(name).trim(),
        cleanPhone,
        String(email || '').trim(),
        plan.id,
        plan.name,
        plan.price,
        joinYmd,
        validTill,
        memberStatus,
        method,
        renewToken,
        String(notes || '').trim(),
      ]
    );

    const createdMember = await db.get('SELECT * FROM members WHERE id = $1', [inserted.rows[0].id]);
    const baseUrl = getBaseUrl(req);
    const renewUrl = `${baseUrl}/renew/${createdMember.renew_token}`;
    const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
    const gymName = settings ? settings.gym_name : 'Iron Fit Gym';

    if (memberStatus === 'PAID') {
      const cat = /cash/i.test(method) ? 'CASH' : /bank|raast|ibft/i.test(method) ? 'BANK' : 'WALLET';
      await db.run(
        `INSERT INTO payments (
          member_id, member_name, plan_id, plan_name, amount, method, category, reference_id, proof_note, status, paid_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Initial membership payment','PAID',$9)`,
        [createdMember.id, createdMember.name, plan.id, plan.name, plan.price, method, cat, reference_id || '', joinYmd]
      );
    }

    const welcomeMsg =
      `Welcome to *${gymName}*, ${createdMember.name}! 💪\n` +
      `Plan: *${plan.name}* (${formatPKR(plan.price)})\n` +
      `Valid Till: *${validTill}*\n` +
      `Status: *${memberStatus}*\n` +
      `Aapka Digital Member & Online Payment Link: ${renewUrl}`;

    await db.run(
      `INSERT INTO notification_logs (member_id, member_name, phone, type, channel, message, status)
       VALUES ($1,$2,$3,'WELCOME','WHATSAPP',$4,'PREPARED_WA_LINK')`,
      [createdMember.id, createdMember.name, createdMember.phone, welcomeMsg]
    );

    res.status(201).json({
      ok: true,
      member: { ...createdMember, renew_url: renewUrl },
      welcomeWaLink: buildWhatsAppLink(createdMember.phone, welcomeMsg),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/members/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await db.get('SELECT * FROM members WHERE id = $1', [id]);
    if (!existing) return res.status(404).json({ error: 'Member not found' });

    const { name, phone, plan_id, valid_till, status, payment_method, notes } = req.body || {};
    let planName = existing.plan_name;
    let feeAmount = existing.fee_amount;
    let planId = existing.plan_id;

    if (plan_id && Number(plan_id) !== Number(existing.plan_id)) {
      const plan = await db.get('SELECT * FROM plans WHERE id = $1', [Number(plan_id)]);
      if (plan) {
        planId = plan.id;
        planName = plan.name;
        feeAmount = plan.price;
      }
    }

    const cleanPhone = phone ? normalizePakistanPhone(phone) : existing.phone;
    await db.run(
      `UPDATE members
       SET name = $1, phone = $2, plan_id = $3, plan_name = $4, fee_amount = $5, valid_till = $6, status = $7, payment_method = $8, notes = $9, updated_at = $10
       WHERE id = $11`,
      [
        name !== undefined ? String(name).trim() : existing.name,
        cleanPhone,
        planId,
        planName,
        feeAmount,
        valid_till || existing.valid_till,
        status || existing.status,
        payment_method || existing.payment_method,
        notes !== undefined ? String(notes) : existing.notes,
        new Date().toISOString(),
        id,
      ]
    );

    const updated = await db.get('SELECT * FROM members WHERE id = $1', [id]);
    res.json({ ok: true, member: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/members/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    await db.run('DELETE FROM payments WHERE member_id = $1', [id]);
    await db.run('DELETE FROM members WHERE id = $1', [id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/members/:id/mark-paid', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const member = await db.get('SELECT * FROM members WHERE id = $1', [id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const { plan_id, method, category, reference_id, amount, extend_validity } = req.body || {};
    const plan = plan_id
      ? await db.get('SELECT * FROM plans WHERE id = $1', [Number(plan_id)])
      : await db.get('SELECT * FROM plans WHERE id = $1', [Number(member.plan_id)]);

    const finalMethod = method || member.payment_method || 'JazzCash';
    const finalCat =
      category || (/cash/i.test(finalMethod) ? 'CASH' : /bank|raast|ibft/i.test(finalMethod) ? 'BANK' : 'WALLET');

    const result = await finalizePaidMembership({
      member,
      plan,
      amount: amount || (plan ? plan.price : member.fee_amount),
      method: finalMethod,
      category: finalCat,
      referenceId: reference_id || '',
      proofNote: 'Recorded by Gym Admin',
      extendValidity: extend_validity !== false,
      baseUrl: getBaseUrl(req),
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/payments/:id/verify', requireAdmin, async (req, res) => {
  try {
    const paymentId = Number(req.params.id);
    const { action } = req.body || {};
    const payment = await db.get('SELECT * FROM payments WHERE id = $1', [paymentId]);
    if (!payment) return res.status(404).json({ error: 'Payment record not found' });

    const member = await db.get('SELECT * FROM members WHERE id = $1', [payment.member_id]);
    if (!member) return res.status(404).json({ error: 'Member not found' });

    if (action === 'reject') {
      await db.run("UPDATE payments SET status = 'REJECTED' WHERE id = $1", [paymentId]);
      await db.run("UPDATE members SET status = 'PENDING', updated_at = $1 WHERE id = $2", [
        new Date().toISOString(),
        member.id,
      ]);
      return res.json({ ok: true, status: 'REJECTED' });
    }

    const plan = await db.get('SELECT * FROM plans WHERE id = $1', [Number(payment.plan_id || member.plan_id)]);
    const result = await finalizePaidMembership({
      member,
      plan,
      amount: payment.amount,
      method: payment.method,
      category: payment.category,
      referenceId: payment.reference_id,
      existingPaymentId: payment.id,
      extendValidity: true,
      baseUrl: getBaseUrl(req),
    });

    res.json({ ok: true, status: 'PAID', ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== PLANS & SETTINGS ====================
app.post('/api/plans', requireAdmin, async (req, res) => {
  try {
    const { name, duration_days, price } = req.body || {};
    if (!name || !duration_days || !price) {
      return res.status(400).json({ error: 'Plan name, days aur PKR price zaroori hain.' });
    }
    const inserted = await db.run(
      'INSERT INTO plans (name, duration_days, price) VALUES ($1, $2, $3) RETURNING *',
      [String(name).trim(), Number(duration_days), Number(price)]
    );
    res.status(201).json({ ok: true, plan: inserted.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/plans/:id', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { name, duration_days, price } = req.body || {};
    await db.run('UPDATE plans SET name = $1, duration_days = $2, price = $3 WHERE id = $4', [
      String(name).trim(),
      Number(duration_days),
      Number(price),
      id,
    ]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/plans/:id', requireAdmin, async (req, res) => {
  try {
    await db.run('DELETE FROM plans WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/settings', requireAdmin, async (req, res) => {
  try {
    const s = req.body || {};
    const existing = await db.get('SELECT id FROM gym_settings LIMIT 1');
    if (!existing) return res.status(404).json({ error: 'Settings row missing' });

    await db.run(
      `UPDATE gym_settings SET
        gym_name = $1,
        owner_name = $2,
        owner_whatsapp = $3,
        owner_email = $4,
        jazzcash_number = $5,
        jazzcash_title = $6,
        easypaisa_number = $7,
        easypaisa_title = $8,
        nayapay_sadapay = $9,
        bank_name = $10,
        bank_account_title = $11,
        bank_iban = $12,
        raast_id = $13,
        safepay_checkout_url = $14,
        auto_reminder_enabled = $15,
        auto_daily_report_enabled = $16,
        auto_expire_enabled = $17,
        updated_at = $18
       WHERE id = $19`,
      [
        s.gym_name || 'Iron Fit Gym Pakistan',
        s.owner_name || 'Gym Owner',
        normalizePakistanPhone(s.owner_whatsapp || '923001234567'),
        s.owner_email || '',
        s.jazzcash_number || '',
        s.jazzcash_title || '',
        s.easypaisa_number || '',
        s.easypaisa_title || '',
        s.nayapay_sadapay || '',
        s.bank_name || '',
        s.bank_account_title || '',
        s.bank_iban || '',
        s.raast_id || '',
        s.safepay_checkout_url || '',
        Boolean(s.auto_reminder_enabled),
        Boolean(s.auto_daily_report_enabled),
        Boolean(s.auto_expire_enabled),
        new Date().toISOString(),
        existing.id,
      ]
    );
    const updated = await db.get('SELECT * FROM gym_settings LIMIT 1');
    res.json({ ok: true, settings: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== AUTOMATION TRIGGER ROUTES ====================
app.post('/api/automation/run-reminders', requireAdmin, async (req, res) => {
  try {
    const result = await automation.runTwoDayReminderJob({
      baseUrl: getBaseUrl(req),
      force: true,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/automation/run-daily-report', requireAdmin, async (req, res) => {
  try {
    const result = await automation.runDailyOwnerReportJob({
      baseUrl: getBaseUrl(req),
      force: true,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/automation/run-expire-check', requireAdmin, async (req, res) => {
  try {
    const result = await automation.runAutoExpireJob();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==================== PAGE ROUTES ====================
app.get('/renew/:token', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'renew.html'));
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

module.exports = app;
