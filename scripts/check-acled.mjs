// Run inside the dashboard container by scripts/check-acled.sh (do not paste).
// Logs in to ACLED with the container's own ACLED_EMAIL / ACLED_PASSWORD the
// way upstream does (server/_shared/acled-auth.ts: OAuth password grant,
// client_id "acled"), then asks the API for the last 14 days of Iran events.
// Prints status codes and counts only, never the password or the token.

// ACLED_CHECK_BASE is for testing against a local stand-in only.
const BASE = process.env.ACLED_CHECK_BASE || 'https://acleddata.com';
async function get(label, url, init) {
  try {
    return await fetch(url, init);
  } catch (err) {
    console.log(`${label}: could not reach ${new URL(url).host} (${err.cause?.code || err.message})`);
    console.log('       A network problem from this container, not your ACLED account.');
    process.exit(1);
  }
}

const email = process.env.ACLED_EMAIL?.trim();
const password = process.env.ACLED_PASSWORD?.trim();
if (!email || !password) {
  console.log('setup: this container has no ACLED_EMAIL / ACLED_PASSWORD.');
  console.log(process.env.ACLED_ACCESS_TOKEN
    ? '       It only has ACLED_ACCESS_TOKEN, a fixed token that expires after about a day.'
    : '       Add them (OpenShift: ./deploy.sh -e ACLED_EMAIL=... -E ACLED_PASSWORD) and restart it.');
  process.exit(2);
}

const login = await get('login', `${BASE}/oauth/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ username: email, password, grant_type: 'password', client_id: 'acled' }),
  signal: AbortSignal.timeout(20_000),
});
const token = await login.json().catch(() => ({}));
if (!token.access_token) {
  const why = token.error_description || token.error || token.message || '';
  console.log(`login: HTTP ${login.status} ${why}`);
  console.log('       Login failed: check the email and password (they are your acleddata.com login).');
  process.exit(1);
}
console.log(`login: HTTP ${login.status}, got a token (expires in ${Math.round((token.expires_in ?? 0) / 3600)} h)`);

const day = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
const params = new URLSearchParams({
  iso: '364', // Iran
  event_date: `${day(14)}|${day(0)}`,
  event_date_where: 'BETWEEN',
  limit: '5',
  _format: 'json',
});
const data = await get('data', `${BASE}/api/acled/read?${params}`, {
  headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
  signal: AbortSignal.timeout(30_000),
});
const body = await data.json().catch(() => ({}));
if (data.ok && Array.isArray(body.data)) {
  console.log(`data:  HTTP ${data.status}, ${body.data.length} Iran events in the last 14 days (limit 5)`);
  console.log('       ACLED works. Panels and risk scores fill in on the next seeder and risk-score runs.');
  process.exit(0);
}
console.log(`data:  HTTP ${data.status} ${body.message || body.error || JSON.stringify(body).slice(0, 200)}`);
if (data.status === 403) {
  console.log('       Logged in, but this account has no API access (ACLED gives it to some account types');
  console.log('       only, e.g. Research). Ask ACLED for API access on this account.');
}
process.exit(1);
