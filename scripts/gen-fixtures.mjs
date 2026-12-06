// Generates a deterministic end-to-end scenario (real Groth16 proofs + SLH-DSA signatures) for the Rust unit tests.
import fs from 'node:fs';
import path from 'node:path';
import * as snarkjs from 'snarkjs';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';
import * as U from '../sdk/umbra-core.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const prove = async (c, input) => {
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, `${ROOT}/web/public/zk/${c}.wasm`, `${ROOT}/web/public/zk/${c}.zkey`);
  return { proof: U.proofToContract(proof), publicSignals };
};
const b64 = (u8) => Buffer.from(u8).toString('base64');
const CONTRACT = 'umbra.test', ALICE = 'alice.test';
const FB = 1_000_000_000_000_000n;
const r1 = { id: 1, p_near: 2_500_000n, p_btc: 90_000_000_000n, f_near: FB, f_btc: FB };
const r2 = { id: 2, p_near: 2_600_000n, p_btc: 90_000_000_000n, f_near: FB, f_btc: FB };
const r3 = { id: 3, p_near: 2_600_000n, p_btc: 92_700_000_000n, f_near: FB, f_btc: FB };

const ownerSk = 1234567890123456789n;
const ownerPub = U.ownerPubOf(ownerSk);
const keeperSk = 98765432123456789n;
const keeperPub = U.keeperPubOf(keeperSk);
const pq = slh.keygen(new Uint8Array(48).fill(7));
const tree = new U.MerkleTree();
const out = { contract: CONTRACT, alice: ALICE, keeper_pub: keeperPub.map(U.S), rounds: [r1, r2, r3].map((r) => ({ ...r, p_near: U.S(r.p_near), p_btc: U.S(r.p_btc) })), pq_pk: b64(pq.publicKey) };
const pqSign = (action, nonce, payload) => b64(slh.sign(U.pqMessage({ contractId: CONTRACT, accountId: ALICE, action, nonce, payload }), pq.secretKey));

// 1. deposit 100 USDC
const n0 = { amount: 100_000_000n, blinding: 11111n };
const dep = U.buildDepositInput({ ownerPub, ...n0 });
const dp = await prove('deposit', dep.input);
out.deposit = { amount: U.S(n0.amount), msg: JSON.stringify({ deposit: { commitment: dep.input.commitment, proof: dp.proof } }) };
tree.insert(dep.input.commitment);
out.root_after_deposit = U.S(tree.root);

// 2. open 10x long NEAR, margin 20
let margin = 20_000_000n, size = U.sizeFor(margin, 10, r1.p_near);
const o1 = U.buildOpenInput({ ownerSk, note: n0, tree, round: r1, market: 0, side: 0, size, margin, fee: U.openFeeFor(size, r1.p_near), keeperPub });
const op1 = await prove('open', o1.input);
const openArgs = (o, p, id) => ({ round_id: id, proof: p.proof, root: o.input.root, bal_nullifier: o.input.balNullifier, pos_commitment: o.input.posCommitment, change_commitment: o.input.changeCommitment, eph_pub: o.input.ephPub, ct: o.input.ct });
out.open1 = openArgs(o1, op1, 1);
tree.insert(o1.input.posCommitment); tree.insert(o1.input.changeCommitment);

// 3. close at round 2 (+4%)
const c1 = U.buildCloseInput({ ownerSk, position: o1.position, tree, round: r2 });
const cp1 = await prove('close', c1.input);
out.close1 = { round_id: 2, proof: cp1.proof, root: c1.input.root, pos_nullifier: c1.input.posNullifier, out_commitment: c1.input.outCommitment, pq_sig: pqSign('close', 0, `${c1.input.posNullifier}|${c1.input.outCommitment}`) };
out.close1_payout = U.S(c1.out.amount);
tree.insert(c1.input.outCommitment);

// 4. open 20x short BTC from the change note, at round 2
margin = 20_000_000n; size = U.sizeFor(margin, 20, r2.p_btc);
const o2 = U.buildOpenInput({ ownerSk, note: o1.change, tree, round: r2, market: 1, side: 1, size, margin, fee: U.openFeeFor(size, r2.p_btc), keeperPub });
const op2 = await prove('open', o2.input);
out.open2 = openArgs(o2, op2, 2);
tree.insert(o2.input.posCommitment); tree.insert(o2.input.changeCommitment);

// 5. keeper decrypts the on-chain hint and liquidates at round 3 (BTC +3%)
const dec = U.decryptHint(o2.input.ephPub, o2.input.ct, keeperSk);
if (!U.isLiquidatable(dec, r3.p_btc, r3.f_btc)) throw new Error('fixture: position 2 should be liquidatable');
const l2 = U.buildLiquidateInput({ position: dec, tree, round: r3 });
const lp2 = await prove('liquidate', l2.input);
out.liquidate2 = { round_id: 3, proof: lp2.proof, root: l2.input.root, pos_nullifier: l2.input.posNullifier };

// 6. withdraw 10 USDC from the close payout to alice
const w = U.buildWithdrawInput({ ownerSk, note: c1.out, tree, amount: 10_000_000n, recipient: ALICE });
const wp = await prove('withdraw', w.input);
out.withdraw = { proof: wp.proof, root: w.input.root, nullifier: w.input.nullifier, change_commitment: w.input.changeCommitment, amount: '10000000', recipient: ALICE, pq_sig: pqSign('withdraw', 1, `${w.input.nullifier}|10000000|${ALICE}|${w.input.changeCommitment}`) };
tree.insert(w.input.changeCommitment);

// 7. merge the withdraw change note with the (unspent) change note of open2
const mg = U.buildMergeInput({ ownerSk, note1: w.change, note2: o2.change, tree });
const mp = await prove('merge', mg.input);
out.merge = { proof: mp.proof, root: mg.input.root, nullifier1: mg.input.nullifier1, nullifier2: mg.input.nullifier2, out_commitment: mg.input.outCommitment };
tree.insert(mg.input.outCommitment);
out.final_root = U.S(tree.root);
out.final_leaves = tree.layers[0].length;
out.poseidon_1_2 = U.S((await import('poseidon-lite')).poseidon2([1n, 2n]));
out.recipient_field_alice = U.S(U.recipientField(ALICE));

fs.mkdirSync(`${ROOT}/contract/umbra-perp/tests-fixtures`, { recursive: true });
fs.writeFileSync(`${ROOT}/contract/umbra-perp/tests-fixtures/scenario.json`, JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
console.log('fixtures written; payout', out.close1_payout, 'leaves', out.final_leaves);
process.exit(0);
