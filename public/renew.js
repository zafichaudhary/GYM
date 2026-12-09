let portalData = null;
let selectedCategory = 'WALLET';
let proofBase64 = '';

function formatPKR(n) {
  return 'Rs. ' + Number(n || 0).toLocaleString('en-PK');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function getTokenFromPath() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

function selectPayCategory(cat) {
  selectedCategory = cat;
  document.querySelectorAll('.method-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.cat === cat);
  });
  ['WALLET', 'BANK', 'CASH'].forEach((c) => {
    document.getElementById(`panel-${c}`).classList.toggle('hidden', c !== cat);
  });
  document.getElementById('tidFieldWrap').classList.toggle('hidden', cat === 'CASH');
  document.getElementById('proofUploadWrap').classList.toggle('hidden', cat === 'CASH');
}

function copyField(elId) {
  const text = document.getElementById(elId).textContent.trim();
  navigator.clipboard.writeText(text).then(() => showToast('Copied: ' + text));
}

document.getElementById('renewProofFile').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) {
    proofBase64 = '';
    return;
  }
  if (file.size > 1800000) {
    showToast('Screenshot 1.8 MB se chota select karein.');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    proofBase64 = reader.result || '';
  };
  reader.readAsDataURL(file);
});

async function loadPortal() {
  const token = getTokenFromPath();
  try {
    const res = await fetch(`/api/public/renew/${encodeURIComponent(token)}`);
    const data = await res.json();
    if (!res.ok) {
      const msg = data.detail ? `${data.error || 'Error'}: ${data.detail}` : data.error || 'Link not found';
      throw new Error(msg);
    }

    portalData = data;
    document.getElementById('loadingBox').classList.add('hidden');
    document.getElementById('portalBox').classList.remove('hidden');

    const { member, gym, plans } = data;
    document.getElementById('gymNameBadge').textContent = gym.gym_name;
    document.getElementById('memberNameTitle').textContent = member.name;
    document.getElementById('memberPhoneText').textContent = '+' + member.phone;
    document.getElementById('memberPlanText').textContent = `${member.plan_name} (${formatPKR(member.fee_amount)})`;
    document.getElementById('memberValidTill').textContent = member.valid_till;

    const status = String(member.status || 'PENDING').toUpperCase();
    const pillClass =
      status === 'PAID'
        ? 'pill-paid'
        : status === 'VERIFYING'
        ? 'pill-verifying'
        : status === 'EXPIRED'
        ? 'pill-expired'
        : 'pill-pending';
    document.getElementById('memberStatusPill').innerHTML = `<span class="pill ${pillClass}">${status}</span>`;

    const sel = document.getElementById('renewPlanSelect');
    sel.innerHTML = plans
      .map((p) => `<option value="${p.id}">${p.name} — ${formatPKR(p.price)} (${p.duration_days} days)</option>`)
      .join('');
    if (member.plan_id) sel.value = member.plan_id;

    document.getElementById('jcNumText').textContent = gym.jazzcash_number || 'Not set';
    document.getElementById('jcTitleText').textContent = `Title: ${gym.jazzcash_title || '-'}`;
    document.getElementById('epNumText').textContent = gym.easypaisa_number || 'Not set';
    document.getElementById('epTitleText').textContent = `Title: ${gym.easypaisa_title || '-'}`;
    document.getElementById('nayaSadaText').textContent = gym.nayapay_sadapay || 'Not set';
    document.getElementById('bankNameText').textContent = gym.bank_name || 'Bank Transfer';
    document.getElementById('bankTitleText').textContent = `Account Title: ${gym.bank_account_title || '-'}`;
    document.getElementById('bankIbanText').textContent = gym.bank_iban || 'Not set';
    document.getElementById('raastIdText').textContent = gym.raast_id || 'Not set';

    if (gym.safepay_checkout_url) {
      document.getElementById('gatewayBox').classList.remove('hidden');
      document.getElementById('safepayLink').href = gym.safepay_checkout_url;
    }
  } catch (err) {
    document.getElementById('loadingBox').classList.add('hidden');
    const errBox = document.getElementById('errorBox');
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  }
}

document.getElementById('renewSubmitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = getTokenFromPath();
  const btn = document.getElementById('renewSubmitBtn');
  btn.disabled = true;
  btn.textContent = 'Submitting...';

  const method =
    selectedCategory === 'WALLET'
      ? document.getElementById('walletMethodSelect').value
      : selectedCategory === 'BANK'
      ? document.getElementById('bankMethodSelect').value
      : 'Cash at Reception';

  try {
    const res = await fetch(`/api/public/renew/${encodeURIComponent(token)}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan_id: document.getElementById('renewPlanSelect').value,
        method,
        category: selectedCategory,
        reference_id: document.getElementById('renewTidInput').value,
        proof_note: document.getElementById('renewNoteInput').value,
        proof_image: proofBase64,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Submission failed');

    document.getElementById('renewSuccessBox').classList.remove('hidden');
    document.getElementById('notifyOwnerWaBtn').href = data.owner_wa_link;
    document.getElementById('memberStatusPill').innerHTML = `<span class="pill pill-verifying">${data.status}</span>`;
    showToast('Payment submitted successfully!');
  } catch (err) {
    showToast('Error: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit Payment for Instant Verification';
  }
});

loadPortal();
