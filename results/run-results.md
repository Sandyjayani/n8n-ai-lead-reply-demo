| Lead | Contact | Outcome | AI calls | Webhook to SMS (ms) | n8n execution (ms) |
|---|---|---|---|---|---|
| Normal lead | C-1001 | sent | 1 | 57 | 45 |
| Same contact again (duplicate) | C-1001 | duplicate_skipped | 0 | n/a | 25 |
| Forced AI failure (bad JSON twice) | C-1002 | sent | 2 | 64 | 56 |
| AI fails once, retry works | C-1003 | sent | 2 | 59 | 51 |
| Urgent lead | C-1005 | sent | 1 | 48 | 43 |
| Unknown contact (CRM returns 404) | C-9999 | alert_sent | 0 | n/a | 32 |
