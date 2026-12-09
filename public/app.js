let state = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatPKR(n) {
  return 'Rs. ' + Number(n || 0).toLocaleString('en-PK');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/auth/')) {
      showLogin();
    }
    const msg = data.detail ? `${data.error || 'Error'}: ${data.detail}` : data.error || 'Request failed';
    throw new Error(msg);
  }
  return data;
}

function statusPill(status) {
  const s = String(status || 'PENDING').toUpperCase();
  if (s === 'PAID') return `<span class="pill pill-paid">PAID ✓</span>`;
  if (s === 'VERIFYING') return `<span class="pill pill-verifying">VERIFYING</span>`;
  if (s === 'EXPIRED') return `<span class="pill pill-expired">EXPIRED</span>`;
  return `<span class="pill pill-pending">${esc(s)}</span>`;
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('hidden', p.id !== `tab-${tabName}`);
  });
}

function showLogin(usingDefault = false) {
  document.getElementById('appView').classList.add('hidden');
  document.getElementById('loginView').classList.remove('hidden');
  document.getElementById('defaultPassHint').classList.toggle('hidden', !usingDefault);
}

function showApp() {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
}

async function checkAuthAndBoot() {
  try {
    const me = await api('/api/auth/me');
    if (me.authenticated) {
      showApp();
      try {
        await loadDashboard();
      } catch (dashErr) {
        showLogin(me.usingDefaultPassword);
        const errBox = document.getElementById('loginError');
        errBox.textContent = dashErr.message;
        errBox.classList.remove('hidden');
      }
    } else {
      showLogin(me.usingDefaultPassword);
    }
  } catch (err) {
    showLogin(false);
    const errBox = document.getElementById('loginError');
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
}

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = document.getElementById('loginError');
  errBox.classList.add('hidden');
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password: document.getElementById('loginPassword').value }),
    });
    showApp();
    await loadDashboard();
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
});

async function logout() {
  await api('/api/auth/logout', { method: 'POST' });
  showLogin();
}

async function loadDashboard() {
  state = await api('/api/dashboard');
  renderAll();
}

function renderAll() {
  if (!state) return;
  const { settings, stats, plans, dbInfo, today } = state;

  document.getElementById('headerGymName').textContent = settings.gym_name;
  document.getElementById('newMemberCardHeading').textContent = `NEW MEMBER · ${settings.gym_name.toUpperCase()}`;
  document.getElementById('dbBadge').textContent = dbInfo.engine;
  document.getElementById('todayLabel').textContent = `Today: ${today}`;
  document.getElementById('reportDateLabel').textContent = `Daily Gym Summary · ${today}`;

  document.getElementById('tabMembersCount').textContent = stats.totalMembers;
  document.getElementById('tabVerifyCount').textContent = stats.verifyingCount;
  document.getElementById('tabExpiringCount').textContent = stats.expiringSoonCount;

  const verifyBanner = document.getElementById('verifyAlertBanner');
  if (stats.verifyingCount > 0) {
    verifyBanner.classList.remove('hidden');
    document.getElementById('verifyAlertText').textContent =
      `${stats.verifyingCount} member(s) ne online JazzCash/EasyPaisa/Bank TID submit kiya hai. Approve karne par status PAID ho jayega.`;
  } else {
    verifyBanner.classList.add('hidden');
  }

  // KPIs
  const total = Math.max(1, stats.totalMembers);
  document.getElementById('kpiActive').textContent = stats.activeMembers;
  document.getElementById('barActive').style.width = `${Math.round((stats.activeMembers / total) * 100)}%`;

  document.getElementById('kpiExpired').textContent = stats.expiredMembers;
  document.getElementById('barExpired').style.width = `${Math.round((stats.expiredMembers / total) * 100)}%`;

  document.getElementById('kpiPending').textContent = formatPKR(stats.pendingPaymentsAmount);
  document.getElementById('barPending').style.width = `${Math.min(100, Math.round((stats.pendingCount / total) * 100))}%`;

  document.getElementById('kpiRevenue').textContent = formatPKR(stats.totalCollected);

  document.getElementById('repActive').textContent = stats.activeMembers;
  document.getElementById('repExpired').textContent = stats.expiredMembers;
  document.getElementById('repPending').textContent = formatPKR(stats.pendingPaymentsAmount);
  document.getElementById('repVerifying').textContent = stats.verifyingCount;

  // Populate Plan dropdowns
  const planSelects = [document.getElementById('newMemberPlan'), document.getElementById('payPlanId')];
  planSelects.forEach((sel) => {
    const prev = sel.value;
    sel.innerHTML = plans
      .map((p) => `<option value="${p.id}">${esc(p.name)} — ${formatPKR(p.price)} (${p.duration_days}d)</option>`)
      .join('');
    if (prev) sel.value = prev;
  });

  renderOverviewExpiring();
  renderMembers();
  renderPayments();
  renderAutomations();
  renderSettings();
}

