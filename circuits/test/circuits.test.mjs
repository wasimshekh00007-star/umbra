// Circuit unit tests: real Groth16 proofs for every circuit + negative cases that must fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as snarkjs from 'snarkjs';
import fs from 'node:fs';
import path from 'node:path';
import * as U from '../../sdk/umbra-core.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const art = (c) => ({ wasm: `${ROOT}/../web/public/zk/${c}.wasm`, zkey: `${ROOT}/../web/public/zk/${c}.zkey`, vk: JSON.parse(fs.readFileSync(`${ROOT}/keys/${c}_vk.json`)) });

async function prove(c, input) {
  const a = art(c);
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, a.wasm, a.zkey);
  const ok = await snarkjs.groth16.verify(a.vk, publicSignals, proof);
  return { proof, publicSignals, ok };
}
async function mustFail(c, input) {
  await assert.rejects(() => prove(c, input), /Assert Failed|Error/);
}

const ownerSk = U.randField();
const ownerPub = U.ownerPubOf(ownerSk);
const keeperSk = U.randScalar();
const keeperPub = U.keeperPubOf(keeperSk);
const round = { p_near: 2_500_000n, p_btc: 90_000_000_000n, f_near: 1_000_000_000_000_000n, f_btc: 1_000_000_000_000_000n };

const note = { amount: 100_000_000n, blinding: U.randField() };
const tree = new U.MerkleTree();
tree.insert(U.randField()); // unrelated leaf
tree.insert(U.noteCommitment(ownerPub, note.amount, note.blinding));

test('deposit proves exact amount', async () => {
  const { input } = U.buildDepositInput({ ownerPub, amount: note.amount, blinding: note.blinding });
  const r = await prove('deposit', input);
  assert.ok(r.ok);
  assert.equal(r.publicSignals[0], U.S(U.noteCommitment(ownerPub, note.amount, note.blinding)));
  assert.equal(r.publicSignals[1], U.S(note.amount));
  await mustFail('deposit', { ...input, amount: '100000001' });
});

let position, posTree;
test('open: 10x long NEAR, public signal layout, hint decrypts', async () => {
  const margin = 20_000_000n;
  const size = U.sizeFor(margin, 10, round.p_near);
  const fee = U.openFeeFor(size, round.p_near);
  const o = U.buildOpenInput({ ownerSk, note, tree, round, market: 0, side: 0, size, margin, fee, keeperPub });
  const r = await prove('open', o.input);
  assert.ok(r.ok);
  const expected = [o.input.root, o.input.balNullifier, o.input.posCommitment, o.input.changeCommitment, o.input.pNear, o.input.pBtc, o.input.fNear, o.input.fBtc, ...o.input.keeperPub, ...o.input.ephPub, ...o.input.ct];
  assert.deepEqual(r.publicSignals, expected);
  const dec = U.decryptHint(o.input.ephPub, o.input.ct, keeperSk);
  assert.equal(U.positionCommitment(dec), U.positionCommitment(o.position));
  position = o.position;
  posTree = new U.MerkleTree(tree.layers[0]);
  posTree.insert(U.positionCommitment(position));
  posTree.insert(U.noteCommitment(ownerPub, o.change.amount, o.change.blinding));
});

test('open rejects >20x leverage, low margin, underpaid fee, wrong root, wrong hint', async () => {
  const margin = 20_000_000n;
  const base = { ownerSk, note, tree, round, market: 0, side: 1, keeperPub };
  const size21 = U.sizeFor(margin, 21, round.p_near);
  await mustFail('open', U.buildOpenInput({ ...base, size: size21, margin, fee: U.openFeeFor(size21, round.p_near) }).input);
  const sizeSmall = U.sizeFor(4_000_000n, 2, round.p_near);
  await mustFail('open', U.buildOpenInput({ ...base, size: sizeSmall, margin: 4_000_000n, fee: U.openFeeFor(sizeSmall, round.p_near) }).input);
  const size = U.sizeFor(margin, 20, round.p_near);
  await mustFail('open', U.buildOpenInput({ ...base, size, margin, fee: U.openFeeFor(size, round.p_near) - 1n }).input);
  const good = U.buildOpenInput({ ...base, size, margin, fee: U.openFeeFor(size, round.p_near) }).input;
  await mustFail('open', { ...good, root: '123' });
  await mustFail('open', { ...good, ct: good.ct.map((c, i) => (i === 3 ? '7' : c)) });
  assert.throws(() => U.buildOpenInput({ ...base, size, margin: 99_990_000n, fee: 20_000n }), /insufficient/);
  await mustFail('open', { ...good, margin: U.S(note.amount + 1n) }); // margin > note (change underflows)
});

