// Takes screenshots of the local n8n UI with headless Chromium.
// Needs setup.js and run-demo.js to have run first.
// Install once with: npm install --save-dev playwright && npx playwright install chromium
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm install --save-dev playwright && npx playwright install chromium');
  process.exit(1);
}
const fs = require('fs');
const BASE = process.env.N8N_URL || 'http://127.0.0.1:5678';
(async () => {
  const { email, password } = JSON.parse(fs.readFileSync('.local/owner.json', 'utf8'));
  const wid = fs.readFileSync('.local/wfid', 'utf8').trim();
  const results = JSON.parse(fs.readFileSync('results/run-results.json', 'utf8'));
  const exec = (cid, nth = 0) => results.filter((r) => r.contact_id === cid)[nth].n8n_execution_id;
  fs.mkdirSync('screenshots', { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(BASE + '/signin');
  await page.fill('input[type="email"], input[name="emailOrLdapLoginId"]', email);
  await page.fill('input[type="password"]', password);
  await page.keyboard.press('Enter');
  await page.waitForURL((u) => !u.pathname.includes('signin'), { timeout: 30000 });
  const dismiss = async () => {
    for (const sel of ['button:has-text("Get started")', 'button:has-text("Skip")', 'button:has-text("Got it")', '[data-test-id="close-button"]', 'button[aria-label="Close"]']) {
      const el = page.locator(sel).first();
      if (await el.isVisible().catch(() => false)) await el.click().catch(() => {});
    }
  };
  async function open(url) {
    await page.goto(BASE + url);
    await page.waitForSelector('.vue-flow__node', { timeout: 30000 });
    await page.waitForTimeout(2500);
    await dismiss();
    await page.locator('[data-test-id="zoom-to-fit"]').click().catch(() => {});
    await page.waitForTimeout(1000);
  }
  async function zoom(x, y, steps) {
    await page.mouse.move(x, y);
    await page.keyboard.down('Control');
    for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(80); }
    await page.keyboard.up('Control');
    await page.waitForTimeout(800);
  }
  const save = async (file) => { await page.screenshot({ path: 'screenshots/' + file }); console.log('saved', file); };

  await page.setViewportSize({ width: 2400, height: 1100 });
  await open(`/workflow/${wid}`);
  await save('01-canvas-overview.png');
  await page.setViewportSize({ width: 1800, height: 900 });
  await open(`/workflow/${wid}`);
  await zoom(200, 400, 8);
  await save('01b-canvas-closeup-intake-and-crm.png');
  await open(`/workflow/${wid}`);
  await zoom(900, 350, 7);
  await save('01c-canvas-closeup-ai-and-fallback.png');
  await open(`/workflow/${wid}`);
  await zoom(1650, 380, 8);
  await save('01d-canvas-closeup-delivery-and-errors.png');

  const execShots = [['C-1001', 0, '02-execution-success'], ['C-1002', 0, '03-execution-ai-fallback'], ['C-1003', 0, '04-execution-ai-retry'], ['C-1001', 1, '05-execution-duplicate-skipped'], ['C-9999', 0, '06-execution-error-alert']];
  for (const [cid, nth, name] of execShots) {
    await page.setViewportSize({ width: 2400, height: 1100 });
    await open(`/workflow/${wid}/executions/${exec(cid, nth)}`);
    await save(name + '.png');
    if (cid === 'C-1001' && nth === 1) continue;
    await page.setViewportSize({ width: 1800, height: 900 });
    await open(`/workflow/${wid}/executions/${exec(cid, nth)}`);
    await zoom(...(cid === 'C-9999' ? [1000, 640, 6] : [1250, 400, 6]));
    await save(name + '-closeup.png');
  }
  await page.setViewportSize({ width: 1800, height: 1000 });
  await open(`/workflow/${wid}/executions/${exec('C-1001', 0)}`);
  await page.locator('.vue-flow__node:has-text("Parse and Validate AI JSON")').first().dblclick();
  await page.waitForTimeout(2000);
  await page.locator('[data-test-id="ndv-output-panel"] >> text=JSON').first().click().catch(async () => { await page.locator('text=JSON').last().click().catch(() => {}); });
  await page.waitForTimeout(1500);
  await save('02b-execution-success-ai-json-output.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.locator('.vue-flow__node:has-text("Send SMS")').first().dblclick();
  await page.waitForTimeout(2000);
  await save('02c-execution-success-sms-node.png');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
