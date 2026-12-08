# Instant AI reply to new leads: an n8n workflow

A working n8n workflow that answers every new lead with a short, personal text message within seconds. Sandy, a freelance AI automation builder, uses this as the first workflow in an AI lead-handling and booking system. This repository is that workflow, and it runs on its own.

**The flow:** a CRM sends a "new contact" event, the workflow fetches the full contact record, asks Claude to write a personal text message as structured JSON, sends the SMS, and logs everything. If anything goes wrong, the owner gets an alert email so no lead is left waiting.

![Workflow canvas](screenshots/01-canvas-overview.png)

## What it does

1. **Intake and duplicate guard.** A webhook receives the new-contact event and replies straight away so the CRM is not kept waiting. A guard step checks the contact id. If that contact has been seen before, the event is logged as skipped and no second message is sent.
2. **CRM lookup.** The webhook only carries an id, so the workflow fetches the full record. Only the fields the AI needs (first name, service, source, notes) are passed on. The phone number and CRM internals stay out of the AI request.
3. **AI personalisation with a safety net.** Claude receives a fixed system prompt and must answer in JSON: `sms_text`, `lead_quality` (hot, warm or cold) and `next_step`. Every field is validated. If the reply is not usable, the workflow retries once. If the second reply is also unusable, a polite template message is sent instead and the log records that a person should review the lead.
4. **Delivery and logging.** The SMS goes out through QUO. One row is written to Airtable with the contact, the message, the AI path used, the lead quality and the elapsed time in milliseconds.
5. **Error alert.** A failure in the id check, the CRM lookup, the SMS send or the log step sends an alert email and logs the failure. The duplicate claim is released so a CRM retry can run again.

Close-ups of each part:

![Intake and CRM lookup](screenshots/01b-canvas-closeup-intake-and-crm.png)
![AI step, retry and fallback](screenshots/01c-canvas-closeup-ai-and-fallback.png)
![Delivery, logging and error alert](screenshots/01d-canvas-closeup-delivery-and-errors.png)

## What is mocked in this demo

Nothing in this demo contacts a real service, sends a real message or needs an account. Every external service is replaced by a small local server (`mock-server/server.js`). Each mocked step is labelled in the node name (`mocked` or `AI Mock`). The real Claude node is separate, and the demo only uses it when an API key is present.

| Real service | Node in this demo | Mock stand-in |
|---|---|---|
| CRM | Fetch Contact from CRM (mocked) | `GET /crm/contacts/:id` on the local server |
| Claude, no API key | AI Mock (no API key set, same JSON shape) | `POST /mock/anthropic/v1/messages` |
| Claude, API key set | Claude API (Anthropic Messages) | Not mocked. Calls `https://api.anthropic.com/v1/messages` |
| QUO (OpenPhone) | Send SMS (QUO, mocked) | `POST /mock/quo/v1/messages` |
| Airtable | Log to Airtable (mocked), Log Duplicate Skipped (Airtable, mocked), Log Failure (Airtable, mocked) | `POST /mock/airtable/v0/appDEMO/Messages` |
| SendGrid | Alert Email (SendGrid, mocked) | `POST /mock/sendgrid/v3/mail/send` |

The mock AI returns the same JSON shape as Claude. For two demo contacts it misbehaves on purpose: contact C-1002 always returns text that is not JSON (to show the fallback), and C-1003 fails on the first call only (to show the retry).

All of the business-specific values (business name, sender number, alert email, mock base URL, Claude model name) live in one place, the **Load Settings** node.

## Swap in the real services

`workflow.json` contains no credentials. Keys stay in environment variables or in n8n credentials, never in this repository.

### Claude

With no key set, **Claude API Key Set?** routes to **AI Mock (no API key set, same JSON shape)**. To use real Claude:

1. Export `ANTHROPIC_API_KEY` before `./start.sh`, or append it to `.local/secrets.env`. That file is created on first start, holds local n8n secrets, and is gitignored.
2. **Prepare AI Request** sets `use_real_claude` from `$env.ANTHROPIC_API_KEY`. The IF node then routes to **Claude API (Anthropic Messages)**.
3. That node POSTs to `https://api.anthropic.com/v1/messages` with headers `x-api-key: {{ $env.ANTHROPIC_API_KEY }}` and `anthropic-version: 2023-06-01`.
4. Check `claude_model` in **Load Settings** against Anthropic's current model list before going live. The demo value is `claude-sonnet-4-5`.

On n8n Cloud, environment variables are not available inside nodes. There, replace the `x-api-key` header value with an n8n Header Auth credential and replace the "Claude API Key Set?" condition with a fixed true.

### QUO (OpenPhone)

On **Send SMS (QUO, mocked)**:

1. Change the URL from the mock base to `https://api.openphone.com/v1/messages`.
2. Add an `Authorization` header with your QUO API key, stored as an n8n credential.
3. Set `sms_from_number` in **Load Settings** to your QUO number.

The JSON body is already `{ from, to, content }`, with `to` as an array of one phone number.

### Airtable

Three nodes write to the mock base. Update each URL from `{mock_base_url}/mock/airtable/v0/appDEMO/Messages` to `https://api.airtable.com/v0/<baseId>/<table>`, and attach an Airtable credential:

- **Log to Airtable (mocked)** after a successful send
- **Log Duplicate Skipped (Airtable, mocked)** when that contact was already handled
- **Log Failure (Airtable, mocked)** on the error path

The `fields` body already matches Airtable's create-record format. Create these columns: `logged_at`, `contact_id`, `name`, `phone`, `status`, `ai_source`, `ai_attempts`, `lead_quality`, `next_step`, `sms_text`, `elapsed_ms`, `detail`. The duplicate and failure rows only fill `logged_at`, `contact_id`, `status` and `detail`.

