const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const usePostgres = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());

let pgPool = null;
let sqliteDb = null;
let initPromise = null;

function getSqlitePath() {
  return process.env.SQLITE_PATH || path.join(process.cwd(), 'data', 'gym.sqlite');
}

function saveSqliteToDisk() {
  if (!sqliteDb) return;
  const dbPath = getSqlitePath();
  if (dbPath === ':memory:') return;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const data = sqliteDb.export();
  fs.writeFileSync(dbPath, Buffer.from(data));
}

/**
 * Convert PostgreSQL-style positional placeholders ($1, $2, ...)
 * to SQLite '?' placeholders and expand repeated parameter references.
 */
function adaptSqlForSqlite(sql, params = []) {
  const expanded = [];
  const adapted = sql.replace(/\$(\d+)/g, (_, numStr) => {
    const idx = Number(numStr) - 1;
    const raw = params[idx];
    const val = raw === undefined ? null : typeof raw === 'boolean' ? (raw ? 1 : 0) : raw;
    expanded.push(val);
    return '?';
  });
  return { sql: adapted, params: expanded };
}

async function getConnection() {
  if (usePostgres) {
    if (!pgPool) {
      const { Pool } = require('pg');
      const connStr = process.env.DATABASE_URL.trim();
      if (connStr.includes('[YOUR-DATABASE-PASSWORD]') || connStr.includes('[YOUR-PASSWORD]')) {
        throw new Error(
          'Supabase DATABASE_URL still contains [YOUR-DATABASE-PASSWORD]. Replace it with your actual Supabase database password in Vercel Environment Variables and Redeploy.'
        );
      }
      let dbHostInfo = '';
      try {
        const parsed = new URL(connStr);
        dbHostInfo = `${parsed.hostname}:${parsed.port || '5432'}`;
        if (
          parsed.hostname.endsWith('.supabase.co') &&
          !parsed.hostname.includes('pooler.supabase.com')
        ) {
          const detectedKeys = [
            'SUPABASE_URL',
            'NEXT_PUBLIC_SUPABASE_URL',
            'SUPABASE_SERVICE_ROLE_KEY',
            'SUPABASE_ANON_KEY',
            'NEXT_PUBLIC_SUPABASE_ANON_KEY',
            'DATABASE_URL',
          ]
            .filter((k) => Boolean(process.env[k] && String(process.env[k]).trim()))
            .join(', ');
          throw new Error(
            `DATABASE_URL has wrong host (${parsed.hostname}). Detected env vars: [${detectedKeys || 'none'}]. Remove DATABASE_URL and set SUPABASE_URL + SUPABASE_ANON_KEY (or SUPABASE_SERVICE_ROLE_KEY) in Vercel, then Redeploy.`
          );
        }
      } catch (parseErr) {
        if (parseErr.message.includes('DATABASE_URL has wrong host')) throw parseErr;
      }
      const isLocal = connStr.includes('localhost') || connStr.includes('127.0.0.1');
      pgPool = new Pool({
        connectionString: connStr,
        ssl: isLocal ? false : { rejectUnauthorized: false },
        max: Number(process.env.PG_POOL_MAX || 3),
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 15000,
      });
      pgPool.__dbHostInfo = dbHostInfo;
    }
    return { mode: 'postgres', client: pgPool };
  }

  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    throw new Error(
      'Database is not configured on Vercel. Add SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) in Vercel Environment Variables and Redeploy.'
    );
  }

  if (!sqliteDb) {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const dbPath = getSqlitePath();
    if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
      const buffer = fs.readFileSync(dbPath);
      sqliteDb = new SQL.Database(buffer);
    } else {
      sqliteDb = new SQL.Database();
    }
  }
  return { mode: 'sqlite', client: sqliteDb };
}

async function query(sql, params = []) {
  const conn = await getConnection();
  if (conn.mode === 'postgres') {
    const res = await conn.client.query(sql, params);
    return { rows: res.rows || [], rowCount: res.rowCount || 0 };
  }

  const { sql: adaptedSql, params: adaptedParams } = adaptSqlForSqlite(sql, params);
  const stmt = conn.client.prepare(adaptedSql);
  stmt.bind(adaptedParams);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();

  if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)/i.test(adaptedSql)) {
    saveSqliteToDisk();
  }
  return { rows, rowCount: rows.length };
}

async function get(sql, params = []) {
  const res = await query(sql, params);
  return res.rows[0] || null;
}

async function run(sql, params = []) {
  const conn = await getConnection();
  if (conn.mode === 'postgres') {
    const res = await conn.client.query(sql, params);
    return { rows: res.rows || [], rowCount: res.rowCount || 0 };
  }

  const { sql: adaptedSql, params: adaptedParams } = adaptSqlForSqlite(sql, params);
  const hasReturning = /\bRETURNING\b/i.test(adaptedSql);
  if (hasReturning) {
    const stmt = conn.client.prepare(adaptedSql);
    stmt.bind(adaptedParams);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();
    saveSqliteToDisk();
    return { rows, rowCount: rows.length };
  }

  conn.client.run(adaptedSql, adaptedParams);
  saveSqliteToDisk();
  return { rows: [], rowCount: conn.client.getRowsModified() };
}