function renderOverviewExpiring() {
  const box = document.getElementById('overviewExpiringList');
  if (!state.expiringIn2Days.length) {
    box.innerHTML = `<div style="color:var(--muted); font-size:13.5px;">Aaj kisi member ka plan 2 din ke andar expire nahi ho raha.</div>`;
    return;
  }
  box.innerHTML = state.expiringIn2Days
    .map(
      (m) => `
      <div style="border:1px solid var(--border); border-radius:12px; padding:12px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
        <div>
          <strong>${esc(m.name)}</strong> <span class="pill pill-maroon">${m.days_left === 0 ? 'EXPIRES TODAY' : `${m.days_left} DAYS LEFT`}</span>
          <div style="font-size:12.5px; color:var(--muted); margin-top:3px;">
            ${esc(m.plan_name)} · ${formatPKR(m.fee_amount)} · Valid till ${esc(m.valid_till)}
          </div>
        </div>
        <div style="display:flex; gap:6px;">
          <a href="${esc(m.wa_link)}" target="_blank" class="btn btn-green btn-sm">WhatsApp Reminder</a>
          <button class="btn btn-outline btn-sm" onclick="copyText('${esc(m.renew_url)}', 'Online renewal link copied!')">Copy Pay Link</button>
        </div>
      </div>`
    )
    .join('');
}

