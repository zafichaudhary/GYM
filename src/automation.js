const db = require('./db');
const repo = require('./repo');
const { daysUntil, formatPKR, buildWhatsAppLink, sendWhatsAppCloudMessage } = require('./utils');

function boolFlag(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

async function computeDailySummary(baseUrl = 'http://localhost:3000') {
  const today = db.getTodayPKT();
  const settings = await repo.getSettings();
  const rawMembers = await repo.listMembers();
  const payments = await repo.listPayments(100);

  const members = rawMembers.map((m) => {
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

  const paidPayments = payments.filter((p) => p.status === 'PAID');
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
    payments,
  };
}

async function runAutoExpireJob() {
  const settings = await repo.getSettings();
  if (settings && !boolFlag(settings.auto_expire_enabled)) {
    return { skipped: true, updated: 0 };
  }
  const today = db.getTodayPKT();
  const updated = await repo.expireOldPaidMembers(today);
  return { skipped: false, updated };
}

async function runTwoDayReminderJob({ baseUrl = 'http://localhost:3000', force = false } = {}) {
  const summary = await computeDailySummary(baseUrl);
  const settings = summary.settings;
  if (!force && settings && !boolFlag(settings.auto_reminder_enabled)) {
    return { skipped: true, count: 0, reminders: [] };
  }

  const today = summary.today;
  const alreadySentIds = await repo.getReminderMemberIdsSentOnDate(today);

  const results = [];
  for (const m of summary.expiringIn2Days) {
    if (!force && alreadySentIds.has(Number(m.id))) continue;
    const delivery = await sendWhatsAppCloudMessage(m.phone, m.reminder_message);
    const statusLabel = delivery.delivered ? 'SENT_CLOUD_API' : 'PREPARED_WA_LINK';
    await repo.createLog({
      member_id: m.id,
      member_name: m.name,
      phone: m.phone,
      type: 'REMINDER_2D',
      channel: 'WHATSAPP',
      message: m.reminder_message,
      status: statusLabel,
    });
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

  await repo.createLog({
    member_id: null,
    member_name: settings ? settings.owner_name : 'Gym Owner',
    phone: ownerPhone,
    type: 'DAILY_REPORT',
    channel: 'WHATSAPP',
    message: reportMessage,
    status: statusLabel,
  });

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
