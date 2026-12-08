// Sends sample leads to the local n8n webhook, waits for each to finish and measures timings.
// Output: results/run-results.json and results/run-results.md
const fs = require('fs');
const N8N = process.env.N8N_URL || 'http://127.0.0.1:5678';
const MOCK = process.env.MOCK_URL || 'http://127.0.0.1:4010';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => fetch(MOCK + '/admin/state').then((r) => r.json());

const LEADS = [
  { label: 'Normal lead', body: { contact_id: 'C-1001', event: 'contact.created' }, expect: 'SMS sent from AI reply' },
  { label: 'Same contact again (duplicate)', body: { contact_id: 'C-1001', event: 'contact.created' }, expect: 'Skipped, no second SMS' },
  { label: 'Forced AI failure (bad JSON twice)', body: { contact_id: 'C-1002', event: 'contact.created' }, expect: 'Retry once, then fallback template SMS' },
  { label: 'AI fails once, retry works', body: { contact_id: 'C-1003', event: 'contact.created' }, expect: 'SMS sent after one retry' },
  { label: 'Urgent lead', body: { contact_id: 'C-1005', event: 'contact.created' }, expect: 'SMS sent, lead quality hot' },
  { label: 'Unknown contact (CRM returns 404)', body: { contact_id: 'C-9999', event: 'contact.created' }, expect: 'Error alert email, no SMS' },
];

(async () => {
  await fetch(MOCK + '/admin/reset', { method: 'POST' });
  const results = [];
  for (const lead of LEADS) {
    const before = await state();
    const t0 = Date.now();
    const res = await fetch(N8N + '/webhook/new-contact', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(lead.body) });
    const ackMs = Date.now() - t0;
    let after, outcome = 'timeout', deliveredMs = null;
    for (let i = 0; i < 300; i++) {
      after = await state();
      if (after.log.length > before.log.length || after.alerts.length > before.alerts.length) break;
      await sleep(20);
    }
    const newSms = after.sms.slice(before.sms.length);
    const newLog = after.log.slice(before.log.length);
    const newAlert = after.alerts.slice(before.alerts.length);
    const newAi = after.ai.slice(before.ai.length);
    if (newSms.length) deliveredMs = new Date(newSms[0].at).getTime() - t0;
    const f = (newLog[0] && newLog[0].fields) || {};
    outcome = newAlert.length ? 'alert_sent' : f.status || outcome;
    results.push({
      label: lead.label, contact_id: lead.body.contact_id, expected: lead.expect, outcome, webhook_http_status: res.status,
      webhook_ack_ms: ackMs, webhook_to_sms_ms: deliveredMs, workflow_elapsed_ms: f.elapsed_ms ?? null,
      sms_sent: newSms.length, ai_calls: newAi.length, ai_source: f.ai_source || null, lead_quality: f.lead_quality || null,
      sms_text: newSms[0] ? newSms[0].content : null, alert_subject: newAlert[0] ? newAlert[0].subject : null,
    });
    await sleep(300);
  }
  // execution durations as recorded by n8n itself
  let execs = [];
  try {
    const { email, password } = JSON.parse(fs.readFileSync('.local/owner.json', 'utf8'));
    let cookie = '';
    const lr = await fetch(N8N + '/rest/login', { method: 'POST', headers: { 'content-type': 'application/json', 'browser-id': 'demo-run' }, body: JSON.stringify({ emailOrLdapLoginId: email, password }) });
    cookie = lr.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const wid = fs.readFileSync('.local/wfid', 'utf8').trim();
    const er = await fetch(N8N + `/rest/executions?limit=20&filter=${encodeURIComponent(JSON.stringify({ workflowId: wid }))}`, { headers: { cookie, 'browser-id': 'demo-run' } }).then((r) => r.json());
    execs = (er.data.results || []).map((e) => ({ id: e.id, status: e.status, duration_ms: new Date(e.stoppedAt) - new Date(e.startedAt) })).reverse();
    results.forEach((r, i) => { if (execs[i]) { r.n8n_execution_id = execs[i].id; r.n8n_execution_status = execs[i].status; r.n8n_execution_ms = execs[i].duration_ms; } });
  } catch (e) { console.error('Could not read execution list:', e.message); }
  fs.mkdirSync('results', { recursive: true });
  fs.writeFileSync('results/run-results.json', JSON.stringify(results, null, 2));
  const rows = results.map((r) => `| ${r.label} | ${r.contact_id} | ${r.outcome} | ${r.ai_calls} | ${r.webhook_to_sms_ms ?? 'n/a'} | ${r.n8n_execution_ms ?? 'n/a'} |`);
  const md = ['| Lead | Contact | Outcome | AI calls | Webhook to SMS (ms) | n8n execution (ms) |', '|---|---|---|---|---|---|', ...rows].join('\n');
  fs.writeFileSync('results/run-results.md', md + '\n');
  console.log(md);
  const sent = results.filter((r) => r.webhook_to_sms_ms != null).map((r) => r.webhook_to_sms_ms);
  console.log(`\nSMS delivered for ${sent.length} leads. Slowest: ${Math.max(...sent)} ms. Target: under 60000 ms.`);
})().catch((e) => { console.error(e); process.exit(1); });
