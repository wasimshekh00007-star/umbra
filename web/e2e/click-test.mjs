// Headless-Chrome click test of the Umbra UI against NEAR testnet (real transactions).
// Flow: burner account -> faucet -> deposit -> open long -> close (PQ) -> open 20x short -> price move -> keeper bot liquidates
//       -> withdraw (PQ) -> encrypted backup export + restore -> limit tab -> keeper page -> mobile layout. Fails on any console error.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { account, call } from '../../sdk/node-signer.js';
import { view } from '../../sdk/rpc.js';
import { referencePrice } from '../../sdk/prices.js';

const URL = process.env.URL || 'http://localhost:4173/';
const SHOTS = process.env.SHOTS || '/workspace/umbra-private/shots';
const DL = '/tmp/umbra-dl';
fs.mkdirSync(SHOTS, { recursive: true }); fs.rmSync(DL, { recursive: true, force: true }); fs.mkdirSync(DL, { recursive: true });
const results = [];
const errors = [];
const ok = (name, extra = '') => { results.push({ name, ok: true, extra }); console.log('✔', name, extra); };

const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'], protocolTimeout: 600000 });
const p = await b.newPage();
p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
const cdp = await p.createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
await p.setViewport({ width: 1440, height: 900 });
if (process.env.BURNER_FILE) {
  const burner = fs.readFileSync(process.env.BURNER_FILE, 'utf8');
  await p.evaluateOnNewDocument((j) => localStorage.setItem('umbra:burner', j), burner);
}
await p.goto(URL, { waitUntil: 'networkidle2' });
const $ = (id) => `[data-testid=${id}]`;
const click = async (id) => { await p.waitForSelector($(id), { visible: true, timeout: 60000 }); await p.click($(id)); };
const type = async (id, v) => { await p.waitForSelector($(id), { visible: true }); await p.click($(id), { clickCount: 3 }); await p.type($(id), v); };
const text = (id) => p.$eval($(id), (e) => e.textContent);
async function waitOp(label, timeout = 240000) {
  const t = Date.now();
  await p.waitForSelector(`${$('op-done')}, ${$('op-error')}`, { timeout });
  const err = await p.$($('op-error'));
  if (err) { const m = await text('op-error'); await p.screenshot({ path: `${SHOTS}/fail.png` }); throw new Error(`${label} failed in UI: ${m}`); }
  const msg = await text('op-done');
  await p.screenshot({ path: `${SHOTS}/${label.replace(/\W+/g, '_')}.png` });
  await click('op-close');
  ok(label, `${msg.trim()} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
}

// 1. connect burner
await click('connect-btn');
await click('connect-burner');
await p.waitForSelector(`${$('op-done')}, ${$('op-error')}, ${$('account-btn')}`, { timeout: 90000 });
if (await p.$($('op-error'))) throw new Error('burner: ' + (await text('op-error')));
if (await p.$($('op-close'))) await click('op-close');
await p.waitForSelector($('account-btn'), { timeout: 60000 });
const accountId = await p.evaluate(() => JSON.parse(localStorage.getItem('umbra:burner')).accountId);
ok('connect: one-click burner account', accountId);

// 2. faucet
await click('faucet-btn'); await waitOp('faucet');
await p.waitForFunction(() => document.querySelector('[data-testid=wallet-bal]').textContent.includes('1,000'), { timeout: 60000 });

// 3. deposit 200
await click('deposit-btn'); await type('amount-input', '200'); await click('amount-submit'); await waitOp('deposit 200 tUSDC');
await p.waitForFunction(() => document.querySelector('[data-testid=avail]').textContent.startsWith('200'), { timeout: 60000 });

// 4. open 10x long NEAR, 25 margin
await click('market-NEAR'); await click('side-long'); await type('margin-input', '25');
await p.$eval($('lev-slider'), (e) => { const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(e, '10'); e.dispatchEvent(new Event('input', { bubbles: true })); });
const liq = await text('q-liq');
await click('submit-order'); await waitOp('open 10x long NEAR-PERP');
await p.waitForSelector($('position-row'), { timeout: 60000 });
ok('positions tab shows decrypted private position', `liq est ${liq}`);

// 5. close (registers PQ key, SLH-DSA signs)
await click('close-btn'); await waitOp('close with PQ signature');
await p.waitForFunction(() => !document.querySelector('[data-testid=position-row]'), { timeout: 60000 });

// 6. open 20x short NEAR, 20 margin, then move price +3% so the keeper bot liquidates it
await click('side-short'); await type('margin-input', '20');
await p.$eval($('lev-slider'), (e) => { const s = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; s.call(e, '20'); e.dispatchEvent(new Event('input', { bubbles: true })); });
await click('submit-order'); await waitOp('open 20x short NEAR-PERP');
await p.waitForSelector($('position-row'), { timeout: 60000 });
const liqs0 = (await view('umbra-perps.testnet', 'get_stats')).liquidations;
execSync('pkill -f "[s]cripts/watchdog.sh"; pkill -f "[s]cripts/relayer.mjs"; true');
const owner = await account('umbra-perps.testnet');
const r = await view('umbra-perps.testnet', 'get_latest_round');
const push = await call(owner, 'umbra-perps.testnet', 'push_prices', { p_near: Math.round(Number(r.p_near) * 1.03), p_btc: Number(r.p_btc) }, { gas: 30_000_000_000_000n });
ok('owner moves NEAR +3% (relayer paused)', push.hash);
let liqs1 = liqs0;
for (let i = 0; i < 40 && liqs1 === liqs0; i++) { await new Promise((s) => setTimeout(s, 3000)); liqs1 = (await view('umbra-perps.testnet', 'get_stats')).liquidations; }
if (liqs1 === liqs0) throw new Error('keeper bot did not liquidate within 120s');
const keeperLog = execSync('tail -n 20 /workspace/umbra-private/keeper.log').toString().split('\n').filter((l) => l.includes('liquidated')).pop();
ok('keeper bot liquidated the 20x short automatically', keeperLog || '');
const [n2, b2] = await Promise.all([referencePrice('NEAR'), referencePrice('BTC')]);
await call(owner, 'umbra-perps.testnet', 'push_prices', { p_near: Math.round(n2.price * 1e6), p_btc: Math.round(b2.price * 1e6) }, { gas: 30_000_000_000_000n });
execSync('cd /workspace/umbra && (nohup scripts/watchdog.sh >/dev/null 2>&1 &)');
await click('tab-history');
await p.waitForFunction(() => document.querySelector('[data-testid=history-table]')?.textContent.includes('liquidated'), { timeout: 60000 });
await p.screenshot({ path: `${SHOTS}/history_liquidated.png` });
ok('trade history shows the liquidation');

// 7. withdraw 50 with PQ signature
const wb0 = await view('umbra-usdc.testnet', 'ft_balance_of', { account_id: accountId });
await click('withdraw-btn'); await type('amount-input', '50'); await click('amount-submit'); await waitOp('withdraw 50 with PQ signature');
const wb1 = await view('umbra-usdc.testnet', 'ft_balance_of', { account_id: accountId });
if (BigInt(wb1) - BigInt(wb0) !== 50_000_000n) throw new Error('withdraw amount mismatch');
ok('wallet received exactly 50 tUSDC');

// 8. encrypted backup + restore
await click('open-security');
await type('backup-pw', 'correct horse 42'); await type('backup-pw2', 'correct horse 42'); await click('backup-export');
let file; for (let i = 0; i < 20 && !file; i++) { await new Promise((s) => setTimeout(s, 500)); file = fs.readdirSync(DL).find((f) => f.endsWith('.json')); }
if (!file) throw new Error('backup not downloaded');
const backup = JSON.parse(fs.readFileSync(`${DL}/${file}`, 'utf8'));
if (!backup.ct || JSON.stringify(backup).includes('ownerSk')) throw new Error('backup is not encrypted');
ok('encrypted backup exported', file);
const pq = await text('pq-status');
ok('PQ key status visible', pq);
const shieldedBefore = await p.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('umbra:v1:')));
await p.evaluate((k) => localStorage.setItem(k, localStorage.getItem(k).replace(/"notes":\[[^\]]*\]/, '"notes":[]')), shieldedBefore);
const input = await p.$($('restore-file'));
await input.uploadFile(`${DL}/${file}`);
await type('restore-pw', 'correct horse 42'); await click('restore-btn');
await p.waitForFunction(() => !document.querySelector('[data-testid=security-modal]'), { timeout: 60000 });
await click('tab-balances');
await p.waitForFunction(() => parseFloat(document.querySelector('[data-testid=shielded-bal]').textContent.replace(/,/g, '')) > 100, { timeout: 60000 });
ok('restore from encrypted backup recovers shielded notes', `shielded ${await text('shielded-bal')}`);

// 9. limit tab honesty, keeper page
await click('tab-limit'); await p.waitForSelector($('limit-soon')); ok('Limit tab is labelled coming soon (no fake orders)');
await click('nav-keeper'); await p.waitForSelector($('keeper-page'));
await p.screenshot({ path: `${SHOTS}/keeper.png` });
ok('keeper page shows public stats only', `liquidations ${await text('stat-liqs')}`);

// 10. mobile layout
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await p.goto(URL, { waitUntil: 'networkidle2' });
await new Promise((s) => setTimeout(s, 4000));
await p.screenshot({ path: `${SHOTS}/mobile.png` });
ok('mobile layout renders');

await b.close();
const report = { url: URL, account: accountId, results, consoleErrors: errors };
fs.writeFileSync('/workspace/umbra-private/click-test.json', JSON.stringify(report, null, 1));
console.log(errors.length ? `CONSOLE ERRORS (${errors.length}):\n` + errors.join('\n') : 'ZERO console errors');
process.exit(errors.length ? 1 : 0);