### SendGrid

On **Alert Email (SendGrid, mocked)**:

1. Change the URL to `https://api.sendgrid.com/v3/mail/send`.
2. Add a Bearer credential with your SendGrid API key.
3. Set `alert_to_email` and `alert_from_email` in **Load Settings**. The from address must be a verified sender.

The body already matches SendGrid's mail send format (`personalizations`, `from`, `subject`, `content`).

### CRM

On **Fetch Contact from CRM (mocked)**:

1. Change the URL to your CRM's contact endpoint. The demo calls `GET {mock_base_url}/crm/contacts/{contact_id}`.
2. Add that system's auth as an n8n credential.
3. If the field names differ, adjust **Trim Record for AI**. Only `first_name`, `service_interest`, `source` and `notes` are sent to the model. The phone number is kept for the SMS step and is not included in the AI request.

## Run it yourself

You need Node.js 24 or newer. n8n 2.50.8, which `package.json` pins, does not run on older Node. Docker is not required.

From a clean clone:

```bash
npm install
./run-demo.sh
```

`npm install` puts n8n into `node_modules/` (gitignored). n8n's database and config go in `runtime/n8n-data` (also gitignored). A local owner password is written to `.local/owner.json` (gitignored). Do not commit those directories.

`run-demo.sh` starts the mock services and n8n, creates the local owner account on first run, imports `workflow.json` fresh, activates it and sends six sample leads. Importing fresh also clears the duplicate guard, so you can repeat the demo as often as you like.

- n8n editor: http://127.0.0.1:5678 (sign in with the account in `.local/owner.json`)
- Webhook: `POST http://127.0.0.1:5678/webhook/new-contact` with `{"contact_id": "C-1001"}`
- Stop everything: `./stop.sh`
- Retake the screenshots (optional): `npm install --save-dev playwright`, then `npx playwright install chromium`, then `node screenshots.js`

To import the workflow into your own n8n instead, use Workflows, Import from file, and choose `workflow.json`. Run `node mock-server/server.js` if you still want the labelled mocks on port 4010, or follow the swap steps above.

## Sample run

Six leads were sent through the production webhook. Times are from a run on a small cloud machine with everything on localhost. The same figures are in `results/run-results.md`.

| Lead | Contact | Outcome | AI calls | Webhook to SMS (ms) | n8n execution (ms) |
|---|---|---|---|---|---|
| Normal lead | C-1001 | sent | 1 | 57 | 45 |
| Same contact again (duplicate) | C-1001 | duplicate_skipped | 0 | n/a | 25 |
| Forced AI failure (bad JSON twice) | C-1002 | sent (fallback template) | 2 | 64 | 56 |
| AI fails once, retry works | C-1003 | sent | 2 | 59 | 51 |
| Urgent lead | C-1005 | sent, lead quality hot | 1 | 48 | 43 |
| Unknown contact (CRM returns 404) | C-9999 | alert email, no SMS | 0 | n/a | 32 |

"Webhook to SMS" is measured from the moment the lead is posted to the moment the mock SMS server receives the message. Across three repeated runs it stayed between 48 and 74 ms for every lead (one 163 ms cold-start outlier on the very first request after a restart).

These numbers cover only the plumbing, because the AI, CRM and SMS services are local mocks. With the real services, expect the Claude call to dominate, typically a few seconds, plus the CRM and QUO round trips. That leaves a wide margin under the 60 second target.

A successful run, the fallback run and the error run:

![Successful execution](screenshots/02-execution-success-closeup.png)
![Fallback after two bad AI replies](screenshots/03-execution-ai-fallback-closeup.png)
![Retry that succeeds](screenshots/04-execution-ai-retry-closeup.png)
![Duplicate skipped](screenshots/05-execution-duplicate-skipped.png)
![Error alert path](screenshots/06-execution-error-alert-closeup.png)

The data passing through the AI check, and the message handed to the SMS step:

![AI JSON output](screenshots/02b-execution-success-ai-json-output.png)
![SMS node](screenshots/02c-execution-success-sms-node.png)

Full-canvas execution shots are also in `screenshots/` (`02-execution-success.png`, `03-execution-ai-fallback.png`, `04-execution-ai-retry.png`, `06-execution-error-alert.png`).

The raw results are in `results/run-results.json`. While the demo is running, the mock services write what they receive to `mock-server/data/` (the SMS outbox, the Airtable log as JSON lines and CSV, the alert emails and the AI calls). That directory is gitignored.

## Files

- `workflow.json`: the n8n workflow, ready to import. No credentials.
- `build-workflow.js`: generates `workflow.json` (edit the nodes here, then run `node build-workflow.js`, if you prefer code to clicking)
- `package.json`: pins n8n 2.50.8 so a clean clone can install and run the demo
- `mock-server/server.js`: local stand-ins for the CRM, Claude, QUO, Airtable and SendGrid. Every route is a mock.
- `start.sh`, `stop.sh`, `setup.js`, `run-demo.js`, `run-demo.sh`: run scripts
- `screenshots.js`: retakes the screenshots with headless Chromium
- `screenshots/`, `results/`: the evidence from the sample run

## Notes and limits

- The duplicate guard uses n8n workflow static data, which is kept between production executions and restarts. In a busy production setup, a lookup against Airtable or a database is the sturdier choice.
- The real Claude call has been checked only for routing and headers against the mock, because no API key was available. Nothing in this repository has been run against real Claude, QUO, Airtable, SendGrid or a real CRM.
- All names, phone numbers (the reserved 555 range) and email addresses in the demo are invented.
- Built with n8n 2.50.8.
