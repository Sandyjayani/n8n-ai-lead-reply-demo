// Mock services for the n8n demo workflow. No dependencies, no network access, no real messages.
// Stands in for: CRM, Claude (Anthropic Messages API), QUO (OpenPhone) SMS, Airtable, SendGrid.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.MOCK_PORT || 4010);
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });
const F = {
  sms: path.join(DATA, 'sms-outbox.jsonl'),
  log: path.join(DATA, 'airtable-messages.jsonl'),
  csv: path.join(DATA, 'airtable-messages.csv'),
  alerts: path.join(DATA, 'alert-emails.jsonl'),
  ai: path.join(DATA, 'ai-calls.jsonl'),
};

// Fake CRM records. All names, numbers and addresses are invented. 555 numbers are reserved for fiction.
const CONTACTS = {
  'C-1001': { id: 'C-1001', first_name: 'Maria', last_name: 'Alvarez', phone: '+15555550101', email: 'maria@example.com', service_interest: 'Teeth whitening', source: 'Website contact form', notes: 'Prefers weekday mornings. Asked about pricing.', internal_crm_id: 'crm-88213', owner: 'front-desk' },
  'C-1002': { id: 'C-1002', first_name: 'James', last_name: 'Okafor', phone: '+15555550102', email: 'james@example.com', service_interest: 'Initial consultation', source: 'Facebook lead ad', notes: 'Wants to start within two weeks.', internal_crm_id: 'crm-88214', owner: 'front-desk' },
  'C-1003': { id: 'C-1003', first_name: 'Priya', last_name: 'Nair', phone: '+15555550103', email: 'priya@example.com', service_interest: 'Family check-up', source: 'Referral', notes: 'Booking for two adults and one child.', internal_crm_id: 'crm-88215', owner: 'front-desk' },
  'C-1005': { id: 'C-1005', first_name: 'Tom', last_name: 'Becker', phone: '+15555550105', email: 'tom@example.com', service_interest: 'Emergency appointment', source: 'Website contact form', notes: 'Mentioned a cracked tooth. Wants to be seen today.', internal_crm_id: 'crm-88217', owner: 'front-desk' },
};
// Demo behaviour of the mock AI, keyed by Anthropic metadata.user_id (the contact id).
const AI_BEHAVIOUR = {
  'C-1002': 'always_malformed', // forces the fallback template
  'C-1003': 'malformed_once',   // first attempt is bad, retry succeeds
};
const aiCalls = {};

const append = (file, obj) => fs.appendFileSync(file, JSON.stringify(obj) + '\n');
const now = () => new Date().toISOString();
const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch { res({ _raw: b }); } }); });
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

