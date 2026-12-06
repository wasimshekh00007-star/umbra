// End-to-end test on NEAR testnet with REAL transactions:
// faucet -> deposit -> open long -> price move -> close (PQ-signed) -> open 20x short -> price move ->
// keeper decrypts hint & liquidates -> PQ-signed withdraw -> PQ key rotation -> replay attacks rejected.
// Price moves are pushed by the contract owner (exempt from the relayer's 15% guard); stop the relayer first.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { account, call } from '../sdk/node-signer.js';
import { nodeProver, fileStore } from '../sdk/node-prover.js';
import { UmbraClient } from '../sdk/umbra-client.js';
import { referencePrice } from '../sdk/prices.js';
import { view } from '../sdk/rpc.js';
import { CONTRACT_ID, TOKEN_ID, EXPLORER_TX } from '../sdk/config.js';

const OUT = process.env.E2E_OUT || '/workspace/umbra-private/e2e-results.json';
const STATE = process.env.E2E_STATE || '/workspace/umbra-private/e2e-wallets.json';
const keeperSk = BigInt(JSON.parse(fs.readFileSync('/workspace/umbra-private/keeper.json')).keeperSk);
const results = { startedAt: new Date().toISOString(), steps: [] };
const step = (name, r, extra = {}) => {
  const s = { name, tx: r?.hash, explorer: r?.hash && EXPLORER_TX(r.hash), gasTgas: r?.gasBurnt && +(r.gasBurnt / 1e12).toFixed(2), ...extra };
  results.steps.push(s);
  console.log('✔', name, s.tx ? `${s.tx} (${s.gasTgas} Tgas)` : '', Object.keys(extra).length ? JSON.stringify(extra, (k, v) => (typeof v === 'bigint' ? v.toString() : v)) : '');
};
const mkSigner = async (id) => {
  const acct = await account(id);
  return { accountId: id, call: (receiver, method, args, o) => call(acct, receiver, method, args, o) };
};
const owner = await account('umbra-perps.testnet');
const push = async (pNear, pBtc) => {
  const r = await call(owner, CONTRACT_ID, 'push_prices', { p_near: Number(pNear), p_btc: Number(pBtc) }, { gas: 30_000_000_000_000n });
  if (r.failure) throw new Error(JSON.stringify(r.failure));
  return r;
};

const alice = new UmbraClient({ signer: await mkSigner('umbra-alice.testnet'), prover: nodeProver, store: fileStore(STATE) });
const keeper = new UmbraClient({ signer: await mkSigner('umbra-keeper.testnet'), prover: nodeProver, store: fileStore(STATE) });

// 0. fresh real price
const [n, b] = await Promise.all([referencePrice('NEAR'), referencePrice('BTC')]);
const P0 = { near: BigInt(Math.round(n.price * 1e6)), btc: BigInt(Math.round(b.price * 1e6)) };
step('owner pushes reference price', await push(P0.near, P0.btc), { near: n.price, btc: b.price });

// 1. faucet
const avail = await view(TOKEN_ID, 'faucet_available_at', { account_id: 'umbra-alice.testnet' });
if (Date.now() >= avail) step('faucet 1000 tUSDC', await alice.faucet());
await alice.sync();
console.log('alice existing shielded', Number(alice.shieldedBalance()) / 1e6);
let tok0 = await alice.tokenBalance();
console.log('alice tUSDC', Number(tok0) / 1e6);

// 2. deposit
step('deposit 300 tUSDC (shielded)', await alice.deposit(300_000_000n));
assert.ok(alice.shieldedBalance() >= 300_000_000n);

// 3. open 10x long NEAR, 50 margin
const t3 = Date.now();
const o1 = await alice.open({ market: 0, side: 0, leverage: 10, marginMicro: 50_000_000n });
step('open 10x LONG NEAR-PERP, 50 tUSDC margin', o1, { proveAndSendMs: Date.now() - t3 });
assert.equal(alice.state.positions.find((p) => p.commitment === o1.position.commitment).status, 'open');

