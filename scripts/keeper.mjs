// Umbra keeper bot: decrypts position hints with the PRIVATE keeper key, liquidates positions below maintenance.
// The key is read from KEEPER_KEY_FILE (default /workspace/umbra-private/keeper.json) and never leaves the box.
import fs from 'node:fs';
import { account, call } from '../sdk/node-signer.js';
import { nodeProver, fileStore } from '../sdk/node-prover.js';
import { UmbraClient } from '../sdk/umbra-client.js';

const KEEPER = process.env.KEEPER || 'umbra-keeper.testnet';
const KEY_FILE = process.env.KEEPER_KEY_FILE || '/workspace/umbra-private/keeper.json';
const STATE = process.env.KEEPER_STATE || '/workspace/umbra-private/keeper-wallet.json';
const INTERVAL = Number(process.env.INTERVAL || 30);
const keeperSk = BigInt(JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')).keeperSk);
const acct = await account(KEEPER);
const client = new UmbraClient({ signer: { accountId: KEEPER, call: (r, m, a, o) => call(acct, r, m, a, o) }, prover: nodeProver, store: fileStore(STATE) });
const log = (...a) => console.log(new Date().toISOString(), ...a);

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const round = await client.round();
    const scan = await client.scanHints(keeperSk, round);
    const open = scan.filter((s) => !s.settled);
    const targets = open.filter((s) => s.liquidatable);
    log(`round ${round.id}: ${open.length} open position(s), ${targets.length} liquidatable`);
    for (const t of targets) {
      try {
        const r = await client.liquidate(t.position);
        log('liquidated hint', t.hint.index, 'tx', r.hash, 'gas', (r.gasBurnt / 1e12).toFixed(1) + 'T');
      } catch (e) { log('liquidation failed', t.hint.index, e.message); }
    }
  } catch (e) { log('error', e.message); }
  busy = false;
}
await tick();
if (!process.argv.includes('--once')) setInterval(tick, INTERVAL * 1000);
