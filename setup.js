// Creates a local owner account (first run only), then imports workflow.json fresh and activates it.
// Re-running replaces the workflow, which also clears the duplicate guard so the demo can be repeated.
const fs = require('fs');
const crypto = require('crypto');
const BASE = process.env.N8N_URL || 'http://127.0.0.1:5678';
const OWNER_FILE = '.local/owner.json';
fs.mkdirSync('.local', { recursive: true });
let cookie = '';
async function api(method, path, body) {
  const res = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', 'browser-id': 'demo-setup', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.getSetCookie?.() || [];
  if (sc.length) cookie = sc.map((c) => c.split(';')[0]).join('; ');
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); }
  catch { throw new Error(`${method} ${path} -> ${res.status} non-JSON response: ${text.slice(0, 120)}`); }
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`), { status: res.status });
  return json.data ?? json;
}
(async () => {
  if (!fs.existsSync(OWNER_FILE)) {
    // n8n requires 8+ characters, one uppercase letter and one number. The password never leaves .local/.
    const owner = { email: 'demo-owner@example.com', password: 'Pw1-' + crypto.randomBytes(9).toString('hex') };
    await api('POST', '/rest/owner/setup', { ...owner, firstName: 'Demo', lastName: 'Owner' });
    fs.writeFileSync(OWNER_FILE, JSON.stringify(owner));
  }
  const owner = JSON.parse(fs.readFileSync(OWNER_FILE, 'utf8'));
  await api('POST', '/rest/login', { emailOrLdapLoginId: owner.email, password: owner.password });
  const wf = JSON.parse(fs.readFileSync(process.env.WORKFLOW_FILE || 'workflow.json', 'utf8'));
  const list = await api('GET', '/rest/workflows?filter=' + encodeURIComponent(JSON.stringify({ name: wf.name })));
  const rows = Array.isArray(list) ? list : (list && Array.isArray(list.data) ? list.data : null);
  if (!rows) throw new Error('Unexpected workflow list response from n8n');
  for (const w of rows) {
    if (w.name === wf.name) {
      try { await api('POST', `/rest/workflows/${w.id}/deactivate`, {}); } catch (e) { /* not active */ }
      await api('POST', `/rest/workflows/${w.id}/archive`, {}).catch(() => {});
      await api('DELETE', `/rest/workflows/${w.id}`).catch(() => {});
    }
  }
  const created = await api('POST', '/rest/workflows', wf);
  await api('POST', `/rest/workflows/${created.id}/activate`, { versionId: created.versionId });
  fs.writeFileSync('.local/wfid', created.id);
  // The production webhook registers a moment after activation. A GET on a POST-only webhook answers "Did you mean POST" once it is live.
  for (let i = 0; i < 40; i++) {
    const t = await fetch(BASE + '/webhook/new-contact').then((x) => x.text()).catch(() => '');
    if (/POST/.test(t) && !/not registered\./.test(t)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.log('Workflow imported and active. id =', created.id);
})().catch((e) => { console.error(e.message); process.exit(1); });