// 4. price +3%
const up = (P0.near * 103n) / 100n;
step('owner moves NEAR +3%', await push(up, P0.btc));

// 5. close (registers the PQ key on first use, then PQ-signed close)
const c1 = await alice.close(alice.state.positions.find((p) => p.commitment === o1.position.commitment));
const pos1 = alice.state.positions.find((p) => p.commitment === o1.position.commitment);
step('close LONG with SLH-DSA authorisation', c1, { payout: Number(c1.payout) / 1e6, pnl: Number(c1.payout - 50_000_000n) / 1e6, status: pos1.status });
assert.ok(c1.payout > 50_000_000n, 'profitable close');
assert.equal(pos1.status, 'closed');

// 6. open 20x short BTC, 40 margin
const o2 = await alice.open({ market: 1, side: 1, leverage: 20, marginMicro: 40_000_000n });
step('open 20x SHORT BTC-PERP, 40 tUSDC margin', o2);

// 7. BTC +3%  => short under maintenance
step('owner moves BTC +3%', await push(up, (P0.btc * 103n) / 100n));

// 8. keeper scans encrypted hints and liquidates
const round = await keeper.round();
const scan = await keeper.scanHints(keeperSk, round);
const target = scan.find((s) => s.liquidatable && s.hint.commitment === o2.position.commitment.toString());
assert.ok(target, 'keeper finds the underwater position');
const kb0 = await view(TOKEN_ID, 'ft_balance_of', { account_id: 'umbra-keeper.testnet' }).catch(() => '0');
const lq = await keeper.liquidate(target.position);
const kb1 = await view(TOKEN_ID, 'ft_balance_of', { account_id: 'umbra-keeper.testnet' });
step('keeper liquidates SHORT (proof w/o owner key)', lq, { keeperFee: (Number(kb1) - Number(kb0)) / 1e6, positionsVisibleToKeeper: scan.length });
assert.equal(BigInt(kb1) - BigInt(kb0), 500_000n);
await alice.sync();
assert.equal(alice.state.positions.find((p) => p.commitment === o2.position.commitment).status, 'liquidated');

// 9. PQ-signed withdraw of 100 tUSDC
tok0 = await alice.tokenBalance();
const w = await alice.withdraw(100_000_000n);
const tok1 = await alice.tokenBalance();
step('withdraw 100 tUSDC with SLH-DSA authorisation', w, { received: Number(tok1 - tok0) / 1e6 });
assert.equal(tok1 - tok0, 100_000_000n);

// 10. PQ key rotation (gas ~= one SLH-DSA verification)
step('rotate SLH-DSA key (signed by old key)', await alice.rotatePq());

// 11. replay attacks must fail on-chain
const lastW = JSON.parse(JSON.stringify(results));
const spentNote = alice.state.notes.find((x) => x.status === 'spent');
const replay = await alice.signer.call(CONTRACT_ID, 'merge_notes', { args: { proof: { a: ['1', '2'], b: [['1', '2'], ['1', '2']], c: ['1', '2'] }, root: (await view(CONTRACT_ID, 'get_root')), nullifier1: spentNote.nullifier.toString(), nullifier2: '1', out_commitment: '1' } }, { gas: 300_000_000_000_000n });
assert.ok(replay.failure && JSON.stringify(replay.failure).includes('note already spent'));
step('replay of a spent note rejected on-chain', replay, { error: 'note already spent' });

// 12. restore the real price
const [n2, b2] = await Promise.all([referencePrice('NEAR'), referencePrice('BTC')]);
step('owner restores reference price', await push(BigInt(Math.round(n2.price * 1e6)), BigInt(Math.round(b2.price * 1e6))));

results.finishedAt = new Date().toISOString();
results.aliceShielded = Number(alice.shieldedBalance()) / 1e6;
results.stats = await view(CONTRACT_ID, 'get_stats');
fs.writeFileSync(OUT, JSON.stringify(results, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 1));
console.log('ALL E2E STEPS PASSED; results ->', OUT);
process.exit(0);
