const db = require('./db');
const { daysUntil, formatPKR, buildWhatsAppLink, sendWhatsAppCloudMessage } = require('./utils');

function boolFlag(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

async function computeDailySummary(baseUrl = 'http://localhost:3000') {
  const today = db.getTodayPKT();
  const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
  const membersRes = await db.query('SELECT * FROM members ORDER BY id DESC');
  const paymentsRes = await db.query('SELECT * FROM payments ORDER BY id DESC LIMIT 100');

  const members = membersRes.rows.map((m) => {
    const dLeft = daysUntil(m.valid_till, today);
    const renewUrl = `${baseUrl}/renew/${m.renew_token}`;
    return { ...m, days_left: dLeft, renew_url: renewUrl };
  });

  const activeMembers = members.filter((m) => m.status === 'PAID' && m.days_left >= 0).length;
  const expiredMembers = members.filter((m) => m.status === 'EXPIRED' || m.days_left < 0).length;
  const pendingMembers = members.filter((m) => m.status !== 'PAID' || m.days_left < 0);
  const pendingPaymentsAmount = pendingMembers.reduce((sum, m) => sum + Number(m.fee_amount || 0), 0);
  const verifyingCount = members.filter((m) => m.status === 'VERIFYING').length;

  const expiringIn2Days = members
    .filter((m) => m.days_left >= 0 && m.days_left <= 2)
    .map((m) => {
      const gymName = settings ? settings.gym_name : 'Iron Fit Gym';
      const msg =
        `Assalam-o-Alaikum ${m.name} 💪\n` +
        `Aapka *${gymName}* (${m.plan_name}) plan *${m.valid_till}* ko khatam ho raha hai (${m.days_left === 0 ? 'Aaj aakhri din hai' : `${m.days_left} din baqi`}).\n` +
        `Fee: *${formatPKR(m.fee_amount)}*\n` +
        `Online Wallet (JazzCash/EasyPaisa) ya Bank App se renew karne ke liye link open karein:\n${m.renew_url}`;
      return {
        ...m,
        reminder_message: msg,
        wa_link: buildWhatsAppLink(m.phone, msg),
      };
    });

  const paidPayments = paymentsRes.rows.filter((p) => p.status === 'PAID');
  const totalCollected = paidPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);

  return {
    today,
    settings,
    stats: {
      totalMembers: members.length,
      activeMembers,
      expiredMembers,
      pendingCount: pendingMembers.length,
      pendingPaymentsAmount,
      verifyingCount,
      expiringSoonCount: expiringIn2Days.length,
      totalCollected,
    },
    expiringIn2Days,
    members,
    payments: paymentsRes.rows,
  };
}

async function runAutoExpireJob() {
  const settings = await db.get('SELECT * FROM gym_settings LIMIT 1');
  if (settings && !boolFlag(settings.auto_expire_enabled)) {
    return { skipped: true, updated: 0 };
  }
  const today = db.getTodayPKT();
  const res = await db.run(
    `UPDATE members SET status = 'EXPIRED', updated_at = $1 WHERE status = 'PAID' AND valid_till < $2`,
    [new Date().toISOString(), today]
  );
  return { skipped: false, updated: res.rowCount || 0 };
}

async function runTwoDayReminderJob({ baseUrl = 'http://localhost:3000', force = false } = {}) {
  const summary = await computeDailySummary(baseUrl);
  const settings = summary.settings;
  if (!force && settings && !boolFlag(settings.auto_reminder_enabled)) {
    return { skipped: true, count: 0, reminders: [] };
  }

  const today = summary.today;
  const sentTodayRes = await db.query(
    `SELECT member_id FROM notification_logs WHERE type = 'REMINDER_2D' AND substr(CAST(sent_at AS TEXT), 1, 10) = $1`,
    [today]
  );
  const alreadySentIds = new Set(sentTodayRes.rows.map((r) => Number(r.member_id)));

  const results = [];
  for (const m of summary.expiringIn2Days) {
    if (!force && alreadySentIds.has(Number(m.id))) continue;
    const delivery = await sendWhatsAppCloudMessage(m.phone, m.reminder_message);
    const statusLabel = delivery.delivered ? 'SENT_CLOUD_API' : 'PREPARED_WA_LINK';
    await db.run(
      `INSERT INTO notification_logs (member_id, member_name, phone, type, channel, message, status)
       VALUES ($1, $2, $3, 'REMINDER_2D', 'WHATSAPP', $4, $5)`,
      [m.id, m.name, m.phone, m.reminder_message, statusLabel]
    );
    results.push({
      member_id: m.id,
      name: m.name,
      phone: m.phone,
      days_left: m.days_left,
      status: statusLabel,
      wa_link: delivery.waLink,
      message: m.reminder_message,
    });
  }

  return { skipped: false, count: results.length, reminders: results };
}

async function runDailyOwnerReportJob({ baseUrl = 'http://localhost:3000', force = false } = {}) {
  const summary = await computeDailySummary(baseUrl);
  const settings = summary.settings;
  if (!force && settings && !boolFlag(settings.auto_daily_report_enabled)) {
    return { skipped: true };
  }

  const gymName = settings ? settings.gym_name : 'Iron Fit Gym';
  const ownerPhone = settings ? settings.owner_whatsapp : '';
  const { stats, today } = summary;

  const reportMessage =
    `📊 *${gymName} — Daily 08:00 AM Report* (${today})\n\n` +
    `✅ Active Members: *${stats.activeMembers}*\n` +
    `⚠️ Expired Members: *${stats.expiredMembers}*\n` +
    `💰 Pending Payments: *${formatPKR(stats.pendingPaymentsAmount)}* (${stats.pendingCount} members)\n` +
    `🕒 Online Verifications Waiting: *${stats.verifyingCount}*\n` +
    `🔔 Expiring in 2 Days: *${stats.expiringSoonCount}*`;

  const delivery = await sendWhatsAppCloudMessage(ownerPhone, reportMessage);
  const statusLabel = delivery.delivered ? 'SENT_CLOUD_API' : 'PREPARED_WA_LINK';

  await db.run(
    `INSERT INTO notification_logs (member_id, member_name, phone, type, channel, message, status)
     VALUES (NULL, $1, $2, 'DAILY_REPORT', 'WHATSAPP', $3, $4)`,
    [settings ? settings.owner_name : 'Gym Owner', ownerPhone, reportMessage, statusLabel]
  );

  return {
    skipped: false,
    status: statusLabel,
    reportMessage,
    wa_link: delivery.waLink,
    stats,
  };
}

async function runFullDailyAutomation(baseUrl = 'http://localhost:3000') {
  const expireResult = await runAutoExpireJob();
  const reminderResult = await runTwoDayReminderJob({ baseUrl, force: false });
  const reportResult = await runDailyOwnerReportJob({ baseUrl, force: false });
  return { expireResult, reminderResult, reportResult };
}

module.exports = {
  computeDailySummary,
  runAutoExpireJob,
  runTwoDayReminderJob,
  runDailyOwnerReportJob,
  runFullDailyAutomation,
};
