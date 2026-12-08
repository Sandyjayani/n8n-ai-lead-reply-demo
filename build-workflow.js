// Generates workflow.json. Run: node build-workflow.js
const fs = require('fs');
let nid = 0;
const id = () => `n${String(++nid).padStart(2, '0')}-${Math.random().toString(16).slice(2, 10)}`;
const nodes = [];
const conns = {};
const add = (name, type, typeVersion, position, parameters, extra = {}) => {
  nodes.push({ parameters, id: id(), name, type, typeVersion, position, ...extra });
  return name;
};
const link = (from, to, out = 0) => {
  conns[from] = conns[from] || { main: [] };
  while (conns[from].main.length <= out) conns[from].main.push([]);
  conns[from].main[out].push({ node: to, type: 'main', index: 0 });
};
const S = (n) => `$('${n}').first().json`;
const cfg = `$('Load Settings').first().json`;
const ifBool = (expr) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: id(), leftValue: `={{ ${expr} }}`, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' }, options: {} });
const ifLt = (expr, n) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: id(), leftValue: `={{ ${expr} }}`, rightValue: n, operator: { type: 'number', operation: 'lt' } }], combinator: 'and' }, options: {} });
const http = (name, pos, method, url, body, extra = {}, opts = {}) => add(name, 'n8n-nodes-base.httpRequest', 4.2, pos, {
  method, url, ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}), ...(opts.headers ? { sendHeaders: true, headerParameters: { parameters: opts.headers } } : {}), options: { timeout: opts.timeout || 15000 },
}, extra);
const setNode = (name, pos, assignments) => add(name, 'n8n-nodes-base.set', 3.4, pos, { assignments: { assignments: assignments.map(([n, v]) => ({ id: id(), name: n, value: v, type: 'string' })) }, includeOtherFields: true, options: {} });
const code = (name, pos, js, extra = {}) => add(name, 'n8n-nodes-base.code', 2, pos, { jsCode: js }, extra);
const errOut = { onError: 'continueErrorOutput' };

// ---------- Section 1: intake and duplicate guard ----------
add('New Contact Webhook (from CRM)', 'n8n-nodes-base.webhook', 2, [0, 0], { httpMethod: 'POST', path: 'new-contact', responseMode: 'onReceived', options: { responseCode: 200 } }, { webhookId: '6f1d2c3a-5b7e-4a90-8c11-2d3e4f5a6b7c' });

add('Load Settings', 'n8n-nodes-base.set', 3.4, [240, 0], { assignments: { assignments: [
  ['contact_id', '={{ $json.body.contact_id }}'], ['source_event', '={{ $json.body.event || "contact.created" }}'],
  ['mock_base_url', 'http://127.0.0.1:4010'], ['business_name', 'Bright Smile Dental'], ['sms_from_number', '+15555550100'],
  ['alert_to_email', 'owner@example.com'], ['alert_from_email', 'alerts@example.com'], ['claude_model', 'claude-sonnet-4-5'],
].map(([n, v]) => ({ id: id(), name: n, value: v, type: 'string' })) }, includeOtherFields: false, options: {} });

code('Validate Payload and Duplicate Guard', [480, 0], `// Stops bad payloads and makes sure the same contact never gets two first messages.
const id = String($json.contact_id || '').trim();
if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
  throw new Error('Webhook payload has a missing or invalid contact_id');
}
const guard = $getWorkflowStaticData('global');
guard.claimed = guard.claimed || {};
const isDuplicate = Boolean(guard.claimed[id]);
if (!isDuplicate) guard.claimed[id] = new Date().toISOString(); // claim before doing any work
return [{ json: { ...$json, contact_id: id, is_duplicate: isDuplicate, received_at: Date.now(), received_at_iso: new Date().toISOString() } }];`, errOut);

add('Is Duplicate?', 'n8n-nodes-base.if', 2.2, [720, 0], ifBool('$json.is_duplicate'));
http('Log Duplicate Skipped (Airtable, mocked)', [960, -240], 'POST', `={{ ${cfg}.mock_base_url }}/mock/airtable/v0/appDEMO/Messages`,
  `={{ JSON.stringify({ fields: { logged_at: new Date().toISOString(), contact_id: $json.contact_id, status: 'duplicate_skipped', detail: 'This contact already received a first message. No second SMS was sent.' } }) }}`);

// ---------- Section 2: CRM lookup ----------
http('Fetch Contact from CRM (mocked)', [960, 0], 'GET', `={{ ${cfg}.mock_base_url }}/crm/contacts/{{ $json.contact_id }}`, null, errOut);
code('Trim Record for AI', [1200, 0], `// Keep only the fields the AI needs. The phone number and CRM internals never leave this workflow.
const ctx = ${S('Validate Payload and Duplicate Guard')};
const c = $json;
return [{ json: {
  ...ctx,
  phone: c.phone,
  contact: { first_name: c.first_name, service_interest: c.service_interest, source: c.source, notes: c.notes },
  full_name: [c.first_name, c.last_name].filter(Boolean).join(' '),
} }];`);

