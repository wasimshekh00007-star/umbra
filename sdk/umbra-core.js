// Umbra core SDK: note/position crypto, Merkle tree, keeper hints, proof input builders.
// Shared by the web app and the node test-suite. Every constant here must match circuits/src/lib.circom
// and contract/umbra-perp/src/lib.rs.
import { poseidon1, poseidon2, poseidon3, poseidon8 } from 'poseidon-lite';
import { Base8, mulPointEscalar, subOrder } from '@zk-kit/baby-jubjub';
import { sha256 } from '@noble/hashes/sha2.js';

export const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const DEPTH = 20;
export const USDC_DECIMALS = 6;
export const PRICE_SCALE = 1_000_000n; // micro-USD
export const SIZE_SCALE = 1_000_000n;  // 1e-6 base units
export const MAX_LEVERAGE = 20n;
export const MIN_MARGIN = 5_000_000n;  // 5 USDC
export const MAX_NOTIONAL_SCALED = 100_000_000_000_000_000n; // 100k USDC * 1e12
export const OPEN_FEE_BPS = 5n;
export const CLOSE_FEE_BPS = 5n;
export const MAINT_BPS = 250n;
export const MAX_PAYOUT_MULT = 10n;
export const KEEPER_FEE = 500_000n; // 0.5 USDC, paid by the vault, public & flat (does not leak size)
export const MARKETS = [
  { id: 0, symbol: 'NEAR-PERP', base: 'NEAR', binance: 'NEARUSDT', decimals: 3 },
  { id: 1, symbol: 'BTC-PERP', base: 'BTC', binance: 'BTCUSDT', decimals: 1 },
];