function composeMockClaude(userText) {
  // Deterministic reply built from the contact fields in the user message.
  let c = {};
  try { c = JSON.parse(userText); } catch { /* ignore */ }
  const first = c.first_name || 'there';
  const service = (c.service_interest || 'your enquiry').toLowerCase();
  const urgent = /emergency|today|cracked/i.test(`${c.service_interest} ${c.notes}`);
  const soon = /two weeks|asap|soon/i.test(c.notes || '');
  const quality = urgent ? 'hot' : soon ? 'hot' : /pricing|referral/i.test(`${c.notes} ${c.source}`) ? 'warm' : 'warm';
  const sms = urgent
    ? `Hi ${first}, thank you for contacting Bright Smile Dental. We are sorry to hear about the pain. We can see you today. Reply with a good time this afternoon and we will hold it for you.`
    : `Hi ${first}, thank you for your interest in ${service} at Bright Smile Dental. We would be glad to help. Would a morning or an afternoon suit you better this week? Reply here and we will book it in.`;
  return { sms_text: sms, lead_quality: quality, next_step: urgent ? 'Call within 10 minutes and offer a same-day slot' : 'Offer two appointment times by text and book on reply' };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/health') return send(res, 200, { ok: true });

    // ---- CRM ----
    let m = p.match(/^\/crm\/contacts\/([^/]+)$/);
    if (req.method === 'GET' && m) {
      const c = CONTACTS[m[1]];
      return c ? send(res, 200, c) : send(res, 404, { error: 'contact_not_found', id: m[1] });
    }

    // ---- Claude (Anthropic Messages API shape) ----
    if (req.method === 'POST' && p === '/mock/anthropic/v1/messages') {
      const body = await readBody(req);
      const uid = body.metadata?.user_id || 'unknown';
      aiCalls[uid] = (aiCalls[uid] || 0) + 1;
      const behaviour = AI_BEHAVIOUR[uid];
      const userText = body.messages?.[0]?.content || '{}';
      let text;
      if (behaviour === 'always_malformed' || (behaviour === 'malformed_once' && aiCalls[uid] === 1)) {
        text = 'Sure! Here is a friendly message for the lead: "Hi, thanks for getting in touch..." (this reply is deliberately not valid JSON)';
      } else {
        text = JSON.stringify(composeMockClaude(userText));
      }
      append(F.ai, { at: now(), contact_id: uid, call_number: aiCalls[uid], behaviour: behaviour || 'normal', returned_valid_json: text.startsWith('{'), x_api_key_header_present: Boolean(req.headers['x-api-key']) });
      return send(res, 200, {
        id: 'msg_mock_' + Date.now(), type: 'message', role: 'assistant', model: 'mock-claude (deterministic, no API key set)',
        content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 0, output_tokens: 0 },
      });
    }

    // ---- QUO / OpenPhone send message ----
    if (req.method === 'POST' && p === '/mock/quo/v1/messages') {
      const body = await readBody(req);
      if (!body.content || !body.to) return send(res, 400, { error: 'content and to are required' });
      const rec = { at: now(), id: 'AC_mock_' + Date.now(), from: body.from, to: body.to, content: body.content, note: 'MOCK: no real SMS was sent' };
      append(F.sms, rec);
      return send(res, 202, { data: { id: rec.id, status: 'queued', to: body.to, from: body.from, createdAt: rec.at } });
    }

    // ---- Airtable create record ----
    if (req.method === 'POST' && p === '/mock/airtable/v0/appDEMO/Messages') {
      const body = await readBody(req);
      const f = body.fields || {};
      const rec = { id: 'rec' + Date.now(), createdTime: now(), fields: f };
      append(F.log, rec);
      const cols = ['logged_at', 'contact_id', 'name', 'phone', 'status', 'ai_source', 'ai_attempts', 'lead_quality', 'next_step', 'sms_text', 'elapsed_ms', 'detail'];
      if (!fs.existsSync(F.csv)) fs.writeFileSync(F.csv, cols.join(',') + '\n');
      fs.appendFileSync(F.csv, cols.map((k) => '"' + String(f[k] ?? '').replace(/"/g, '""') + '"').join(',') + '\n');
      return send(res, 200, rec);
    }

    // ---- SendGrid send ----
    if (req.method === 'POST' && p === '/mock/sendgrid/v3/mail/send') {
      const body = await readBody(req);
      append(F.alerts, { at: now(), ...body, note: 'MOCK: no real email was sent' });
      return send(res, 202, {});
    }

    // ---- admin ----
    if (req.method === 'POST' && p === '/admin/reset') {
      Object.values(F).forEach((f) => fs.existsSync(f) && fs.unlinkSync(f));
      Object.keys(aiCalls).forEach((k) => delete aiCalls[k]);
      return send(res, 200, { reset: true });
    }
    if (req.method === 'GET' && p === '/admin/state') {
      const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
      return send(res, 200, { sms: rd(F.sms), log: rd(F.log), alerts: rd(F.alerts), ai: rd(F.ai) });
    }
    send(res, 404, { error: 'not_found', path: p });
  } catch (e) {
    send(res, 500, { error: String(e) });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Mock services listening on http://127.0.0.1:${PORT}`));
