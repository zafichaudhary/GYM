require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');

const db = require('./db');
const repo = require('./repo');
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

// Auth routes do not require DB initialization to render login UI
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

// Ensure database/Supabase connection is initialized before DB-backed API routes
app.use('/api', async (req, res, next) => {
  try {
    await repo.ensureReady();
    next();
  } catch (err) {
    console.error('Database init failed:', err);
    res.status(500).json({ error: 'Database initialization failed', detail: err.message });
  }
});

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
  const settings = await repo.getSettings();
  const gymName = settings ? settings.gym_name : 'Iron Fit Gym';

  const durationDays = plan ? Number(plan.duration_days) : 30;
  const planName = plan ? plan.name : member.plan_name;
  const planId = plan ? plan.id : member.plan_id;
  const finalAmount = Number(amount || (plan ? plan.price : member.fee_amount));
  const nextValidTill = extendValidity
    ? computeNextValidTill(member.valid_till, durationDays)
    : member.valid_till;

  if (existingPaymentId) {
    await repo.updatePayment(existingPaymentId, {
      status: 'PAID',
      paid_at: today,
      ...(referenceId ? { reference_id: referenceId } : {}),
    });
  } else {
    await repo.createPayment({
      member_id: member.id,
      member_name: member.name,
      plan_id: planId,
      plan_name: planName,
      amount: finalAmount,
      method,
      category,
      reference_id: referenceId,
      proof_note: proofNote,
      status: 'PAID',
      paid_at: today,
    });
  }

  const updatedMember = await repo.updateMember(member.id, {
    status: 'PAID',
    plan_id: planId,
    plan_name: planName,
    fee_amount: finalAmount,
    valid_till: nextValidTill,
    payment_method: method,
    updated_at: new Date().toISOString(),
  });

  const renewUrl = `${baseUrl}/renew/${updatedMember.renew_token}`;

  const receiptMsg =
    `Assalam-o-Alaikum ${updatedMember.name} ✅\n` +
    `Aapki *${gymName}* ki payment *${formatPKR(finalAmount)}* (${method}${referenceId ? ` · Ref: ${referenceId}` : ''}) receive ho gayi hai.\n` +
    `Plan: *${planName}*\n` +
    `Valid Till: *${nextValidTill}*\n` +
    `Status: *PAID*\n` +
    `Digital Card / Renewal Link: ${renewUrl}`;

  const delivery = await sendWhatsAppCloudMessage(updatedMember.phone, receiptMsg);
  await repo.createLog({
    member_id: updatedMember.id,
    member_name: updatedMember.name,
    phone: updatedMember.phone,
    type: 'PAID_RECEIPT',
    channel: 'WHATSAPP',
    message: receiptMsg,
    status: delivery.delivered ? 'SENT_CLOUD_API' : 'PREPARED_WA_LINK',
  });

  return {
    member: updatedMember,
    receiptMessage: receiptMsg,
    waLink: delivery.waLink,
  };
}