// ------------------------------------------------------------------ randomness / encoding
export function randField() {
  const b = new Uint8Array(31);
  globalThis.crypto.getRandomValues(b);
  return BigInt('0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join(''));
}
export function randScalar() {
  // ephemeral BabyJubJub scalar < subgroup order
  let s;
  do { s = randField() % subOrder; } while (s === 0n);
  return s;
}
export const toHex32 = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
export const S = (x) => BigInt(x).toString();

// ------------------------------------------------------------------ hashes
export const ownerPubOf = (ownerSk) => poseidon1([BigInt(ownerSk)]);
export const noteCommitment = (ownerPub, amount, blinding) => poseidon3([BigInt(ownerPub), BigInt(amount), BigInt(blinding)]);
export const noteNullifier = (ownerSk, blinding) => poseidon2([BigInt(ownerSk), BigInt(blinding)]);
export const positionFields = (p) => [p.ownerPub, p.market, p.side, p.size, p.entry, p.margin, p.fEntry, p.blinding].map(BigInt);
export const positionCommitment = (p) => poseidon8(positionFields(p));
export const positionNullifier = (p) => poseidon2([BigInt(p.blinding), positionCommitment(p)]);

export function recipientField(accountId) {
  const h = sha256(new TextEncoder().encode(accountId));
  h[0] &= 0x1f; // < 2^253 < FIELD
  return BigInt('0x' + [...h].map((x) => x.toString(16).padStart(2, '0')).join(''));
}

// ------------------------------------------------------------------ Merkle tree (mirror of the contract)
const ZEROS = (() => {
  const z = [0n];
  for (let i = 0; i < DEPTH; i++) z.push(poseidon2([z[i], z[i]]));
  return z;
})();
export const zeros = () => ZEROS.slice();

export class MerkleTree {
  constructor(leaves = []) {
    this.layers = [leaves.map(BigInt)];
    this.rebuild();
  }
  rebuild() {
    for (let l = 0; l < DEPTH; l++) {
      const cur = this.layers[l];
      const next = [];
      for (let i = 0; i < cur.length; i += 2) {
        const left = cur[i];
        const right = i + 1 < cur.length ? cur[i + 1] : ZEROS[l];
        next.push(poseidon2([left, right]));
      }
      this.layers[l + 1] = next;
    }
  }
  get root() { return this.layers[DEPTH][0] ?? ZEROS[DEPTH]; }
  insert(leaf) { this.layers[0].push(BigInt(leaf)); this.rebuild(); }
  indexOf(leaf) { return this.layers[0].findIndex((x) => x === BigInt(leaf)); }
  path(index) {
    const pathElements = [];
    const pathIndices = [];
    let idx = index;
    for (let l = 0; l < DEPTH; l++) {
      const sib = idx ^ 1;
      const layer = this.layers[l];
      pathElements.push(sib < layer.length ? layer[sib] : ZEROS[l]);
      pathIndices.push(idx & 1);
      idx >>= 1;
    }
    return { pathElements: pathElements.map(S), pathIndices: pathIndices.map(S) };
  }
}

// ------------------------------------------------------------------ keeper hint (ECDH on BabyJubJub + Poseidon keystream)
export function keeperPubOf(keeperSk) { return mulPointEscalar(Base8, BigInt(keeperSk)); }
export function encryptHint(fields, keeperPub, ephSk = randScalar()) {
  const ephPub = mulPointEscalar(Base8, ephSk);
  const shared = mulPointEscalar(keeperPub.map(BigInt), ephSk);
  const ct = fields.map((m, i) => (BigInt(m) + poseidon3([shared[0], shared[1], BigInt(i)])) % FIELD);
  return { ephSk, ephPub, ct };
}
export function decryptHint(ephPub, ct, keeperSk) {
  const shared = mulPointEscalar(ephPub.map(BigInt), BigInt(keeperSk));
  const f = ct.map((c, i) => (((BigInt(c) - poseidon3([shared[0], shared[1], BigInt(i)])) % FIELD) + FIELD) % FIELD);
  const p = { ownerPub: f[0], market: f[1], side: f[2], size: f[3], entry: f[4], margin: f[5], fEntry: f[6], blinding: f[7] };
  return p;
}

// ------------------------------------------------------------------ trading math (mirrors circuits exactly)
export function gainLoss(p, price, fNow) {
  const s = BigInt(p.size);
  const P = BigInt(price), E = BigInt(p.entry), Fe = BigInt(p.fEntry), Fn = BigInt(fNow);
  const longGain = s * P + s * Fe, shortGain = s * E + s * Fn;
  const longLoss = s * E + s * Fn, shortLoss = s * P + s * Fe;
  return BigInt(p.side) === 0n ? { gain: longGain, loss: longLoss } : { gain: shortGain, loss: shortLoss };
}
export function closePayout(p, price, fNow) {
  const { gain, loss } = gainLoss(p, price, fNow);
  const s = BigInt(p.size);
  const pos = BigInt(p.margin) * 10_000_000_000n + gain * 10_000n;
  const neg = loss * 10_000n + s * BigInt(price) * CLOSE_FEE_BPS;
  const raw = neg < pos ? (pos - neg) / 10_000_000_000n : 0n;
  const cap = BigInt(p.margin) * MAX_PAYOUT_MULT;
  return raw > cap ? cap : raw;
}
export function isLiquidatable(p, price, fNow) {
  const { gain, loss } = gainLoss(p, price, fNow);
  const a = BigInt(p.margin) * 10_000_000_000n + gain * 10_000n;
  const b = loss * 10_000n + BigInt(p.size) * BigInt(price) * MAINT_BPS;
  return a < b;
}
export function equityMicro(p, price, fNow) {
  const { gain, loss } = gainLoss(p, price, fNow);
  return (BigInt(p.margin) * 1_000_000n + gain - loss) / 1_000_000n; // signed micro-USDC
}
export function unrealizedPnlMicro(p, price, fNow) { return equityMicro(p, price, fNow) - BigInt(p.margin); }
export function openFeeFor(size, price) {
  const n = BigInt(size) * BigInt(price) * OPEN_FEE_BPS;
  return (n + 9_999_999_999n) / 10_000_000_000n; // ceil
}
// Liquidation price (ignores future funding), micro-USD
export function liqPrice(p) {
  const s = BigInt(p.size), E = BigInt(p.entry), M = BigInt(p.margin);
  if (BigInt(p.side) === 0n) {
    const num = (s * E - M * 1_000_000n) * 10_000n;
    const den = s * (10_000n - MAINT_BPS);
    return num <= 0n ? 0n : num / den;
  }
  const num = (M * 1_000_000n + s * E) * 10_000n;
  const den = s * (10_000n + MAINT_BPS);
  return num / den;
}
// Max size for a margin at leverage L (micro units)
export function sizeFor(marginMicro, leverage, price) {
  return (BigInt(marginMicro) * BigInt(leverage) * 1_000_000n) / BigInt(price);
}

// ------------------------------------------------------------------ circuit input builders
export function buildDepositInput({ ownerPub, amount, blinding }) {
  return {
    input: { commitment: S(noteCommitment(ownerPub, amount, blinding)), amount: S(amount), ownerPub: S(ownerPub), blinding: S(blinding) },
  };
}

export function buildOpenInput({ ownerSk, note, tree, round, market, side, size, margin, fee, keeperPub }) {
  const ownerPub = ownerPubOf(ownerSk);
  const idx = tree.indexOf(noteCommitment(ownerPub, note.amount, note.blinding));
  if (idx < 0) throw new Error('note not found in tree');
  const price = market === 0 ? BigInt(round.p_near) : BigInt(round.p_btc);
  const fEntry = market === 0 ? BigInt(round.f_near) : BigInt(round.f_btc);
  const posBlinding = randField();
  const changeBlinding = randField();
  const position = { ownerPub, market: BigInt(market), side: BigInt(side), size: BigInt(size), entry: price, margin: BigInt(margin), fEntry, blinding: posBlinding };
  const change = BigInt(note.amount) - BigInt(margin) - BigInt(fee);
  if (change < 0n) throw new Error('insufficient shielded balance');
  const hint = encryptHint(positionFields(position), keeperPub);
  const { pathElements, pathIndices } = tree.path(idx);
  const input = {
    root: S(tree.root),
    balNullifier: S(noteNullifier(ownerSk, note.blinding)),
    posCommitment: S(positionCommitment(position)),
    changeCommitment: S(noteCommitment(ownerPub, change, changeBlinding)),
    pNear: S(round.p_near), pBtc: S(round.p_btc), fNear: S(round.f_near), fBtc: S(round.f_btc),
    keeperPub: keeperPub.map(S), ephPub: hint.ephPub.map(S), ct: hint.ct.map(S),
    ownerSk: S(ownerSk), balAmount: S(note.amount), balBlinding: S(note.blinding),
    pathElements, pathIndices,
    market: S(market), side: S(side), size: S(size), margin: S(margin), fee: S(fee),
    posBlinding: S(posBlinding), changeBlinding: S(changeBlinding), ephSk: S(hint.ephSk),
  };
  return { input, position, change: { amount: change, blinding: changeBlinding } };
}

export function buildCloseInput({ ownerSk, position, tree, round }) {
  const C = positionCommitment(position);
  const idx = tree.indexOf(C);
  if (idx < 0) throw new Error('position not found in tree');
  const m = Number(position.market);
  const price = m === 0 ? round.p_near : round.p_btc;
  const fNow = m === 0 ? round.f_near : round.f_btc;
  const payout = closePayout(position, price, fNow);
  const outBlinding = randField();
  const ownerPub = ownerPubOf(ownerSk);
  const { pathElements, pathIndices } = tree.path(idx);
  const input = {
    root: S(tree.root), posNullifier: S(positionNullifier(position)),
    outCommitment: S(noteCommitment(ownerPub, payout, outBlinding)),
    pNear: S(round.p_near), pBtc: S(round.p_btc), fNear: S(round.f_near), fBtc: S(round.f_btc),
    ownerSk: S(ownerSk), market: S(position.market), side: S(position.side), size: S(position.size),
    entry: S(position.entry), margin: S(position.margin), fEntry: S(position.fEntry), posBlinding: S(position.blinding),
    pathElements, pathIndices, outBlinding: S(outBlinding),
  };
  return { input, out: { amount: payout, blinding: outBlinding } };
}

export function buildLiquidateInput({ position, tree, round }) {
  const C = positionCommitment(position);
  const idx = tree.indexOf(C);
  if (idx < 0) throw new Error('position not found in tree');
  const { pathElements, pathIndices } = tree.path(idx);
  return {
    input: {
      root: S(tree.root), posNullifier: S(positionNullifier(position)),
      pNear: S(round.p_near), pBtc: S(round.p_btc), fNear: S(round.f_near), fBtc: S(round.f_btc),
      ownerPub: S(position.ownerPub), market: S(position.market), side: S(position.side), size: S(position.size),
      entry: S(position.entry), margin: S(position.margin), fEntry: S(position.fEntry), posBlinding: S(position.blinding),
      pathElements, pathIndices,
    },
  };
}

export function buildWithdrawInput({ ownerSk, note, tree, amount, recipient }) {
  const ownerPub = ownerPubOf(ownerSk);
  const idx = tree.indexOf(noteCommitment(ownerPub, note.amount, note.blinding));
  if (idx < 0) throw new Error('note not found in tree');
  const change = BigInt(note.amount) - BigInt(amount);
  if (change < 0n) throw new Error('amount exceeds note');
  const changeBlinding = randField();
  const { pathElements, pathIndices } = tree.path(idx);
  return {
    input: {
      root: S(tree.root), nullifier: S(noteNullifier(ownerSk, note.blinding)),
      changeCommitment: S(noteCommitment(ownerPub, change, changeBlinding)),
      amount: S(amount), recipient: S(recipientField(recipient)),
      ownerSk: S(ownerSk), balAmount: S(note.amount), balBlinding: S(note.blinding),
      pathElements, pathIndices, changeBlinding: S(changeBlinding),
    },
    change: { amount: change, blinding: changeBlinding },
  };
}

export function buildMergeInput({ ownerSk, note1, note2, tree }) {
  const ownerPub = ownerPubOf(ownerSk);
  const i1 = tree.indexOf(noteCommitment(ownerPub, note1.amount, note1.blinding));
  const i2 = tree.indexOf(noteCommitment(ownerPub, note2.amount, note2.blinding));
  if (i1 < 0 || i2 < 0) throw new Error('note not found in tree');
  const p1 = tree.path(i1), p2 = tree.path(i2);
  const total = BigInt(note1.amount) + BigInt(note2.amount);
  const outBlinding = randField();
  return {
    input: {
      root: S(tree.root), nullifier1: S(noteNullifier(ownerSk, note1.blinding)), nullifier2: S(noteNullifier(ownerSk, note2.blinding)),
      outCommitment: S(noteCommitment(ownerPub, total, outBlinding)),
      ownerSk: S(ownerSk), amount1: S(note1.amount), blinding1: S(note1.blinding), path1: p1.pathElements, idx1: p1.pathIndices,
      amount2: S(note2.amount), blinding2: S(note2.blinding), path2: p2.pathElements, idx2: p2.pathIndices, outBlinding: S(outBlinding),
    },
    out: { amount: total, blinding: outBlinding },
  };
}

// snarkjs proof -> contract JSON
export function proofToContract(proof) {
  return {
    a: [S(proof.pi_a[0]), S(proof.pi_a[1])],
    b: [[S(proof.pi_b[0][0]), S(proof.pi_b[0][1])], [S(proof.pi_b[1][0]), S(proof.pi_b[1][1])]],
    c: [S(proof.pi_c[0]), S(proof.pi_c[1])],
  };
}

// ------------------------------------------------------------------ post-quantum withdrawal guard message
export function pqMessage({ contractId, accountId, action, nonce, payload }) {
  return new TextEncoder().encode(`umbra-pq-v1|${contractId}|${accountId}|${action}|${nonce}|${payload}`);
}
