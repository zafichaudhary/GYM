const https = require('https');
const { URL } = require('url');

function getSupabaseConfig() {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_PROJECT_URL ||
    ''
  )
    .trim()
    .replace(/\/$/, '');
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_KEY ||
    ''
  ).trim();
  return { url, key, enabled: Boolean(url && key) };
}

function restRequest(method, pathAndQuery, body = null, prefer = '') {
  const { url, key } = getSupabaseConfig();
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY) are required.');
  }

  const target = new URL(`${url}/rest/v1/${pathAndQuery}`);
  const payload = body !== null && body !== undefined ? JSON.stringify(body) : null;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method,
        timeout: 12000,
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(prefer ? { Prefer: prefer } : {}),
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            return resolve(parsed);
          }
          const msg =
            (parsed && (parsed.message || parsed.error_description || parsed.error)) ||
            `Supabase REST error (${res.statusCode})`;
          if (String(msg).includes('Could not find the table') || (parsed && parsed.code === '42P01')) {
            return reject(
              new Error(
                `Supabase tables are not created yet (${msg}). Run supabase/schema.sql once in your Supabase SQL Editor.`
              )
            );
          }
          return reject(new Error(`${msg} (HTTP ${res.statusCode})`));
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Supabase REST API request timed out'));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function select(table, { filters = [], order = '', limit = null } = {}) {
  const params = ['select=*'];
  for (const f of filters) params.push(f);
  if (order) params.push(`order=${encodeURIComponent(order)}`);
  if (limit) params.push(`limit=${Number(limit)}`);
  return (await restRequest('GET', `${table}?${params.join('&')}`)) || [];
}

async function insert(table, data) {
  const rows = await restRequest('POST', table, data, 'return=representation');
  return Array.isArray(rows) ? rows : [rows];
}

async function update(table, filters, data) {
  const qs = filters.join('&');
  const rows = await restRequest('PATCH', `${table}?${qs}`, data, 'return=representation');
  return Array.isArray(rows) ? rows : [];
}

async function remove(table, filters) {
  const qs = filters.join('&');
  await restRequest('DELETE', `${table}?${qs}`, null, 'return=minimal');
}

module.exports = {
  getSupabaseConfig,
  select,
  insert,
  update,
  remove,
};
