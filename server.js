const cron = require('node-cron');
const app = require('./src/app');
const repo = require('./src/repo');
const automation = require('./src/automation');

const PORT = Number(process.env.PORT || 3000);

async function start() {
  await repo.ensureReady();
  const dbInfo = repo.getDbInfo();

  // Schedule daily automation at 08:00 AM Pakistan Standard Time (Asia/Karachi)
  cron.schedule(
    '0 8 * * *',
    async () => {
      try {
        console.log('[CRON 08:00 AM PKT] Running daily expiry check, 2-day reminders & owner report...');
        const baseUrl = process.env.APP_BASE_URL || `http://localhost:${PORT}`;
        await automation.runFullDailyAutomation(baseUrl);
      } catch (err) {
        console.error('[CRON ERROR]', err);
      }
    },
    { timezone: 'Asia/Karachi' }
  );

  app.listen(PORT, () => {
    console.log(`\n🏋️ Gym Automation System running at: http://localhost:${PORT}`);
    console.log(`🗄️ Database Engine: ${dbInfo.engine}`);
    console.log(`⏰ Daily 08:00 AM PKT Automation Cron: Active\n`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