// ---------- Section 3: AI ----------
code('Prepare AI Request', [1440, 0], `// Builds the Claude Messages API request. attempt is 1 on the first pass and 2 on the single retry.
const attempt = $json.attempt || 1;
const system = [
  'You write the first text message to a new enquiry for ' + $json.business_name + ', a friendly local dental practice.',
  'Rules: warm, formal and human. Under 300 characters. Use the first name once. Do not give prices or medical advice. No emoji. No dashes used as punctuation.',
  'Offer to book an appointment and ask one simple question.',
  'Reply with JSON only, no extra text, in exactly this shape:',
  '{"sms_text": string, "lead_quality": "hot" | "warm" | "cold", "next_step": string}',
].join('\\n');
const body = {
  model: $json.claude_model,
  max_tokens: 400,
  temperature: 0.3,
  system,
  metadata: { user_id: $json.contact_id },
  messages: [{ role: 'user', content: JSON.stringify($json.contact) }],
};
return [{ json: { ...$json, attempt, request_body: body, use_real_claude: Boolean($env.ANTHROPIC_API_KEY) } }];`);
add('Claude API Key Set?', 'n8n-nodes-base.if', 2.2, [1680, 0], ifBool('$json.use_real_claude'));
http('Claude API (Anthropic Messages)', [1920, -120], 'POST', 'https://api.anthropic.com/v1/messages', '={{ JSON.stringify($json.request_body) }}',
  { onError: 'continueRegularOutput' },
  { timeout: 20000, headers: [{ name: 'x-api-key', value: '={{ $env.ANTHROPIC_API_KEY }}' }, { name: 'anthropic-version', value: '2023-06-01' }] });
http('AI Mock (no API key set, same JSON shape)', [1920, 120], 'POST', `={{ ${cfg}.mock_base_url }}/mock/anthropic/v1/messages`, '={{ JSON.stringify($json.request_body) }}',
  { onError: 'continueRegularOutput' }, { timeout: 20000 });

code('Parse and Validate AI JSON', [2200, 0], `// Reads the model reply, parses the JSON and checks every field. Never throws: a bad reply becomes ai_ok = false.
const ctx = ${S('Prepare AI Request')};
const r = $json;
let ok = false, error = '', out = {};
try {
  if (r.error) throw new Error(typeof r.error === 'string' ? r.error : (r.error.message || 'AI request failed'));
  const text = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const cleaned = text.replace(/^\`\`\`(?:json)?\\s*/i, '').replace(/\`\`\`$/, '').trim();
  const p = JSON.parse(cleaned);
  if (typeof p.sms_text !== 'string' || p.sms_text.length < 10 || p.sms_text.length > 320) throw new Error('sms_text missing or wrong length');
  if (!['hot', 'warm', 'cold'].includes(p.lead_quality)) throw new Error('lead_quality must be hot, warm or cold');
  if (typeof p.next_step !== 'string' || !p.next_step.trim()) throw new Error('next_step missing');
  out = { sms_text: p.sms_text.trim(), lead_quality: p.lead_quality, next_step: p.next_step.trim() };
  ok = true;
} catch (e) {
  error = e.message;
}
const { request_body, ...rest } = ctx;
return [{ json: { ...rest, ...out, ai_ok: ok, ai_error: error, attempts_used: ctx.attempt, attempt: ctx.attempt + 1, ai_source: ctx.use_real_claude ? 'claude' : 'mock-claude' } }];`);

add('AI Output Valid?', 'n8n-nodes-base.if', 2.2, [2440, 0], ifBool('$json.ai_ok'));
setNode('Use AI Message', [2680, -100], [['final_note', 'AI message accepted']]);
add('Retry Available?', 'n8n-nodes-base.if', 2.2, [2680, 200], ifLt('$json.attempts_used', 2));
add('Use Fallback Template', 'n8n-nodes-base.set', 3.4, [2920, 340], { assignments: { assignments: [
  ['sms_text', '=Hi {{ $json.contact.first_name }}, thank you for getting in touch with {{ $json.business_name }}. We have received your enquiry and a member of our team will contact you shortly to arrange a time. Reply STOP to opt out.'],
  ['lead_quality', 'unknown'], ['next_step', 'Review by hand: the AI reply was not usable, so the safe template was sent'], ['ai_source', 'fallback-template'],
].map(([n, v]) => ({ id: id(), name: n, value: v, type: 'string' })) }, includeOtherFields: true, options: {} });

