#!/usr/bin/env node
// Puts the Cloudflare Access login in front of /api only, for Bill Split, Weather Alert and Diet Mentor.
//
// Why: when the Access login covered the whole hostname, an installed app (PWA) whose 30-day Access
// session had run out could not fetch /sw.js either. Its service worker then never updated, and the
// phone kept an old version that showed only the app's own login form. With Access on /api only, the
// app itself (HTML, JS, CSS, icons, service worker: the same files as in the public GitHub repos)
// always loads and updates. Every piece of data still comes from /api, which stays behind the Access
// login, so nothing private becomes reachable. The Access application keeps its id, AUD (the API checks
// it) and policies; only its address changes from <hostname> to <hostname>/api.
//
//   CLOUDFLARE_API_TOKEN=... node scripts/cloudflare-api-only.mjs [--hostname bills.ninblack.com ...] [--dry-run]
//   CLOUDFLARE_API_TOKEN=... node scripts/cloudflare-api-only.mjs --revert   # the whole hostname again
//
// Without --hostname it does all three apps. Token scope: Account > Access: Apps and Policies: Edit.
// Re-running is safe. At the end it checks from the Internet that / loads and /api asks for the login.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) fail('Set CLOUDFLARE_API_TOKEN');

const args = process.argv.slice(2);
const values = (name) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]] : []));
const hostnames = values('hostname').length
  ? values('hostname')
  : ['bills.ninblack.com', 'weather.ninblack.com', 'diet.ninblack.com'];
const revert = args.includes('--revert');
const dryRun = args.includes('--dry-run');
const envFile = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'cloudflare-access.env'), 'utf8');
const account =
  values('account')[0] ?? envFile.match(/^ACCESS_ACCOUNT_ID=(\S+)$/m)?.[1] ?? fail('No account: pass --account <id>');

async function cf(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!data?.success) {
    const reason = data?.errors?.map((e) => `${e.code} ${e.message}`).join('; ') ?? `HTTP ${res.status}`;
    throw new Error(`${method} ${path}: ${reason}`);
  }
  return data.result;
}

const apps = await cf('GET', `/accounts/${account}/access/apps`);
let failed = false;

for (const host of hostnames) {
  const from = revert ? `${host}/api` : host;
  const to = revert ? host : `${host}/api`;
  const app = apps.find((a) => a.domain === from && a.type === 'self_hosted');
  if (!app) {
    if (apps.some((a) => a.domain === to)) step(`${host}: already ${to}, nothing to do`);
    else {
      step(`${host}: no Access application for ${from} or ${to}, skipped`);
      failed = true;
    }
    continue;
  }
  const policies = (app.policies ?? []).map((p) => ({ id: p.id, precedence: p.precedence }));
  if (!revert && policies.length === 0) {
    step(`${host}: "${app.name}" has no policies; left as is (it would open /api to nobody)`);
    failed = true;
    continue;
  }
  if (dryRun) {
    step(`${host}: would move "${app.name}" (${app.id}) from ${from} to ${to}`);
    continue;
  }
  const body = {
    name: app.name,
    type: app.type,
    domain: to,
    self_hosted_domains: [to],
    destinations: [{ type: 'public', uri: to }],
    session_duration: app.session_duration,
    app_launcher_visible: app.app_launcher_visible,
    allowed_idps: app.allowed_idps,
    auto_redirect_to_identity: app.auto_redirect_to_identity,
    policies,
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  await cf('PUT', `/accounts/${account}/access/apps/${app.id}`, body);
  step(`${host}: "${app.name}" now covers ${to} (same id, AUD and policies)`);
}

if (!dryRun) {
  // Cloudflare needs a few seconds to apply the change everywhere.
  await new Promise((r) => setTimeout(r, 8000));
  for (const host of hostnames) {
    const page = await fetch(`https://${host}/`, { redirect: 'manual' });
    const apiRes = await fetch(`https://${host}/api/health`, { redirect: 'manual' });
    const login = (apiRes.headers.get('location') ?? '').includes('cloudflareaccess.com');
    const pageOk = revert ? page.status === 302 : page.status === 200;
    step(`${host}: / -> ${page.status}, /api/health -> ${apiRes.status}${login ? ' (Access login)' : ''}`);
    if (!pageOk || !login) {
      failed = true;
      step(`${host}: NOT as expected; run again in a minute, or with --revert to undo`);
    }
  }
}
console.log(failed ? '\nFinished with problems (see above).' : '\nDone.');
process.exit(failed ? 1 : 0);

function step(text) {
  console.log(`>> ${text}`);
}
function fail(text) {
  console.error(text);
  process.exit(1);
}
