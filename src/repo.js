const crypto = require('crypto');
const db = require('./db');
const supa = require('./supabaseRest');

function isSupabaseApiMode() {
  return supa.getSupabaseConfig().enabled;
}

const DEFAULT_SETTINGS = {
  gym_name: 'Iron Fit Gym Pakistan',
  owner_name: 'Hamza Khan',
  owner_whatsapp: '923001234567',
  owner_email: 'owner@ironfitgym.pk',
  currency: 'PKR',
  jazzcash_number: '0300-1234567',
  jazzcash_title: 'Iron Fit Gym',
  easypaisa_number: '0345-1234567',
  easypaisa_title: 'Iron Fit Gym',
  nayapay_sadapay: '0300-1234567 (SadaPay / NayaPay)',
  bank_name: 'Meezan Bank',
  bank_account_title: 'Iron Fit Gym',
  bank_iban: 'PK36MEZN0002010101234567',
  raast_id: '03001234567',
  safepay_checkout_url: '',
  auto_reminder_enabled: true,
  auto_daily_report_enabled: true,
  auto_expire_enabled: true,
};

let supaSeedPromise = null;

async function ensureReady() {
  if (!isSupabaseApiMode()) {
    return db.initDb();
  }
  if (!supaSeedPromise) {
    supaSeedPromise = (async () => {
      const settingsRows = await supa.select('gym_settings', { limit: 1 });
      if (!settingsRows.length) {
        await supa.insert('gym_settings', DEFAULT_SETTINGS);
      }

      const planRows = await supa.select('plans', { order: 'duration_days.asc', limit: 10 });
      let plans = planRows;
      if (!plans.length) {
        const defaults = [
          { name: '1 Month', duration_days: 30, price: 3000 },
          { name: '3 Months', duration_days: 90, price: 8000 },
          { name: '6 Months', duration_days: 180, price: 15000 },
          { name: '12 Months', duration_days: 365, price: 28000 },
        ];
        plans = await supa.insert('plans', defaults);
      }

      if (process.env.SEED_DEMO !== 'false') {
        const memberRows = await supa.select('members', { limit: 1 });
        if (!memberRows.length) {
          const p1 = plans[0] || { id: 1, name: '1 Month', duration_days: 30, price: 3000 };
          const p3 = plans[1] || { id: 2, name: '3 Months', duration_days: 90, price: 8000 };
          const p6 = plans[2] || { id: 3, name: '6 Months', duration_days: 180, price: 15000 };
          const p12 = plans[3] || { id: 4, name: '12 Months', duration_days: 365, price: 28000 };
          const today = db.getTodayPKT();
          const samples = [
            { name: 'Usman Tariq', phone: '923001112233', plan: p3, join_date: db.addDaysYMD(today, -88), valid_till: db.addDaysYMD(today, 2), status: 'PAID', method: 'JazzCash', cat: 'WALLET', ref: 'JC-9948210' },
            { name: 'Ayesha Siddiqui', phone: '923214445566', plan: p1, join_date: db.addDaysYMD(today, -28), valid_till: db.addDaysYMD(today, 2), status: 'PENDING', method: 'EasyPaisa', cat: 'WALLET', ref: '' },
            { name: 'Bilal Ahmed', phone: '923337778899', plan: p6, join_date: db.addDaysYMD(today, -30), valid_till: db.addDaysYMD(today, 150), status: 'PAID', method: 'Meezan Bank (Raast)', cat: 'BANK', ref: 'IBFT-552019' },
            { name: 'Saad Mahmood', phone: '923459990011', plan: p1, join_date: db.addDaysYMD(today, -31), valid_till: db.addDaysYMD(today, -1), status: 'VERIFYING', method: 'EasyPaisa', cat: 'WALLET', ref: 'EP-8837124' },
            { name: 'Zainab Raza', phone: '923125556677', plan: p12, join_date: db.addDaysYMD(today, -60), valid_till: db.addDaysYMD(today, 305), status: 'PAID', method: 'SadaPay', cat: 'WALLET', ref: 'SP-772190' },
            { name: 'Hassan Nawaz', phone: '923016667788', plan: p1, join_date: db.addDaysYMD(today, -35), valid_till: db.addDaysYMD(today, -5), status: 'EXPIRED', method: 'Cash', cat: 'CASH', ref: '' },
          ];
          for (const s of samples) {
            const token = crypto.randomBytes(6).toString('hex');
            const [inserted] = await supa.insert('members', {
              name: s.name,
              phone: s.phone,
              plan_id: s.plan.id,
              plan_name: s.plan.name,
              fee_amount: s.plan.price,
              join_date: s.join_date,
              valid_till: s.valid_till,
              status: s.status,
              payment_method: s.method,
              renew_token: token,
            });
            if (s.status === 'PAID' || s.status === 'VERIFYING') {
              await supa.insert('payments', {
                member_id: inserted.id,
                member_name: s.name,
                plan_id: s.plan.id,
                plan_name: s.plan.name,
                amount: s.plan.price,
                method: s.method,
                category: s.cat,
                reference_id: s.ref,
                proof_note: s.status === 'VERIFYING' ? 'Member submitted EasyPaisa TID via online renewal link' : 'Initial membership fee',
                status: s.status === 'PAID' ? 'PAID' : 'VERIFYING',
                paid_at: s.status === 'PAID' ? s.join_date : '',
              });
            }
          }
        }
      }
    })().catch((err) => {
      supaSeedPromise = null;
      throw err;
    });
  }
  return supaSeedPromise;
}

