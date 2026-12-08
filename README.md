# Gym Automation System — Pakistan (PKR)

Complete web application with **Supabase** database, online wallet & banking payments (`JazzCash`, `EasyPaisa`, `SadaPay/NayaPay`, `Bank Raast/IBFT`), 2-day WhatsApp expiry reminders, and daily 08:00 AM PKT owner reports.

## Local Run
```bash
npm install
npm start
```
Open `http://localhost:3000` (local default password in `.env` is `admin123`).

## 100% Free Live Setup: Supabase (API Key — No DB Password!) + Vercel

### 1. Supabase Setup
1. Open your project at [supabase.com](https://supabase.com).
2. Open **SQL Editor → New Query**, paste the contents of `supabase/schema.sql`, and click **Run** (creates all 5 tables and grants API key access).
3. Open **Project Settings → API** and copy:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **service_role** key (or **anon** key)

### 2. Vercel Live Hosting
1. Push this repo to GitHub (`zafichaudhary/GYM`).
2. In Vercel **Project Settings → Environment Variables**, add:
   - `SUPABASE_URL` = `https://xxxx.supabase.co`
   - `SUPABASE_SERVICE_ROLE_KEY` = your Supabase `service_role` key *(or use `SUPABASE_ANON_KEY`)*
   - `ADMIN_PASSWORD` = your strong admin login password
   - `SESSION_SECRET` = random 32+ char secret
   - `CRON_SECRET` = random secret for daily 08:00 AM automation
   - `APP_BASE_URL` = `https://gym-tau-blue.vercel.app`
   *(Remove `DATABASE_URL` if it had a wrong host so the app uses `SUPABASE_URL` + API Key!)*
3. Click **Redeploy**.