// ==================== PUBLIC RENEWAL PORTAL APIs ====================
app.get('/api/public/renew/:token', async (req, res) => {
  try {
    const member = await repo.getMemberByToken(req.params.token);
    if (!member) {
      return res.status(404).json({ error: 'Invalid or expired renewal link.' });
    }
    const settings = await repo.getSettings();
    const plans = await repo.listPlans();
    const recentPayments = await repo.listPaymentsByMember(member.id, 10);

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
      plans,
      recentPayments,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/public/renew/:token/submit', async (req, res) => {
  try {
    const member = await repo.getMemberByToken(req.params.token);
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

    const plan = plan_id ? await repo.getPlan(plan_id) : null;
    const planName = plan ? plan.name : member.plan_name;
    const planId = plan ? plan.id : member.plan_id;
    const amount = plan ? Number(plan.price) : Number(member.fee_amount);

    const paymentStatus = isCash ? 'PENDING' : 'VERIFYING';
    const createdPayment = await repo.createPayment({
      member_id: member.id,
      member_name: member.name,
      plan_id: planId,
      plan_name: planName,
      amount,
      method,
      category: category || 'WALLET',
      reference_id: String(reference_id || '').trim(),
      proof_note: String(proof_note || '').trim(),
      proof_image: String(proof_image || '').slice(0, 2500000),
      status: paymentStatus,
      paid_at: '',
    });

    await repo.updateMember(member.id, {
      status: paymentStatus,
      plan_id: planId,
      plan_name: planName,
      fee_amount: amount,
      payment_method: method,
      updated_at: new Date().toISOString(),
    });

    const settings = await repo.getSettings();
    const ownerWaMsg =
      `🔔 *New Online Payment Submitted*\n` +
      `Member: *${member.name}* (${member.phone})\n` +
      `Plan: *${planName}* (${formatPKR(amount)})\n` +
      `Method: *${method}*\n` +
      `TID/Ref: *${reference_id || 'Cash at Reception'}*\n` +
      `Admin dashboard mein 1-click verify karein.`;

    res.json({
      ok: true,
      payment_id: createdPayment.id,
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
      member = await repo.getMemberById(member_id);
    } else if (renew_token) {
      member = await repo.getMemberByToken(renew_token);
    }
    if (!member) {
      return res.status(404).json({ error: 'Member not found for webhook' });
    }

    const plan = plan_id ? await repo.getPlan(plan_id) : await repo.getPlan(member.plan_id);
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
    const plans = await repo.listPlans();
    const logs = await repo.listLogs(40);

    res.json({
      ...summary,
      plans,
      logs,
      dbInfo: repo.getDbInfo(),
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

    const plan = plan_id ? await repo.getPlan(plan_id) : await repo.getFirstPlan();
    if (!plan) {
      return res.status(400).json({ error: 'Valid membership plan select karein.' });
    }

    const joinYmd = join_date || db.getTodayPKT();
    const validTill = db.addDaysYMD(joinYmd, plan.duration_days);
    const memberStatus = status === 'PENDING' ? 'PENDING' : 'PAID';
    const method = payment_method || 'JazzCash';
    const renewToken = crypto.randomBytes(6).toString('hex');

    const createdMember = await repo.createMember({
      name: String(name).trim(),
      phone: cleanPhone,
      email: String(email || '').trim(),
      plan_id: plan.id,
      plan_name: plan.name,
      fee_amount: plan.price,
      join_date: joinYmd,
      valid_till: validTill,
      status: memberStatus,
      payment_method: method,
      renew_token: renewToken,
      notes: String(notes || '').trim(),
    });

    const baseUrl = getBaseUrl(req);
    const renewUrl = `${baseUrl}/renew/${createdMember.renew_token}`;
    const settings = await repo.getSettings();
    const gymName = settings ? settings.gym_name : 'Iron Fit Gym';

    if (memberStatus === 'PAID') {
      const cat = /cash/i.test(method) ? 'CASH' : /bank|raast|ibft/i.test(method) ? 'BANK' : 'WALLET';
      await repo.createPayment({
        member_id: createdMember.id,
        member_name: createdMember.name,
        plan_id: plan.id,
        plan_name: plan.name,
        amount: plan.price,
        method,
        category: cat,
        reference_id: reference_id || '',
        proof_note: 'Initial membership payment',
        status: 'PAID',
        paid_at: joinYmd,
      });
    }

    const welcomeMsg =
      `Welcome to *${gymName}*, ${createdMember.name}! 💪\n` +
      `Plan: *${plan.name}* (${formatPKR(plan.price)})\n` +
      `Valid Till: *${validTill}*\n` +
      `Status: *${memberStatus}*\n` +
      `Aapka Digital Member & Online Payment Link: ${renewUrl}`;

    await repo.createLog({
      member_id: createdMember.id,
      member_name: createdMember.name,
      phone: createdMember.phone,
      type: 'WELCOME',
      channel: 'WHATSAPP',
      message: welcomeMsg,
      status: 'PREPARED_WA_LINK',
    });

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
    const existing = await repo.getMemberById(id);
    if (!existing) return res.status(404).json({ error: 'Member not found' });

    const { name, phone, plan_id, valid_till, status, payment_method, notes } = req.body || {};
    let planName = existing.plan_name;
    let feeAmount = existing.fee_amount;
    let planId = existing.plan_id;

    if (plan_id && Number(plan_id) !== Number(existing.plan_id)) {
      const plan = await repo.getPlan(plan_id);
      if (plan) {
        planId = plan.id;
        planName = plan.name;
        feeAmount = plan.price;
      }
    }

    const cleanPhone = phone ? normalizePakistanPhone(phone) : existing.phone;
    const updated = await repo.updateMember(id, {
      name: name !== undefined ? String(name).trim() : existing.name,
      phone: cleanPhone,
      plan_id: planId,
      plan_name: planName,
      fee_amount: feeAmount,
      valid_till: valid_till || existing.valid_till,
      status: status || existing.status,
      payment_method: payment_method || existing.payment_method,
      notes: notes !== undefined ? String(notes) : existing.notes,
      updated_at: new Date().toISOString(),
    });

    res.json({ ok: true, member: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/members/:id', requireAdmin, async (req, res) => {
  try {
    await repo.deleteMember(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/members/:id/mark-paid', requireAdmin, async (req, res) => {
  try {
    const member = await repo.getMemberById(req.params.id);
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const { plan_id, method, category, reference_id, amount, extend_validity } = req.body || {};
    const plan = plan_id ? await repo.getPlan(plan_id) : await repo.getPlan(member.plan_id);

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
    const { action } = req.body || {};
    const payment = await repo.getPaymentById(req.params.id);
    if (!payment) return res.status(404).json({ error: 'Payment record not found' });

    const member = await repo.getMemberById(payment.member_id);
    if (!member) return res.status(404).json({ error: 'Member not found' });

    if (action === 'reject') {
      await repo.updatePayment(payment.id, { status: 'REJECTED' });
      await repo.updateMember(member.id, { status: 'PENDING', updated_at: new Date().toISOString() });
      return res.json({ ok: true, status: 'REJECTED' });
    }

    const plan = await repo.getPlan(payment.plan_id || member.plan_id);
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
    const plan = await repo.createPlan({
      name: String(name).trim(),
      duration_days: Number(duration_days),
      price: Number(price),
    });
    res.status(201).json({ ok: true, plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/plans/:id', requireAdmin, async (req, res) => {
  try {
    const { name, duration_days, price } = req.body || {};
    await repo.updatePlan(req.params.id, {
      name: String(name).trim(),
      duration_days: Number(duration_days),
      price: Number(price),
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/plans/:id', requireAdmin, async (req, res) => {
  try {
    await repo.deletePlan(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/settings', requireAdmin, async (req, res) => {
  try {
    const s = req.body || {};
    const existing = await repo.getSettings();
    if (!existing) return res.status(404).json({ error: 'Settings row missing' });

    const updated = await repo.updateSettings(existing.id, {
      gym_name: s.gym_name || 'Iron Fit Gym Pakistan',
      owner_name: s.owner_name || 'Gym Owner',
      owner_whatsapp: normalizePakistanPhone(s.owner_whatsapp || '923001234567'),
      owner_email: s.owner_email || '',
      jazzcash_number: s.jazzcash_number || '',
      jazzcash_title: s.jazzcash_title || '',
      easypaisa_number: s.easypaisa_number || '',
      easypaisa_title: s.easypaisa_title || '',
      nayapay_sadapay: s.nayapay_sadapay || '',
      bank_name: s.bank_name || '',
      bank_account_title: s.bank_account_title || '',
      bank_iban: s.bank_iban || '',
      raast_id: s.raast_id || '',
      safepay_checkout_url: s.safepay_checkout_url || '',
      auto_reminder_enabled: Boolean(s.auto_reminder_enabled),
      auto_daily_report_enabled: Boolean(s.auto_daily_report_enabled),
      auto_expire_enabled: Boolean(s.auto_expire_enabled),
      updated_at: new Date().toISOString(),
    });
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