// ---------- Section 4: delivery and logging ----------
add('Final SMS Ready', 'n8n-nodes-base.noOp', 1, [3200, 0], {});
http('Send SMS (QUO, mocked)', [3440, 0], 'POST', `={{ ${cfg}.mock_base_url }}/mock/quo/v1/messages`,
  `={{ JSON.stringify({ from: $json.sms_from_number, to: [$json.phone], content: $json.sms_text }) }}`, errOut);
code('Build Log Record', [3680, 0], `// Collects everything worth remembering, including how long the lead waited.
const m = ${S('Final SMS Ready')};
const sent = $json;
return [{ json: { fields: {
  logged_at: new Date().toISOString(), contact_id: m.contact_id, name: m.full_name, phone: m.phone, status: 'sent',
  ai_source: m.ai_source, ai_attempts: m.attempts_used || 0, lead_quality: m.lead_quality, next_step: m.next_step,
  sms_text: m.sms_text, elapsed_ms: Date.now() - m.received_at,
  detail: 'SMS ' + ((sent.data && sent.data.id) || 'queued') + (m.ai_source === 'fallback-template' ? ' (fallback template: ' + (m.ai_error || 'AI unavailable') + ')' : ''),
} } }];`);
http('Log to Airtable (mocked)', [3920, 0], 'POST', `={{ ${cfg}.mock_base_url }}/mock/airtable/v0/appDEMO/Messages`, '={{ JSON.stringify({ fields: $json.fields }) }}', errOut);

// ---------- Section 5: error alert ----------
code('Prepare Alert and Release Claim', [2200, 640], `// Any failure above lands here. We release the duplicate claim so a CRM retry can succeed, then write the alert.
const cfg = ${cfg};
const e = $json.error;
let message = typeof e === 'string' ? e : (e && (e.message || e.description)) || JSON.stringify($json).slice(0, 300);
if (/^404/.test(message)) message = 'The CRM has no contact with this id (HTTP 404).';
message = message.slice(0, 300);
const id = cfg.contact_id || 'unknown';
const guard = $getWorkflowStaticData('global');
if (guard.claimed && guard.claimed[id]) delete guard.claimed[id];
return [{ json: { contact_id: id, message, business_name: cfg.business_name, alert_to_email: cfg.alert_to_email, alert_from_email: cfg.alert_from_email, mock_base_url: cfg.mock_base_url,
  subject: 'Lead reply workflow failed for contact ' + id,
  text: 'The automatic first reply could not be completed for contact ' + id + '.\\n\\nReason: ' + message + '\\n\\nPlease follow up with this lead by hand. The duplicate guard has been released, so a retry from the CRM will run again.' } }];`);
http('Alert Email (SendGrid, mocked)', [2480, 640], 'POST', `={{ ${'$json'}.mock_base_url }}/mock/sendgrid/v3/mail/send`,
  `={{ JSON.stringify({ personalizations: [{ to: [{ email: $json.alert_to_email }] }], from: { email: $json.alert_from_email }, subject: $json.subject, content: [{ type: 'text/plain', value: $json.text }] }) }}`);
http('Log Failure (Airtable, mocked)', [2760, 640], 'POST', `={{ ${S('Prepare Alert and Release Claim')}.mock_base_url }}/mock/airtable/v0/appDEMO/Messages`, '', {});
// fix body for failure log (needs data from the alert node)
nodes[nodes.length - 1].parameters.jsonBody = `={{ JSON.stringify({ fields: { logged_at: new Date().toISOString(), contact_id: ${S('Prepare Alert and Release Claim')}.contact_id, status: 'failed', detail: ${S('Prepare Alert and Release Claim')}.message } }) }}`;
nodes[nodes.length - 1].parameters.sendBody = true;
nodes[nodes.length - 1].parameters.specifyBody = 'json';