function renderMembers() {
  const q = document.getElementById('memberSearch').value.trim().toLowerCase();
  const filter = document.getElementById('memberFilter').value;
  const tbody = document.getElementById('membersTableBody');

  const rows = state.members.filter((m) => {
    const matchText = !q || m.name.toLowerCase().includes(q) || m.phone.includes(q);
    const matchStatus = filter === 'ALL' || String(m.status).toUpperCase() === filter;
    return matchText && matchStatus;
  });

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--muted);">No members found.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((m) => {
      const daysTag =
        m.days_left < 0
          ? `<span style="color:var(--red); font-size:11.5px; font-weight:600;">Expired ${Math.abs(m.days_left)}d ago</span>`
          : m.days_left <= 2
          ? `<span style="color:var(--amber); font-size:11.5px; font-weight:700;">${m.days_left} days left</span>`
          : `<span style="color:var(--muted); font-size:11.5px;">${m.days_left} days left</span>`;

      const waMsg = encodeURIComponent(
        `Assalam-o-Alaikum ${m.name} 💪\n${state.settings.gym_name} Membership: ${m.plan_name} (${formatPKR(m.fee_amount)})\nValid Till: ${m.valid_till}\nOnline Renew Link: ${m.renew_url}`
      );
      const waHref = `https://wa.me/${m.phone}?text=${waMsg}`;

      return `
        <tr>
          <td>
            <strong>${esc(m.name)}</strong>
            <div style="font-size:12px; color:var(--muted);" class="mono">+${esc(m.phone)}</div>
          </td>
          <td>
            <strong>${esc(m.plan_name)}</strong>
            <div style="font-size:12px; color:var(--muted);">${formatPKR(m.fee_amount)} · ${esc(m.payment_method)}</div>
          </td>
          <td>
            <div>${esc(m.valid_till)}</div>
            ${daysTag}
          </td>
          <td>${statusPill(m.status)}</td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-primary btn-sm" onclick="openPayModal(${m.id})">Pay / Renew</button>
              <a href="${esc(m.renew_url)}" target="_blank" class="btn btn-outline btn-sm">Pay Page</a>
              <button class="btn btn-outline btn-sm" onclick="copyText('${esc(m.renew_url)}', 'Pay link copied!')">Copy Link</button>
              <a href="${waHref}" target="_blank" class="btn btn-green btn-sm">WhatsApp</a>
              <button class="btn btn-danger-outline btn-sm" onclick="deleteMember(${m.id}, '${esc(m.name)}')">Delete</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');
}

function renderPayments() {
  const verifyBox = document.getElementById('verifyingPaymentsList');
  const pendingVerify = state.payments.filter((p) => p.status === 'VERIFYING' || p.status === 'PENDING');

  if (!pendingVerify.length) {
    verifyBox.innerHTML = `<div style="color:var(--muted); font-size:13.5px;">Abhi koi online payment verification ke liye pending nahi hai.</div>`;
  } else {
    verifyBox.innerHTML = pendingVerify
      .map(
        (p) => `
      <div style="border:1px solid #bfdbfe; background:#f8fbff; border-radius:12px; padding:14px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
        <div>
          <strong>${esc(p.member_name)}</strong> · <span class="pill pill-maroon">${formatPKR(p.amount)}</span> ${statusPill(p.status)}
          <div style="font-size:13px; margin-top:5px;">
            Method: <strong>${esc(p.method)}</strong> | TID / Ref: <strong class="mono">${esc(p.reference_id || 'N/A')}</strong>
          </div>
          ${p.proof_note ? `<div style="font-size:12px; color:var(--muted); margin-top:3px;">Note: ${esc(p.proof_note)}</div>` : ''}
          ${p.proof_image ? `<div style="margin-top:8px;"><img src="${esc(p.proof_image)}" alt="Receipt" style="max-height:110px; border-radius:8px; border:1px solid var(--border);" /></div>` : ''}
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-green btn-sm" onclick="verifyPayment(${p.id}, 'approve')">Approve &amp; Mark PAID ✓</button>
          <button class="btn btn-danger-outline btn-sm" onclick="verifyPayment(${p.id}, 'reject')">Reject</button>
        </div>
      </div>`
      )
      .join('');
  }

  const tbody = document.getElementById('paymentsTableBody');
  if (!state.payments.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--muted);">No payments recorded yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.payments
    .map(
      (p) => `
    <tr>
      <td>${esc(p.paid_at || String(p.created_at).slice(0, 10))}</td>
      <td><strong>${esc(p.member_name)}</strong></td>
      <td>${esc(p.plan_name)}</td>
      <td><strong>${formatPKR(p.amount)}</strong></td>
      <td>
        <div>${esc(p.method)} <span class="pill pill-maroon">${esc(p.category)}</span></div>
        <div style="font-size:11.5px; color:var(--muted);" class="mono">${esc(p.reference_id || '-')}</div>
      </td>
      <td>${statusPill(p.status)}</td>
    </tr>`
    )
    .join('');
}

function renderAutomations() {
  const s = state.settings;
  document.getElementById('toggleReminder').checked = Boolean(s.auto_reminder_enabled && s.auto_reminder_enabled !== '0');
  document.getElementById('toggleDailyReport').checked = Boolean(s.auto_daily_report_enabled && s.auto_daily_report_enabled !== '0');
  document.getElementById('toggleAutoExpire').checked = Boolean(s.auto_expire_enabled && s.auto_expire_enabled !== '0');

  const tbody = document.getElementById('logsTableBody');
  if (!state.logs.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--muted);">No automation logs yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.logs
    .map(
      (l) => `
    <tr>
      <td style="font-size:12px;">${esc(String(l.sent_at).replace('T', ' ').slice(0, 19))}</td>
      <td><span class="pill pill-maroon">${esc(l.type)}</span></td>
      <td><strong>${esc(l.member_name)}</strong></td>
      <td><span class="pill pill-paid">${esc(l.status)}</span></td>
      <td style="max-width:380px; white-space:pre-line; font-size:12px; color:var(--muted);">${esc(l.message)}</td>
    </tr>`
    )
    .join('');
}

function renderSettings() {
  const s = state.settings;
  document.getElementById('setGymName').value = s.gym_name || '';
  document.getElementById('setOwnerName').value = s.owner_name || '';
  document.getElementById('setOwnerWa').value = s.owner_whatsapp || '';
  document.getElementById('setOwnerEmail').value = s.owner_email || '';
  document.getElementById('setJcNum').value = s.jazzcash_number || '';
  document.getElementById('setJcTitle').value = s.jazzcash_title || '';
  document.getElementById('setEpNum').value = s.easypaisa_number || '';
  document.getElementById('setEpTitle').value = s.easypaisa_title || '';
  document.getElementById('setNayaSada').value = s.nayapay_sadapay || '';
  document.getElementById('setBankName').value = s.bank_name || '';
  document.getElementById('setBankTitle').value = s.bank_account_title || '';
  document.getElementById('setBankIban').value = s.bank_iban || '';
  document.getElementById('setRaastId').value = s.raast_id || '';
  document.getElementById('setSafepayUrl').value = s.safepay_checkout_url || '';

  const tbody = document.getElementById('plansTableBody');
  tbody.innerHTML = state.plans
    .map(
      (p) => `
    <tr>
      <td><strong>${esc(p.name)}</strong></td>
      <td>${p.duration_days} Days</td>
      <td><strong>${formatPKR(p.price)}</strong></td>
      <td><button class="btn btn-danger-outline btn-sm" onclick="deletePlan(${p.id})">Delete</button></td>
    </tr>`
    )
    .join('');
}

// ==================== ACTIONS ====================
document.getElementById('newMemberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('joinGymBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const res = await api('/api/members', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('newMemberName').value,
        phone: document.getElementById('newMemberPhone').value,
        plan_id: document.getElementById('newMemberPlan').value,
        payment_method: document.getElementById('newMemberMethod').value,
        status: document.getElementById('newMemberStatus').value,
        reference_id: document.getElementById('newMemberRef').value,
      }),
    });
    document.getElementById('newMemberForm').reset();
    const waBtn = document.getElementById('welcomeWaBtn');
    waBtn.href = res.welcomeWaLink;
    waBtn.classList.remove('hidden');
    showToast('JOINED ✓ Member saved in database!');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'JOIN GYM';
  }
});

function openPayModal(memberId) {
  const m = state.members.find((x) => Number(x.id) === Number(memberId));
  if (!m) return;
  document.getElementById('payMemberId').value = m.id;
  document.getElementById('payPlanId').value = m.plan_id;
  document.getElementById('payRefId').value = '';
  document.getElementById('payModalMemberInfo').innerHTML =
    `Member: <strong>${esc(m.name)}</strong> · Current Valid Till: <strong>${esc(m.valid_till)}</strong>`;
  document.getElementById('payModalBackdrop').classList.remove('hidden');
}

function closePayModal() {
  document.getElementById('payModalBackdrop').classList.add('hidden');
}

document.getElementById('payModalForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('payMemberId').value;
  try {
    await api(`/api/members/${id}/mark-paid`, {
      method: 'POST',
      body: JSON.stringify({
        plan_id: document.getElementById('payPlanId').value,
        method: document.getElementById('payMethod').value,
        reference_id: document.getElementById('payRefId').value,
      }),
    });
    closePayModal();
    showToast('Payment recorded — Status PAID ✓');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
});

async function verifyPayment(paymentId, action) {
  try {
    await api(`/api/payments/${paymentId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    showToast(action === 'approve' ? 'Online payment approved — PAID ✓' : 'Payment rejected.');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

async function deleteMember(id, name) {
  if (!confirm(`Delete member "${name}"?`)) return;
  await api(`/api/members/${id}`, { method: 'DELETE' });
  showToast('Member deleted.');
  await loadDashboard();
}

async function triggerDailyReport() {
  try {
    const res = await api('/api/automation/run-daily-report', { method: 'POST' });
    const box = document.getElementById('dailyReportWaBox');
    const link = document.getElementById('dailyReportWaLink');
    link.href = res.wa_link;
    box.classList.remove('hidden');
    showToast('Daily 08:00 AM Report generated!');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

async function triggerTwoDayReminders() {
  try {
    const res = await api('/api/automation/run-reminders', { method: 'POST' });
    showToast(`2-Day Reminders prepared for ${res.count} member(s)!`);
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
}

async function triggerExpireCheck() {
  const res = await api('/api/automation/run-expire-check', { method: 'POST' });
  showToast(`Expired check done (${res.updated} updated).`);
  await loadDashboard();
}

async function saveAutomationToggles() {
  const s = state.settings;
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      ...s,
      auto_reminder_enabled: document.getElementById('toggleReminder').checked,
      auto_daily_report_enabled: document.getElementById('toggleDailyReport').checked,
      auto_expire_enabled: document.getElementById('toggleAutoExpire').checked,
    }),
  });
  showToast('Automation switch updated!');
  await loadDashboard();
}

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        gym_name: document.getElementById('setGymName').value,
        owner_name: document.getElementById('setOwnerName').value,
        owner_whatsapp: document.getElementById('setOwnerWa').value,
        owner_email: document.getElementById('setOwnerEmail').value,
        jazzcash_number: document.getElementById('setJcNum').value,
        jazzcash_title: document.getElementById('setJcTitle').value,
        easypaisa_number: document.getElementById('setEpNum').value,
        easypaisa_title: document.getElementById('setEpTitle').value,
        nayapay_sadapay: document.getElementById('setNayaSada').value,
        bank_name: document.getElementById('setBankName').value,
        bank_account_title: document.getElementById('setBankTitle').value,
        bank_iban: document.getElementById('setBankIban').value,
        raast_id: document.getElementById('setRaastId').value,
        safepay_checkout_url: document.getElementById('setSafepayUrl').value,
        auto_reminder_enabled: document.getElementById('toggleReminder').checked,
        auto_daily_report_enabled: document.getElementById('toggleDailyReport').checked,
        auto_expire_enabled: document.getElementById('toggleAutoExpire').checked,
      }),
    });
    showToast('Gym & Payment Settings saved!');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
});

document.getElementById('newPlanForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/plans', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('planName').value,
        duration_days: document.getElementById('planDays').value,
        price: document.getElementById('planPrice').value,
      }),
    });
    document.getElementById('newPlanForm').reset();
    showToast('Plan added!');
    await loadDashboard();
  } catch (err) {
    showToast('Error: ' + err.message);
  }
});

async function deletePlan(id) {
  if (!confirm('Delete this plan?')) return;
  await api(`/api/plans/${id}`, { method: 'DELETE' });
  showToast('Plan deleted.');
  await loadDashboard();
}

function copyText(text, msg = 'Copied!') {
  navigator.clipboard.writeText(text).then(() => showToast(msg));
}

checkAuthAndBoot();