function getDbInfo() {
  if (isSupabaseApiMode()) {
    return { engine: 'Supabase REST API (HTTPS)', isPersistentCloud: true };
  }
  return db.getDbInfo();
}

async function getSettings() {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('gym_settings', { limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM gym_settings LIMIT 1');
}

async function updateSettings(id, fields) {
  if (isSupabaseApiMode()) {
    const rows = await supa.update('gym_settings', [`id=eq.${Number(id)}`], fields);
    return rows[0] || null;
  }
  await db.run(
    `UPDATE gym_settings SET
      gym_name = $1, owner_name = $2, owner_whatsapp = $3, owner_email = $4,
      jazzcash_number = $5, jazzcash_title = $6, easypaisa_number = $7, easypaisa_title = $8,
      nayapay_sadapay = $9, bank_name = $10, bank_account_title = $11, bank_iban = $12,
      raast_id = $13, safepay_checkout_url = $14,
      auto_reminder_enabled = $15, auto_daily_report_enabled = $16, auto_expire_enabled = $17,
      updated_at = $18
     WHERE id = $19`,
    [
      fields.gym_name, fields.owner_name, fields.owner_whatsapp, fields.owner_email,
      fields.jazzcash_number, fields.jazzcash_title, fields.easypaisa_number, fields.easypaisa_title,
      fields.nayapay_sadapay, fields.bank_name, fields.bank_account_title, fields.bank_iban,
      fields.raast_id, fields.safepay_checkout_url,
      fields.auto_reminder_enabled, fields.auto_daily_report_enabled, fields.auto_expire_enabled,
      fields.updated_at, Number(id),
    ]
  );
  return db.get('SELECT * FROM gym_settings LIMIT 1');
}

async function listPlans() {
  if (isSupabaseApiMode()) {
    return supa.select('plans', { order: 'duration_days.asc' });
  }
  return (await db.query('SELECT * FROM plans ORDER BY duration_days ASC')).rows;
}

async function getPlan(id) {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('plans', { filters: [`id=eq.${Number(id)}`], limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM plans WHERE id = $1', [Number(id)]);
}

async function getFirstPlan() {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('plans', { order: 'duration_days.asc', limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM plans ORDER BY duration_days ASC LIMIT 1');
}

async function createPlan({ name, duration_days, price }) {
  if (isSupabaseApiMode()) {
    const [row] = await supa.insert('plans', { name, duration_days, price });
    return row;
  }
  const res = await db.run('INSERT INTO plans (name, duration_days, price) VALUES ($1, $2, $3) RETURNING *', [name, duration_days, price]);
  return res.rows[0];
}

async function updatePlan(id, { name, duration_days, price }) {
  if (isSupabaseApiMode()) {
    await supa.update('plans', [`id=eq.${Number(id)}`], { name, duration_days, price });
    return;
  }
  await db.run('UPDATE plans SET name = $1, duration_days = $2, price = $3 WHERE id = $4', [name, duration_days, price, Number(id)]);
}

async function deletePlan(id) {
  if (isSupabaseApiMode()) {
    await supa.remove('plans', [`id=eq.${Number(id)}`]);
    return;
  }
  await db.run('DELETE FROM plans WHERE id = $1', [Number(id)]);
}

async function listMembers() {
  if (isSupabaseApiMode()) {
    return supa.select('members', { order: 'id.desc' });
  }
  return (await db.query('SELECT * FROM members ORDER BY id DESC')).rows;
}

async function getMemberById(id) {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('members', { filters: [`id=eq.${Number(id)}`], limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM members WHERE id = $1', [Number(id)]);
}

async function getMemberByToken(token) {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('members', { filters: [`renew_token=eq.${encodeURIComponent(token)}`], limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM members WHERE renew_token = $1', [token]);
}

async function createMember(fields) {
  if (isSupabaseApiMode()) {
    const [row] = await supa.insert('members', fields);
    return row;
  }
  const res = await db.run(
    `INSERT INTO members (
      name, phone, email, plan_id, plan_name, fee_amount, join_date, valid_till, status, payment_method, renew_token, notes
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [
      fields.name, fields.phone, fields.email, fields.plan_id, fields.plan_name,
      fields.fee_amount, fields.join_date, fields.valid_till, fields.status,
      fields.payment_method, fields.renew_token, fields.notes,
    ]
  );
  return res.rows[0];
}

async function updateMember(id, fields) {
  if (isSupabaseApiMode()) {
    const rows = await supa.update('members', [`id=eq.${Number(id)}`], fields);
    return rows[0] || null;
  }
  const cols = Object.keys(fields);
  const sets = cols.map((c, idx) => `${c} = $${idx + 1}`).join(', ');
  const vals = cols.map((c) => fields[c]);
  vals.push(Number(id));
  await db.run(`UPDATE members SET ${sets} WHERE id = $${vals.length}`, vals);
  return getMemberById(id);
}

async function deleteMember(id) {
  if (isSupabaseApiMode()) {
    await supa.remove('payments', [`member_id=eq.${Number(id)}`]);
    await supa.remove('members', [`id=eq.${Number(id)}`]);
    return;
  }
  await db.run('DELETE FROM payments WHERE member_id = $1', [Number(id)]);
  await db.run('DELETE FROM members WHERE id = $1', [Number(id)]);
}

async function expireOldPaidMembers(todayYmd) {
  const nowIso = new Date().toISOString();
  if (isSupabaseApiMode()) {
    const updated = await supa.update(
      'members',
      ['status=eq.PAID', `valid_till=lt.${todayYmd}`],
      { status: 'EXPIRED', updated_at: nowIso }
    );
    return updated.length;
  }
  const res = await db.run(
    `UPDATE members SET status = 'EXPIRED', updated_at = $1 WHERE status = 'PAID' AND valid_till < $2`,
    [nowIso, todayYmd]
  );
  return res.rowCount || 0;
}

async function listPayments(limit = 100) {
  if (isSupabaseApiMode()) {
    return supa.select('payments', { order: 'id.desc', limit });
  }
  return (await db.query('SELECT * FROM payments ORDER BY id DESC LIMIT $1', [limit])).rows;
}

async function listPaymentsByMember(memberId, limit = 10) {
  if (isSupabaseApiMode()) {
    return supa.select('payments', {
      filters: [`member_id=eq.${Number(memberId)}`],
      order: 'id.desc',
      limit,
    });
  }
  return (
    await db.query(
      'SELECT id, plan_name, amount, method, category, reference_id, status, paid_at, created_at FROM payments WHERE member_id = $1 ORDER BY id DESC LIMIT $2',
      [Number(memberId), limit]
    )
  ).rows;
}

async function getPaymentById(id) {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('payments', { filters: [`id=eq.${Number(id)}`], limit: 1 });
    return rows[0] || null;
  }
  return db.get('SELECT * FROM payments WHERE id = $1', [Number(id)]);
}

async function createPayment(fields) {
  if (isSupabaseApiMode()) {
    const [row] = await supa.insert('payments', fields);
    return row;
  }
  const res = await db.run(
    `INSERT INTO payments (
      member_id, member_name, plan_id, plan_name, amount, method, category, reference_id, proof_note, proof_image, status, paid_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [
      fields.member_id, fields.member_name, fields.plan_id, fields.plan_name,
      fields.amount, fields.method, fields.category, fields.reference_id || '',
      fields.proof_note || '', fields.proof_image || '', fields.status, fields.paid_at || '',
    ]
  );
  return res.rows[0];
}

async function updatePayment(id, fields) {
  if (isSupabaseApiMode()) {
    const rows = await supa.update('payments', [`id=eq.${Number(id)}`], fields);
    return rows[0] || null;
  }
  const cols = Object.keys(fields);
  const sets = cols.map((c, idx) => `${c} = $${idx + 1}`).join(', ');
  const vals = cols.map((c) => fields[c]);
  vals.push(Number(id));
  await db.run(`UPDATE payments SET ${sets} WHERE id = $${vals.length}`, vals);
  return getPaymentById(id);
}

async function listLogs(limit = 40) {
  if (isSupabaseApiMode()) {
    return supa.select('notification_logs', { order: 'id.desc', limit });
  }
  return (await db.query('SELECT * FROM notification_logs ORDER BY id DESC LIMIT $1', [limit])).rows;
}

async function getReminderMemberIdsSentOnDate(todayYmd) {
  if (isSupabaseApiMode()) {
    const rows = await supa.select('notification_logs', {
      filters: ['type=eq.REMINDER_2D', `sent_at=gte.${todayYmd}T00:00:00Z`],
      limit: 500,
    });
    return new Set(rows.map((r) => Number(r.member_id)));
  }
  const res = await db.query(
    `SELECT member_id FROM notification_logs WHERE type = 'REMINDER_2D' AND substr(CAST(sent_at AS TEXT), 1, 10) = $1`,
    [todayYmd]
  );
  return new Set(res.rows.map((r) => Number(r.member_id)));
}

async function createLog(fields) {
  if (isSupabaseApiMode()) {
    const [row] = await supa.insert('notification_logs', fields);
    return row;
  }
  const res = await db.run(
    `INSERT INTO notification_logs (member_id, member_name, phone, type, channel, message, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [
      fields.member_id ?? null,
      fields.member_name,
      fields.phone || '',
      fields.type,
      fields.channel || 'WHATSAPP',
      fields.message,
      fields.status || 'PREPARED',
    ]
  );
  return res.rows[0];
}

module.exports = {
  ensureReady,
  getDbInfo,
  getSettings,
  updateSettings,
  listPlans,
  getPlan,
  getFirstPlan,
  createPlan,
  updatePlan,
  deletePlan,
  listMembers,
  getMemberById,
  getMemberByToken,
  createMember,
  updateMember,
  deleteMember,
  expireOldPaidMembers,
  listPayments,
  listPaymentsByMember,
  getPaymentById,
  createPayment,
  updatePayment,
  listLogs,
  getReminderMemberIdsSentOnDate,
  createLog,
};
