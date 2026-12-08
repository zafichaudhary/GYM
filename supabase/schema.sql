-- Supabase PostgreSQL Schema for Gym Automation System (Pakistan - PKR)
-- Note: The app also creates these tables automatically on first boot,
-- or you can run this file directly in Supabase -> SQL Editor.

CREATE TABLE IF NOT EXISTS gym_settings (
  id SERIAL PRIMARY KEY,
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
  auto_reminder_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  auto_daily_report_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  auto_expire_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS plans (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  duration_days INTEGER NOT NULL,
  price INTEGER NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS members (
  id SERIAL PRIMARY KEY,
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_logs (
  id SERIAL PRIMARY KEY,
  member_id INTEGER,
  member_name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'WHATSAPP',
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PREPARED',
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Allow Supabase API keys (anon & service_role) to access these tables
ALTER TABLE gym_settings DISABLE ROW LEVEL SECURITY;
ALTER TABLE plans DISABLE ROW LEVEL SECURITY;
ALTER TABLE members DISABLE ROW LEVEL SECURITY;
ALTER TABLE payments DISABLE ROW LEVEL SECURITY;
ALTER TABLE notification_logs DISABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