function getPkType() {
  return usePostgres ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
}

function getBoolDefault(val) {
  if (usePostgres) return val ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'BOOLEAN NOT NULL DEFAULT FALSE';
  return `INTEGER NOT NULL DEFAULT ${val ? 1 : 0}`;
}

function getTimestampDefault() {
  return usePostgres ? 'TIMESTAMPTZ NOT NULL DEFAULT NOW()' : "TEXT NOT NULL DEFAULT (datetime('now'))";
}

function formatDateYMD(date) {
  const d = new Date(date);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function addDaysYMD(baseDate, days) {
  const d = new Date(baseDate);
  d.setDate(d.getDate() + Number(days));
  return formatDateYMD(d);
}

function getTodayPKT() {
  // Asia/Karachi is UTC+5
  const now = new Date();
  const pkt = new Date(now.getTime() + 5 * 60 * 60 * 1000);
  return pkt.toISOString().slice(0, 10);
}

async function createTables() {
  const pk = getPkType();
  const ts = getTimestampDefault();

  await run(`
    CREATE TABLE IF NOT EXISTS gym_settings (
      id ${pk},
      gym_name TEXT NOT NULL DEFAULT 'Iron Fit Gym Pakistan',
      owner_name TEXT NOT NULL DEFAULT 'Gym Owner',
      owner_whatsapp TEXT NOT NULL DEFAULT '923001234567',
      owner_email TEXT NOT NULL DEFAULT 'owner@ironfitgym.pk',
      currency TEXT NOT NULL DEFAULT 'PKR',
      jazzcash_number TEXT NOT NULL DEFAULT '0300-1234567',
      jazzcash_title TEXT NOT NULL DEFAULT 'Iron Fit Gym',
      easypaisa_number TEXT NOT NULL DEFAULT '0345-1234567',
      easypaisa_title TEXT NOT NULL DEFAULT 'Iron Fit Gym',
      nayapay_sadapay TEXT NOT NULL DEFAULT '0300-1234567 (SadaPay)',
      bank_name TEXT NOT NULL DEFAULT 'Meezan Bank',
      bank_account_title TEXT NOT NULL DEFAULT 'Iron Fit Gym',
      bank_iban TEXT NOT NULL DEFAULT 'PK36MEZN0002010101234567',
      raast_id TEXT NOT NULL DEFAULT '03001234567',
      safepay_checkout_url TEXT NOT NULL DEFAULT '',
      auto_reminder_enabled ${getBoolDefault(true)},
      auto_daily_report_enabled ${getBoolDefault(true)},
      auto_expire_enabled ${getBoolDefault(true)},
      updated_at ${ts}
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS plans (
      id ${pk},
      name TEXT NOT NULL,
      duration_days INTEGER NOT NULL,
      price INTEGER NOT NULL,
      is_active ${getBoolDefault(true)},
      created_at ${ts}
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS members (
      id ${pk},
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT DEFAULT '',
      plan_id INTEGER,
      plan_name TEXT NOT NULL,
      fee_amount INTEGER NOT NULL,
      join_date TEXT NOT NULL,
      valid_till TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PAID',
      payment_method TEXT NOT NULL DEFAULT 'JazzCash',
      renew_token TEXT NOT NULL UNIQUE,
      notes TEXT DEFAULT '',
      created_at ${ts},
      updated_at ${ts}
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS payments (
      id ${pk},
      member_id INTEGER NOT NULL,
      member_name TEXT NOT NULL,
      plan_id INTEGER,
      plan_name TEXT NOT NULL,
      amount INTEGER NOT NULL,
      method TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'WALLET',
      reference_id TEXT DEFAULT '',
      proof_note TEXT DEFAULT '',
      proof_image TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PAID',
      paid_at TEXT DEFAULT '',
      created_at ${ts}
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS notification_logs (
      id ${pk},
      member_id INTEGER,
      member_name TEXT NOT NULL,
      phone TEXT DEFAULT '',
      type TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'WHATSAPP',
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PREPARED',
      sent_at ${ts}
    )
  `);
}

async function seedInitialData() {
  const existingSettings = await get('SELECT id FROM gym_settings LIMIT 1');
  if (!existingSettings) {
    await run(
      `INSERT INTO gym_settings (
        gym_name, owner_name, owner_whatsapp, owner_email, currency,
        jazzcash_number, jazzcash_title, easypaisa_number, easypaisa_title,
        nayapay_sadapay, bank_name, bank_account_title, bank_iban, raast_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        'Iron Fit Gym Pakistan',
        'Hamza Khan',
        '923001234567',
        'owner@ironfitgym.pk',
        'PKR',
        '0300-1234567',
        'Iron Fit Gym',
        '0345-1234567',
        'Iron Fit Gym',
        '0300-1234567 (SadaPay / NayaPay)',
        'Meezan Bank',
        'Iron Fit Gym',
        'PK36MEZN0002010101234567',
        '03001234567',
      ]
    );
  }

  const existingPlans = await get('SELECT id FROM plans LIMIT 1');
  if (!existingPlans) {
    const defaultPlans = [
      ['1 Month', 30, 3000],
      ['3 Months', 90, 8000],
      ['6 Months', 180, 15000],
      ['12 Months', 365, 28000],
    ];
    for (const [name, days, price] of defaultPlans) {
      await run('INSERT INTO plans (name, duration_days, price) VALUES ($1, $2, $3)', [name, days, price]);
    }
  }

  if (process.env.SEED_DEMO !== 'false') {
    const existingMember = await get('SELECT id FROM members LIMIT 1');
    if (!existingMember) {
      const plansRes = await query('SELECT * FROM plans ORDER BY duration_days ASC');
      const plans = plansRes.rows;
      const p1 = plans[0] || { id: 1, name: '1 Month', duration_days: 30, price: 3000 };
      const p3 = plans[1] || { id: 2, name: '3 Months', duration_days: 90, price: 8000 };
      const p6 = plans[2] || { id: 3, name: '6 Months', duration_days: 180, price: 15000 };
      const p12 = plans[3] || { id: 4, name: '12 Months', duration_days: 365, price: 28000 };

      const today = getTodayPKT();
      const samples = [
        {
          name: 'Usman Tariq',
          phone: '923001112233',
          plan: p3,
          join_date: addDaysYMD(today, -88),
          valid_till: addDaysYMD(today, 2), // Exactly 2 days left -> triggers 2-day WhatsApp reminder!
          status: 'PAID',
          method: 'JazzCash',
          cat: 'WALLET',
          ref: 'JC-9948210',
        },
        {
          name: 'Ayesha Siddiqui',
          phone: '923214445566',
          plan: p1,
          join_date: addDaysYMD(today, -28),
          valid_till: addDaysYMD(today, 2), // Also 2 days left!
          status: 'PENDING',
          method: 'EasyPaisa',
          cat: 'WALLET',
          ref: '',
        },
        {
          name: 'Bilal Ahmed',
          phone: '923337778899',
          plan: p6,
          join_date: addDaysYMD(today, -30),
          valid_till: addDaysYMD(today, 150),
          status: 'PAID',
          method: 'Meezan Bank (Raast)',
          cat: 'BANK',
          ref: 'IBFT-552019',
        },
        {
          name: 'Saad Mahmood',
          phone: '923459990011',
          plan: p1,
          join_date: addDaysYMD(today, -31),
          valid_till: addDaysYMD(today, -1),
          status: 'VERIFYING',
          method: 'EasyPaisa',
          cat: 'WALLET',
          ref: 'EP-8837124',
        },
        {
          name: 'Zainab Raza',
          phone: '923125556677',
          plan: p12,
          join_date: addDaysYMD(today, -60),
          valid_till: addDaysYMD(today, 305),
          status: 'PAID',
          method: 'SadaPay',
          cat: 'WALLET',
          ref: 'SP-772190',
        },
        {
          name: 'Hassan Nawaz',
          phone: '923016667788',
          plan: p1,
          join_date: addDaysYMD(today, -35),
          valid_till: addDaysYMD(today, -5),
          status: 'EXPIRED',
          method: 'Cash',
          cat: 'CASH',
          ref: '',
        },
      ];

      for (const s of samples) {
        const token = crypto.randomBytes(6).toString('hex');
        const inserted = await run(
          `INSERT INTO members (
            name, phone, plan_id, plan_name, fee_amount, join_date, valid_till, status, payment_method, renew_token
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [s.name, s.phone, s.plan.id, s.plan.name, s.plan.price, s.join_date, s.valid_till, s.status, s.method, token]
        );
        const memberId = inserted.rows[0].id;
        if (s.status === 'PAID' || s.status === 'VERIFYING') {
          await run(
            `INSERT INTO payments (
              member_id, member_name, plan_id, plan_name, amount, method, category, reference_id, proof_note, status, paid_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              memberId,
              s.name,
              s.plan.id,
              s.plan.name,
              s.plan.price,
              s.method,
              s.cat,
              s.ref,
              s.status === 'VERIFYING' ? 'Member submitted EasyPaisa TID via online renewal link' : 'Initial membership fee',
              s.status === 'PAID' ? 'PAID' : 'VERIFYING',
              s.status === 'PAID' ? s.join_date : '',
            ]
          );
        }
      }
    }
  }
}

async function initDb() {
  if (!initPromise) {
    initPromise = (async () => {
      await createTables();
      await seedInitialData();
    })().catch((err) => {
      initPromise = null;
      if (pgPool && pgPool.__dbHostInfo && !err.message.includes(pgPool.__dbHostInfo)) {
        err.message = `${err.message} (host: ${pgPool.__dbHostInfo})`;
      }
      throw err;
    });
  }
  return initPromise;
}

function getDbInfo() {
  return {
    engine: usePostgres ? 'PostgreSQL (Cloud/Live)' : 'SQLite (Local File)',
    isPersistentCloud: usePostgres,
  };
}

module.exports = {
  initDb,
  query,
  get,
  run,
  getDbInfo,
  getTodayPKT,
  addDaysYMD,
  formatDateYMD,
};
