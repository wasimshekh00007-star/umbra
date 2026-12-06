// Umbra client: shielded wallet state + every user flow (deposit, open, close, merge, withdraw, liquidate).
// Used verbatim by the web app and the testnet end-to-end test.
//   signer : { accountId, call(receiverId, method, args, { gas, deposit }) -> { hash, result, failure } }
//   prover : { prove(circuit, input, onStage) -> { proof, publicSignals } }   (snarkjs groth16)
//   store  : { load(key) -> string|null, save(key, string) }
import * as U from './umbra-core.js';
import { view } from './rpc.js';
import { CONTRACT_ID, TOKEN_ID } from './config.js';
import { slh_dsa_sha2_128s as slh } from '@noble/post-quantum/slh-dsa.js';

const TGAS = 1_000_000_000_000n;
const b64 = (u8) => { let s = ''; for (const x of u8) s += String.fromCharCode(x); return btoa(s); };
const hex = (u8) => [...u8].map((x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
const ser = (o) => JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v));
const deser = (s) => JSON.parse(s, (k, v) => (v && typeof v === 'object' && '$b' in v ? BigInt(v.$b) : v));
const now = () => Date.now();

export class UmbraError extends Error {}

export class UmbraClient {
  constructor({ signer, prover, store, contractId = CONTRACT_ID, tokenId = TOKEN_ID, log = () => {} }) {
    this.signer = signer;
    this.prover = prover;
    this.store = store;
    this.contractId = contractId;
    this.tokenId = tokenId;
    this.log = log;
    this.leaves = [];
    this.tree = new U.MerkleTree();
    this.key = `umbra:v1:${contractId}:${signer.accountId}`;
    this.state = this.loadState();
  }

  // ------------------------------------------------------------------ local encrypted-at-export wallet
  loadState() {
    const raw = this.store.load(this.key);
    if (raw) return deser(raw);
    const seed = new Uint8Array(48); globalThis.crypto.getRandomValues(seed);
    const st = { version: 1, accountId: this.signer.accountId, ownerSk: U.randField(), pqSeed: hex(seed), notes: [], positions: [], orders: [], history: [], createdAt: now() };
    this.store.save(this.key, ser(st));
    return st;
  }
  persist() { this.store.save(this.key, ser(this.state)); }
  get ownerPub() { return U.ownerPubOf(this.state.ownerSk); }
  pqKeys() {
    if (!this._pq || this._pqSeed !== this.state.pqSeed) { this._pq = slh.keygen(unhex(this.state.pqSeed)); this._pqSeed = this.state.pqSeed; }
    return this._pq;
  }
  addHistory(h) { this.state.history.unshift({ ts: now(), ...h }); this.state.history = this.state.history.slice(0, 200); this.persist(); }