test('close in profit pays margin + pnl - fee', async () => {
  const up = { ...round, p_near: 2_600_000n };
  const c = U.buildCloseInput({ ownerSk, position, tree: posTree, round: up });
  const r = await prove('close', c.input);
  assert.ok(r.ok);
  // 10x long (80 NEAR), +4% => +8 USDC minus close fee
  const expected = U.closePayout(position, up.p_near, up.f_near);
  assert.equal(c.out.amount, expected);
  assert.equal(expected, 27_896_000n); // 20 + 80 NEAR * 0.1 - 0.104 close fee
  // forged payout must fail
  const forged = { ...c.input, outCommitment: U.S(U.noteCommitment(ownerPub, expected + 1n, c.out.blinding)) };
  await mustFail('close', forged);
  // wrong owner key must fail
  await mustFail('close', { ...c.input, ownerSk: U.S(U.randField()) });
});

test('close deep underwater pays 0, profit capped at 10x margin', async () => {
  const down = { ...round, p_near: 1_000_000n };
  const c = U.buildCloseInput({ ownerSk, position, tree: posTree, round: down });
  assert.equal(c.out.amount, 0n);
  assert.ok((await prove('close', c.input)).ok);
  const moon = { ...round, p_near: 20_000_000n };
  const m = U.buildCloseInput({ ownerSk, position, tree: posTree, round: moon });
  assert.equal(m.out.amount, position.margin * 10n);
  assert.ok((await prove('close', m.input)).ok);
});

test('funding: long pays when index rises', async () => {
  const fr = { ...round, f_near: round.f_near + 50_000n }; // +0.05 USD per unit
  const a = U.closePayout(position, round.p_near, round.f_near);
  const b = U.closePayout(position, fr.p_near, fr.f_near);
  assert.ok(b < a);
  assert.ok((await prove('close', U.buildCloseInput({ ownerSk, position, tree: posTree, round: fr }).input)).ok);
});

test('liquidation only below maintenance margin', async () => {
  const lp = U.liqPrice(position);
  const healthy = { ...round, p_near: lp + 2_000n };
  assert.equal(U.isLiquidatable(position, healthy.p_near, healthy.f_near), false);
  await mustFail('liquidate', U.buildLiquidateInput({ position, tree: posTree, round: healthy }).input);
  const under = { ...round, p_near: lp - 2_000n };
  assert.equal(U.isLiquidatable(position, under.p_near, under.f_near), true);
  const r = await prove('liquidate', U.buildLiquidateInput({ position, tree: posTree, round: under }).input);
  assert.ok(r.ok);
  // nullifier identical to the owner's close nullifier -> no double settlement
  assert.equal(r.publicSignals[1], U.S(U.positionNullifier(position)));
});

test('withdraw: partial, bound to recipient, cannot overdraw', async () => {
  const w = U.buildWithdrawInput({ ownerSk, note, tree, amount: 30_000_000n, recipient: 'alice.testnet' });
  const r = await prove('withdraw', w.input);
  assert.ok(r.ok);
  assert.equal(r.publicSignals[4], U.S(U.recipientField('alice.testnet')));
  await mustFail('withdraw', { ...w.input, amount: '100000001' });
  // proof for alice can't be replayed for bob (public input mismatch)
  const a = art('withdraw');
  const tampered = [...r.publicSignals]; tampered[4] = U.S(U.recipientField('bob.testnet'));
  assert.equal(await snarkjs.groth16.verify(a.vk, tampered, r.proof), false);
});

test('merge joins two notes, rejects self-merge and inflated output', async () => {
  const n2 = { amount: 7_000_000n, blinding: U.randField() };
  const t = new U.MerkleTree(tree.layers[0]);
  t.insert(U.noteCommitment(ownerPub, n2.amount, n2.blinding));
  const m = U.buildMergeInput({ ownerSk, note1: note, note2: n2, tree: t });
  assert.equal(m.out.amount, 107_000_000n);
  assert.ok((await prove('merge', m.input)).ok);
  await mustFail('merge', { ...m.input, outCommitment: U.S(U.noteCommitment(ownerPub, 107_000_001n, m.out.blinding)) });
  const self = U.buildMergeInput({ ownerSk, note1: note, note2: note, tree: t });
  await mustFail('merge', self.input);
});

test.after(() => { globalThis.curve_bn128?.terminate?.(); setTimeout(() => process.exit(0), 50); });