// ---------- connections ----------
link('New Contact Webhook (from CRM)', 'Load Settings');
link('Load Settings', 'Validate Payload and Duplicate Guard');
link('Validate Payload and Duplicate Guard', 'Is Duplicate?', 0);
link('Validate Payload and Duplicate Guard', 'Prepare Alert and Release Claim', 1);
link('Is Duplicate?', 'Log Duplicate Skipped (Airtable, mocked)', 0);
link('Is Duplicate?', 'Fetch Contact from CRM (mocked)', 1);
link('Fetch Contact from CRM (mocked)', 'Trim Record for AI', 0);
link('Fetch Contact from CRM (mocked)', 'Prepare Alert and Release Claim', 1);
link('Trim Record for AI', 'Prepare AI Request');
link('Prepare AI Request', 'Claude API Key Set?');
link('Claude API Key Set?', 'Claude API (Anthropic Messages)', 0);
link('Claude API Key Set?', 'AI Mock (no API key set, same JSON shape)', 1);
link('Claude API (Anthropic Messages)', 'Parse and Validate AI JSON');
link('AI Mock (no API key set, same JSON shape)', 'Parse and Validate AI JSON');
link('Parse and Validate AI JSON', 'AI Output Valid?');
link('AI Output Valid?', 'Use AI Message', 0);
link('AI Output Valid?', 'Retry Available?', 1);
link('Retry Available?', 'Prepare AI Request', 0);
link('Retry Available?', 'Use Fallback Template', 1);
link('Use AI Message', 'Final SMS Ready');
link('Use Fallback Template', 'Final SMS Ready');
link('Final SMS Ready', 'Send SMS (QUO, mocked)');
link('Send SMS (QUO, mocked)', 'Build Log Record', 0);
link('Send SMS (QUO, mocked)', 'Prepare Alert and Release Claim', 1);
link('Build Log Record', 'Log to Airtable (mocked)');
link('Log to Airtable (mocked)', 'Prepare Alert and Release Claim', 1);
link('Prepare Alert and Release Claim', 'Alert Email (SendGrid, mocked)');
link('Alert Email (SendGrid, mocked)', 'Log Failure (Airtable, mocked)');

// ---------- sticky notes (drawn first so they sit behind) ----------
const stickies = [];
const sticky = (name, x, y, w, h, color, content) => stickies.push({ parameters: { content, height: h, width: w, color }, id: id(), name, type: 'n8n-nodes-base.stickyNote', typeVersion: 1, position: [x, y] });
sticky('Note: Overview', -60, -700, 2600, 300, 7,
`## Instant AI reply to every new lead (workflow 1 of 4)
**What it does:** when your CRM reports a new contact, this workflow looks up the full record, asks Claude to write a short personal text message, sends it by SMS and records everything. The goal is a reply within 60 seconds.

**Safe by design:** the same contact never receives two first messages. If the AI gives an unusable answer, it tries once more and then sends a safe template instead. If anything else fails, the owner is alerted by email so no lead is left waiting.

**Demo note:** the CRM, Claude (when no key is set), QUO, Airtable and SendGrid are all clearly labelled "mocked" and run on this computer. No real messages are sent. The README explains how to connect the real services, which means changing a URL and a header on each of those nodes.`);
sticky('Note: 1 Intake', -60, -380, 900, 620, 4,
`## 1. Intake and duplicate guard
The CRM calls this webhook when a new contact is created. The workflow answers straight away so the CRM is never kept waiting.

"Load Settings" holds the business name, phone number and addresses in one place. The guard then checks the contact id. If we have seen it before, the event is logged as skipped and the workflow stops, so nobody receives two first messages.`);
sticky('Note: 2 CRM', 880, -380, 480, 620, 5,
`## 2. CRM lookup
The webhook only carries an id, so we fetch the full record from the CRM. The next step keeps just the fields the AI needs: first name, service, source and notes. The phone number and internal CRM details stay out of the AI request.`);
sticky('Note: 3 AI', 1380, -380, 1750, 840, 6,
`## 3. AI personalisation with a safety net
Claude receives a fixed system prompt and the trimmed record, and must answer in JSON: the message, a lead quality of hot, warm or cold, and a suggested next step. Every field is checked.

If no ANTHROPIC_API_KEY is set, the demo uses the labelled AI Mock, which returns the same JSON shape. If the reply is not valid, the workflow retries once. If the second reply is also unusable, a polite template message is sent and the log records that a person should review the lead.`);
sticky('Note: 4 Delivery', 3140, -380, 1050, 620, 3,
`## 4. Delivery and logging
The message is sent through QUO (mocked here). Then one row is written to Airtable (mocked here) with the contact, the message, which AI path was used, the lead quality and the elapsed time. Workflow 2 can read this history when the lead replies.`);
sticky('Note: 5 Errors', 1900, 520, 1100, 380, 2,
`## 5. Error alert
A failure in the id check, the CRM lookup, the SMS send or the log lands here. The duplicate claim is released so a CRM retry can run again, an alert email is sent to the owner (SendGrid, mocked) and the failure is logged. In production you would also set this as the workflow's error workflow to catch unexpected crashes.`);

const wf = {
  name: 'Workflow 1 - Instant AI reply to new leads (demo)',
  nodes: [...stickies, ...nodes],
  connections: conns,
  settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all', saveDataErrorExecution: 'all', saveManualExecutions: true },
  pinData: {},
  meta: { templateCredsSetupCompleted: true },
};
fs.writeFileSync(process.argv[2] || 'workflow.json', JSON.stringify(wf, null, 2));
console.log('nodes:', nodes.length, 'stickies:', stickies.length);