  async exportBackup(password) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);
    const data = new TextEncoder().encode(ser(this.state));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
    return JSON.stringify({ umbraBackup: 1, contract: this.contractId, account: this.signer.accountId, kdf: 'PBKDF2-SHA256-310000', salt: hex(salt), iv: hex(iv), ct: b64(ct) });
  }
  async importBackup(json, password) {
    const b = JSON.parse(json);
    if (!b.umbraBackup) throw new UmbraError('not an Umbra backup file');
    const key = await deriveKey(password, unhex(b.salt));
    let pt;
    try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(b.iv) }, key, Uint8Array.from(atob(b.ct), (c) => c.charCodeAt(0))); }
    catch { throw new UmbraError('wrong password or corrupted backup'); }
    const st = deser(new TextDecoder().decode(pt));
    if (st.accountId !== this.signer.accountId) throw new UmbraError(`backup belongs to ${st.accountId}; connect that account to restore it`);
    this.state = st;
    this.persist();
    await this.sync();
  }

  // ------------------------------------------------------------------ chain sync
  async sync() {
    const count = await view(this.contractId, 'get_leaf_count');
    while (this.leaves.length < count) {
      const page = await view(this.contractId, 'get_leaves', { from: this.leaves.length, limit: 1000 });
      if (!page.length) break;
      this.leaves.push(...page.map(BigInt));
    }
    this.tree = new U.MerkleTree(this.leaves);
    const leafSet = new Map(this.leaves.map((l, i) => [l, i]));
    const items = [...this.state.notes, ...this.state.positions];
    for (const it of items) {
      const i = leafSet.get(BigInt(it.commitment));
      if (i !== undefined) { it.leafIndex = i; if (it.status === 'pending') it.status = it.kind === 'position' ? 'open' : 'unspent'; }
    }
    // spent / settled status
    const live = items.filter((it) => it.leafIndex !== undefined && (it.status === 'unspent' || it.status === 'open' || it.status === 'spending' || it.status === 'closing'));
    if (live.length) {
      const spent = await view(this.contractId, 'are_spent', { nullifiers: live.map((it) => U.S(it.nullifier)) });
      live.forEach((it, i) => {
        if (!spent[i]) { if (it.status === 'spending') it.status = 'unspent'; if (it.status === 'closing') it.status = 'open'; return; }
        if (it.kind === 'note') it.status = 'spent';
        else if (it.status === 'closing') it.status = 'closed';
        else if (it.status === 'open') { it.status = 'liquidated'; this.addHistory({ type: 'liquidated', market: Number(it.market), side: Number(it.side), size: it.size, entry: it.entry }); }
      });
    }
    // pending items that never landed (tx failed) are dropped after 10 min
    const cutoff = now() - 10 * 60_000;
    this.state.notes = this.state.notes.filter((n) => !(n.status === 'pending' && n.createdAt < cutoff));
    this.state.positions = this.state.positions.filter((p) => !(p.status === 'pending' && p.createdAt < cutoff));
    this.persist();
    return { leaves: count };
  }

  spendableNotes() { return this.state.notes.filter((n) => n.status === 'unspent' && n.leafIndex !== undefined && BigInt(n.amount) > 0n); }
  shieldedBalance() { return this.spendableNotes().reduce((a, n) => a + BigInt(n.amount), 0n); }
  openPositions() { return this.state.positions.filter((p) => p.status === 'open' || p.status === 'pending' || p.status === 'closing'); }

  async round({ maxAgeMs = 100_000 } = {}) {
    const r = await view(this.contractId, 'get_latest_round');
    if (!r) throw new UmbraError('oracle has no price yet');
    const age = now() - r.ts_ms;
    if (age > maxAgeMs) throw new UmbraError(`oracle price is stale (${Math.round(age / 1000)}s old); the relayer may be down`);
    return { ...r, p_near: BigInt(r.p_near), p_btc: BigInt(r.p_btc), f_near: BigInt(r.f_near), f_btc: BigInt(r.f_btc) };
  }

  async tx(method, args, { gas = 300n, deposit = 0n, receiver = this.contractId } = {}) {
    const wrapped = receiver === this.contractId && ['open_position', 'close_position', 'liquidate', 'withdraw', 'merge_notes'].includes(method) ? { args } : args;
    const r = await this.signer.call(receiver, method, wrapped, { gas: gas * TGAS, deposit });
    if (r.failure) throw new UmbraError(failureText(r.failure));
    return r;
  }

  newNote(amount, blinding, status = 'pending') {
    const commitment = U.noteCommitment(this.ownerPub, amount, blinding);
    const n = { kind: 'note', amount: BigInt(amount), blinding, commitment, nullifier: U.noteNullifier(this.state.ownerSk, blinding), status, createdAt: now() };
    this.state.notes.push(n);
    return n;
  }

  // ------------------------------------------------------------------ token helpers
  async tokenBalance() { return BigInt(await view(this.tokenId, 'ft_balance_of', { account_id: this.signer.accountId })); }
  async faucet() {
    const reg = await view(this.tokenId, 'storage_balance_of', { account_id: this.signer.accountId });
    const r = await this.tx('faucet', {}, { receiver: this.tokenId, gas: 30n, deposit: reg ? 0n : 1_250_000_000_000_000_000_000n });
    this.addHistory({ type: 'faucet', amount: 1_000_000_000n, tx: r.hash });
    return r;
  }

  // ------------------------------------------------------------------ deposit
  async deposit(amountMicro, onStage = () => {}) {
    const amount = BigInt(amountMicro);
    if (amount < 1_000_000n) throw new UmbraError('minimum deposit is 1 tUSDC');
    const bal = await this.tokenBalance();
    if (bal < amount) throw new UmbraError('not enough tUSDC in your wallet; use the faucet');
    const blinding = U.randField();
    const note = this.newNote(amount, blinding);
    this.persist(); // secret saved BEFORE the tx is sent
    onStage('proving');
    const { input } = U.buildDepositInput({ ownerPub: this.ownerPub, amount, blinding });
    const { proof } = await this.prover.prove('deposit', input, onStage);
    onStage('signing');
    const msg = JSON.stringify({ deposit: { commitment: input.commitment, proof: U.proofToContract(proof) } });
    const r = await this.tx('ft_transfer_call', { receiver_id: this.contractId, amount: amount.toString(), msg }, { receiver: this.tokenId, deposit: 1n });
    note.tx = r.hash;
    this.addHistory({ type: 'deposit', amount, tx: r.hash });
    await this.sync();
    if (note.status !== 'unspent') throw new UmbraError('deposit was refunded by the contract (proof rejected)');
    return r;
  }

  // ------------------------------------------------------------------ note management
  /** Ensure a single note >= need exists, merging notes if necessary. */
  async noteFor(need, onStage = () => {}) {
    need = BigInt(need);
    for (let guard = 0; guard < 8; guard++) {
      const notes = this.spendableNotes().sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1));
      const fit = notes.find((n) => BigInt(n.amount) >= need);
      if (fit) return fit;
      if (notes.reduce((a, n) => a + BigInt(n.amount), 0n) < need || notes.length < 2) throw new UmbraError('insufficient shielded balance; deposit more tUSDC');
      const [a, b] = notes.slice(-2);
      await this.merge(a, b, onStage);
    }
    throw new UmbraError('could not assemble a large enough note');
  }

  async merge(n1, n2, onStage = () => {}) {
    onStage('proving');
    const m = U.buildMergeInput({ ownerSk: this.state.ownerSk, note1: n1, note2: n2, tree: this.tree });
    const out = this.newNote(m.out.amount, m.out.blinding);
    n1.status = n2.status = 'spending';
    this.persist();
    const { proof } = await this.prover.prove('merge', m.input, onStage);
    onStage('signing');
    try {
      const r = await this.tx('merge_notes', { proof: U.proofToContract(proof), root: m.input.root, nullifier1: m.input.nullifier1, nullifier2: m.input.nullifier2, out_commitment: m.input.outCommitment });
      this.addHistory({ type: 'merge', amount: m.out.amount, tx: r.hash });
      return r;
    } finally { await this.sync(); }
  }

  // ------------------------------------------------------------------ trading
  quote({ market, side, leverage, marginMicro, round }) {
    const price = market === 0 ? round.p_near : round.p_btc;
    const margin = BigInt(marginMicro);
    const size = U.sizeFor(margin, leverage, price);
    const fee = U.openFeeFor(size, price);
    const pos = { side: BigInt(side), size, entry: price, margin, fEntry: 0n };
    return { price, size, fee, notional: (size * price) / 1_000_000n, liq: size > 0n ? U.liqPrice(pos) : 0n };
  }

  async open({ market, side, leverage, marginMicro }, onStage = () => {}) {
    if (leverage < 1 || leverage > 20) throw new UmbraError('leverage must be between 1x and 20x');
    const margin = BigInt(marginMicro);
    if (margin < U.MIN_MARGIN) throw new UmbraError('minimum margin is 5 tUSDC');
    await this.sync();
    let round = await this.round();
    let q = this.quote({ market, side, leverage, marginMicro: margin, round });
    if (q.size * q.price > U.MAX_NOTIONAL_SCALED) throw new UmbraError('max position size is 100,000 USD notional');
    const note = await this.noteFor(margin + q.fee + q.fee / 2n + 1n, onStage); // small buffer for price drift
    round = await this.round();
    q = this.quote({ market, side, leverage, marginMicro: margin, round });
    onStage('proving');
    const config = await this.config();
    const o = U.buildOpenInput({ ownerSk: this.state.ownerSk, note, tree: this.tree, round, market, side, size: q.size, margin, fee: q.fee, keeperPub: config.keeper_pub.map(BigInt) });
    const position = { kind: 'position', ...o.position, commitment: U.positionCommitment(o.position), nullifier: U.positionNullifier(o.position), leverage, status: 'pending', createdAt: now(), round: round.id };
    this.state.positions.push(position);
    const change = o.change.amount > 0n ? this.newNote(o.change.amount, o.change.blinding) : null;
    note.status = 'spending';
    this.persist();
    const { proof } = await this.prover.prove('open', o.input, onStage);
    onStage('signing');
    try {
      const r = await this.tx('open_position', {
        round_id: round.id, proof: U.proofToContract(proof), root: o.input.root, bal_nullifier: o.input.balNullifier,
        pos_commitment: o.input.posCommitment, change_commitment: o.input.changeCommitment, eph_pub: o.input.ephPub, ct: o.input.ct,
      });
      position.openTx = r.hash;
      this.addHistory({ type: 'open', market, side, size: q.size, entry: q.price, margin, fee: q.fee, leverage, tx: r.hash });
      return { ...r, position };
    } catch (e) {
      position.status = 'failed';
      if (change) change.status = 'failed';
      throw e;
    } finally { await this.sync(); }
  }

  async ensurePqKey(onStage = () => {}) {
    const k = await view(this.contractId, 'get_pq_key', { account: this.signer.accountId });
    const pk = b64(this.pqKeys().publicKey);
    if (k) {
      if (k.pk !== pk) throw new UmbraError('this account has a different post-quantum key registered; restore your backup');
      return k.nonce;
    }
    onStage('registering post-quantum key');
    await this.tx('register_pq_key', { pk }, { gas: 30n });
    this.addHistory({ type: 'pq_register' });
    return 0;
  }

  /** Rotate to a fresh SLH-DSA key; authorised by the current PQ key. */
  async rotatePq(onStage = () => {}) {
    const nonce = await this.ensurePqKey(onStage);
    const seed = new Uint8Array(48); crypto.getRandomValues(seed);
    const next = slh.keygen(seed);
    const pk = b64(next.publicKey);
    const sig = this.pqSign('rotate', nonce, pk);
    this.state.pqSeedNext = hex(seed);
    this.persist();
    const r = await this.tx('rotate_pq_key', { new_pk: pk, sig });
    this.state.pqSeedPrev = this.state.pqSeed;
    this.state.pqSeed = this.state.pqSeedNext;
    delete this.state.pqSeedNext;
    this.persist();
    this.addHistory({ type: 'pq_rotate', tx: r.hash });
    return r;
  }

  pqSign(action, nonce, payload) {
    const msg = U.pqMessage({ contractId: this.contractId, accountId: this.signer.accountId, action, nonce, payload });
    return b64(slh.sign(msg, this.pqKeys().secretKey));
  }

  async close(position, onStage = () => {}) {
    await this.sync();
    if (position.status !== 'open') throw new UmbraError(`position is ${position.status}`);
    const nonce = await this.ensurePqKey(onStage);
    const round = await this.round();
    onStage('proving');
    const c = U.buildCloseInput({ ownerSk: this.state.ownerSk, position, tree: this.tree, round });
    const out = this.newNote(c.out.amount, c.out.blinding);
    position.status = 'closing';
    this.persist();
    const { proof } = await this.prover.prove('close', c.input, onStage);
    onStage('signing post-quantum authorisation');
    const pq_sig = this.pqSign('close', nonce, `${c.input.posNullifier}|${c.input.outCommitment}`);
    onStage('signing');
    try {
      const r = await this.tx('close_position', { round_id: round.id, proof: U.proofToContract(proof), root: c.input.root, pos_nullifier: c.input.posNullifier, out_commitment: c.input.outCommitment, pq_sig });
      const m = Number(position.market);
      position.closeTx = r.hash;
      position.exit = m === 0 ? round.p_near : round.p_btc;
      position.payout = c.out.amount;
      this.addHistory({ type: 'close', market: m, side: Number(position.side), size: position.size, entry: position.entry, exit: position.exit, payout: c.out.amount, pnl: c.out.amount - BigInt(position.margin), tx: r.hash });
      return { ...r, payout: c.out.amount };
    } catch (e) { out.status = 'failed'; throw e; } finally { await this.sync(); }
  }

  async withdraw(amountMicro, onStage = () => {}) {
    const amount = BigInt(amountMicro);
    if (amount <= 0n) throw new UmbraError('enter an amount');
    await this.ensureTokenRegistered();
    await this.sync();
    const note = await this.noteFor(amount, onStage);
    const nonce = await this.ensurePqKey(onStage);
    onStage('proving');
    const w = U.buildWithdrawInput({ ownerSk: this.state.ownerSk, note, tree: this.tree, amount, recipient: this.signer.accountId });
    const change = w.change.amount > 0n ? this.newNote(w.change.amount, w.change.blinding) : null;
    note.status = 'spending';
    this.persist();
    const { proof } = await this.prover.prove('withdraw', w.input, onStage);
    onStage('signing post-quantum authorisation');
    const pq_sig = this.pqSign('withdraw', nonce, `${w.input.nullifier}|${amount}|${this.signer.accountId}|${w.input.changeCommitment}`);
    onStage('signing');
    try {
      const r = await this.tx('withdraw', { proof: U.proofToContract(proof), root: w.input.root, nullifier: w.input.nullifier, change_commitment: w.input.changeCommitment, amount: amount.toString(), recipient: this.signer.accountId, pq_sig });
      this.addHistory({ type: 'withdraw', amount, tx: r.hash });
      return r;
    } catch (e) { if (change) change.status = 'failed'; throw e; } finally { await this.sync(); }
  }

  async ensureTokenRegistered() {
    const reg = await view(this.tokenId, 'storage_balance_of', { account_id: this.signer.accountId });
    if (!reg) await this.tx('storage_deposit', { account_id: this.signer.accountId }, { receiver: this.tokenId, gas: 30n, deposit: 1_250_000_000_000_000_000_000n });
  }

  async config() { if (!this._config) this._config = await view(this.contractId, 'get_config'); return this._config; }

  // ------------------------------------------------------------------ keeper
  async scanHints(keeperSk, round) {
    await this.sync();
    const n = await view(this.contractId, 'get_hint_count');
    const hints = [];
    for (let from = 0; from < n; from += 200) hints.push(...(await view(this.contractId, 'get_hints', { from, limit: 200 })));
    const decoded = hints.map((h) => {
      const p = U.decryptHint(h.eph_pub, h.ct, BigInt(keeperSk));
      return { hint: h, position: p, valid: U.positionCommitment(p) === BigInt(h.commitment) };
    }).filter((d) => d.valid);
    const spent = decoded.length ? await view(this.contractId, 'are_spent', { nullifiers: decoded.map((d) => U.S(U.positionNullifier(d.position))) }) : [];
    return decoded.map((d, i) => {
      const m = Number(d.position.market);
      const price = m === 0 ? round.p_near : round.p_btc;
      const f = m === 0 ? round.f_near : round.f_btc;
      return { ...d, settled: spent[i], liquidatable: !spent[i] && U.isLiquidatable(d.position, price, f), equity: U.equityMicro(d.position, price, f), liq: U.liqPrice(d.position) };
    });
  }

  async liquidate(position, onStage = () => {}) {
    await this.ensureTokenRegistered();
    await this.sync();
    const round = await this.round();
    onStage('proving');
    const l = U.buildLiquidateInput({ position, tree: this.tree, round });
    const { proof } = await this.prover.prove('liquidate', l.input, onStage);
    onStage('signing');
    const r = await this.tx('liquidate', { round_id: round.id, proof: U.proofToContract(proof), root: l.input.root, pos_nullifier: l.input.posNullifier });
    this.addHistory({ type: 'keeper_liquidation', fee: U.KEEPER_FEE, tx: r.hash });
    return r;
  }
}

async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310_000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export function failureText(f) {
  const s = typeof f === 'string' ? f : JSON.stringify(f);
  const m = s.match(/Smart contract panicked: ([^"\\]+)/) || s.match(/"ExecutionError":"([^"]+)"/);
  return m ? m[1] : s.slice(0, 300);
}
