# Gym Automation System — Pakistan (PKR)

Complete web application with **Supabase (PostgreSQL)** database, online wallet & banking payments (`JazzCash`, `EasyPaisa`, `SadaPay/NayaPay`, `Bank Raast/IBFT`), 2-day WhatsApp expiry reminders, and daily 08:00 AM PKT owner reports.

## Local Run
```bash
npm install
npm start
```
Open `http://localhost:3000` (local default password in `.env` is `admin123`).

## 100% Free Live Setup: Supabase + Vercel

### 1. Supabase (Free PostgreSQL Database)
1. Go to [supabase.com](https://supabase.com) and create a new **Free** project.
2. Open **Connect** (or **Project Settings → Database → Connection string → Transaction pooler**) and copy the **URI** (port `6543`, IPv4 compatible for Vercel serverless).
3. Replace `[YOUR-PASSWORD]` with your Supabase database password.
   - *(Optional)* You can also view or run `supabase/schema.sql` in **SQL Editor**, though the app creates all 5 tables automatically on startup.

### 2. Vercel (Free Live Hosting)
1. Push this repo to GitHub.
2. Import the repository at [vercel.com](https://vercel.com) (Hobby Free Plan).
3. Add these **Environment Variables** in Vercel:
   - `DATABASE_URL` = your Supabase Pooler URI (`postgresql://postgres....`)
   - `ADMIN_PASSWORD` = your strong admin login password
   - `SESSION_SECRET` = random 32+ char secret
   - `CRON_SECRET` = random secret for daily 08:00 AM automation
   - `APP_BASE_URL` = your live Vercel domain (e.g. `https://your-gym.vercel.app`)
4. Click **Deploy**.
5. Daily **08:00 AM PKT** automation runs via `vercel.json` (`0 3 * * *` UTC = `08:00 AM PKT`) — and our daily job also keeps Supabase active on the free tier!
