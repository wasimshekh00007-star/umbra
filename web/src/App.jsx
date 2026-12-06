import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as U from '@sdk/umbra-core.js';
import { UmbraClient } from '@sdk/umbra-client.js';
import { view } from '@sdk/rpc.js';
import { CONTRACT_ID, TOKEN_ID, EXPLORER_TX } from '@sdk/config.js';
import { getSelector, activeSigner, createBurner, burnerInfo, forgetBurner } from './wallet.js';
import { browserProver } from './prover.js';
import { ticker24h, recentActivity } from './market.js';
import Chart from './Chart.jsx';
import { usd, num, price, pct, ago, short, toMicro } from './fmt.js';

const localStore = { load: (k) => localStorage.getItem(k), save: (k, v) => localStorage.setItem(k, v) };
const MARKETS = U.MARKETS;
const sideName = (s) => (Number(s) === 0 ? 'Long' : 'Short');

function Logo() {
  return (
    <div className="logo">
      <svg viewBox="0 0 64 64" width="26" height="26" aria-hidden>
        <defs><radialGradient id="lg" cx="40%" cy="40%" r="60%"><stop offset="0" stopColor="#c4b5fd" /><stop offset="1" stopColor="#7c3aed" /></radialGradient></defs>
        <circle cx="32" cy="32" r="20" fill="url(#lg)" /><circle cx="38" cy="28" r="18" fill="#07060b" />
        <circle cx="32" cy="32" r="29" fill="none" stroke="#2dd4bf" strokeOpacity=".4" strokeWidth="1.5" />
      </svg>
      <span>UMBRA</span><em>testnet</em>
    </div>
  );
}

function Lock() {
  return <svg className="lock" viewBox="0 0 16 16" width="11" height="11" aria-hidden><path fill="currentColor" d="M4 7V5a4 4 0 1 1 8 0v2h1v8H3V7h1zm2 0h4V5a2 2 0 1 0-4 0v2z" /></svg>;
}

// ------------------------------------------------------------------ proof progress modal
const STAGE_LABEL = {
  download: 'Downloading circuit', witness: 'Generating witness & Groth16 proof (in your browser)', proved: 'Proof ready',
  proving: 'Preparing private inputs', signing: 'Waiting for wallet signature / confirmation',
  'signing post-quantum authorisation': 'Signing SLH-DSA (post-quantum) authorisation', 'registering post-quantum key': 'Registering your post-quantum key',
};
function ProofModal({ op, onClose }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  if (!op) return null;
  return (
    <div className="modal-bg" data-testid="proof-modal">
      <div className="modal proof">
        <h3>{op.title}</h3>
        <ol className="stages">
          {op.stages.map((s, i) => (
            <li key={i} className={i < op.stages.length - 1 || op.done ? 'done' : 'active'}>
              <span className="dot" />{STAGE_LABEL[s.stage] || s.stage}
              {s.stage === 'download' && s.value != null && <b> {s.value}%</b>}
              {s.stage === 'proved' && s.value != null && <b> {(s.value / 1000).toFixed(1)}s</b>}
            </li>
          ))}
        </ol>
        {!op.done && !op.error && <div className="bar"><div style={{ width: `${Math.min(95, ((now - op.start) / 250) % 100)}%` }} /></div>}
        <div className="muted small">Elapsed {((now - op.start) / 1000).toFixed(1)}s · your secrets never leave this device</div>
        {op.error && <div className="err" data-testid="op-error">{op.error}</div>}
        {op.done && <div className="ok" data-testid="op-done">{op.result || 'Done'} {op.tx && <a href={EXPLORER_TX(op.tx)} target="_blank" rel="noreferrer">view tx</a>}</div>}
        {(op.done || op.error) && <button className="btn" onClick={onClose} data-testid="op-close">Close</button>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ amount modal (deposit / withdraw)
function AmountModal({ kind, max, onSubmit, onClose }) {
  const [v, setV] = useState('');
  const m = toMicro(v);
  const bad = m === null || m <= 0n || m > max || (kind === 'deposit' && m < 1_000_000n);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} data-testid={`${kind}-modal`}>
        <h3>{kind === 'deposit' ? 'Deposit tUSDC into the shielded pool' : 'Withdraw tUSDC to your wallet'}</h3>
        <p className="muted small">{kind === 'deposit'
          ? 'The deposit amount is public; once inside, how you use it (size, side, leverage, PnL) is hidden.'
          : 'The withdrawn amount and recipient are public. Requires a zero-knowledge proof plus a post-quantum SLH-DSA signature.'}</p>
        <div className="field">
          <input autoFocus inputMode="decimal" placeholder="0.00" value={v} onChange={(e) => setV(e.target.value)} data-testid="amount-input" />
          <button className="chip" onClick={() => setV(num(max, 6).replace(/,/g, ''))}>MAX</button>
          <span>tUSDC</span>
        </div>
        <div className="muted small">Available: {num(max)} tUSDC</div>
        <div className="row gap">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={bad} onClick={() => onSubmit(m)} data-testid="amount-submit">{kind === 'deposit' ? 'Deposit' : 'Withdraw'}</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ security (backup / restore / PQ)
function SecurityModal({ client, onClose, notify, refresh }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [file, setFile] = useState(null);
  const [rpw, setRpw] = useState('');
  const [pq, setPq] = useState(null);
  useEffect(() => { view(CONTRACT_ID, 'get_pq_key', { account: client.signer.accountId }).then(setPq).catch(() => {}); }, [client]);
  const doExport = async () => {
    const blob = new Blob([await client.exportBackup(pw)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `umbra-backup-${client.signer.accountId}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    notify('Encrypted backup downloaded. Keep it safe: it is the only way to recover your private positions.');
  };
  const doImport = async () => {
    try { await client.importBackup(await file.text(), rpw); notify('Backup restored'); refresh(); onClose(); }
    catch (e) { notify(e.message, 'error'); }
  };
  const burner = burnerInfo();
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()} data-testid="security-modal">
        <h3>Keys & backup</h3>
        <p className="muted small">Your position secrets, note secrets and post-quantum key live only in this browser. If you clear site data without a backup, shielded funds are lost.</p>
        <section>
          <h4>Export encrypted backup</h4>
          <div className="grid2">
            <input type="password" placeholder="Password (min 8 chars)" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="backup-pw" />
            <input type="password" placeholder="Repeat password" value={pw2} onChange={(e) => setPw2(e.target.value)} data-testid="backup-pw2" />
          </div>
          <button className="btn" disabled={pw.length < 8 || pw !== pw2} onClick={doExport} data-testid="backup-export">Download backup (AES-256-GCM, PBKDF2)</button>
        </section>
        <section>
          <h4>Restore from backup</h4>
          <div className="grid2">
            <input type="file" accept="application/json" onChange={(e) => setFile(e.target.files[0])} data-testid="restore-file" />
            <input type="password" placeholder="Backup password" value={rpw} onChange={(e) => setRpw(e.target.value)} data-testid="restore-pw" />
          </div>
          <button className="btn" disabled={!file || !rpw} onClick={doImport} data-testid="restore-btn">Restore</button>
        </section>
        <section>
          <h4>Post-quantum withdrawal guard</h4>
          <p className="small">SLH-DSA-SHA2-128s (FIPS 205) key: <b data-testid="pq-status">{pq ? `registered · ${pq.nonce} authorisations used` : 'not registered yet (registered automatically on your first close/withdraw)'}</b></p>
          <p className="muted small">Guards releases of funds with a hash-based signature. Your NEAR account key (ed25519) and the Groth16 proofs are NOT quantum-safe.</p>
        </section>
        {burner && burner.accountId === client.signer.accountId && (
          <section>
            <h4>Burner account</h4>
            <p className="muted small">This testnet account's private key is stored in this browser. Include it in the backup above (it is part of browser storage, not the Umbra backup), or copy it now:</p>
            <details><summary className="small">Show burner private key</summary><code className="break small">{burner.secretKey}</code></details>
          </section>
        )}
        <div className="row"><button className="btn ghost" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ main app
export default function App() {
  const [signer, setSigner] = useState(null);
  const [client, setClient] = useState(null);
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const [mkt, setMkt] = useState(0);
  const [round, setRound] = useState(null);
  const [config, setConfig] = useState(null);
  const [vault, setVault] = useState(null);
  const [stats, setStats] = useState(null);
  const [tick, setTick] = useState({});
  const [activity, setActivity] = useState(null);
  const [walletBal, setWalletBal] = useState(null);
  const [claimable, setClaimable] = useState(0n);
  const [op, setOp] = useState(null);
  const [modal, setModal] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [page, setPage] = useState(location.hash === '#keeper' ? 'keeper' : 'trade');
  const [menu, setMenu] = useState(false);
  const [mobileTab, setMobileTab] = useState('chart');

  const notify = useCallback((msg, kind = 'info', tx) => {
    const id = Math.random();
    setToasts((t) => [...t, { id, msg, kind, tx }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 9000 : 6000);
  }, []);

  // signer lifecycle
  const refreshSigner = useCallback(async () => {
    const s = await activeSigner(localStorage.getItem('umbra:useBurner') === '1');
    setSigner(s);
    setClient(s ? new UmbraClient({ signer: s, prover: browserProver, store: localStore }) : null);
  }, []);
  useEffect(() => {
    let sub;
    getSelector().then(({ selector }) => {
      sub = selector.store.observable.subscribe(() => refreshSigner());
      refreshSigner();
    }).catch((e) => { console.warn('wallet selector unavailable', e); refreshSigner(); });
    return () => sub?.unsubscribe();
  }, [refreshSigner]);

  // public data polling
  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const [r, c, v, s] = await Promise.all([view(CONTRACT_ID, 'get_latest_round'), view(CONTRACT_ID, 'get_config'), view(CONTRACT_ID, 'get_vault'), view(CONTRACT_ID, 'get_stats')]);
        if (stop) return;
        setRound(r ? { ...r, p_near: BigInt(r.p_near), p_btc: BigInt(r.p_btc), f_near: BigInt(r.f_near), f_btc: BigInt(r.f_btc) } : null);
        setConfig(c); setVault(BigInt(v)); setStats(s);
      } catch (e) { console.warn('rpc', e.message); }
    };
    load();
    const t = setInterval(load, 5000);
    return () => { stop = true; clearInterval(t); };
  }, []);
  useEffect(() => {
    const load = () => Promise.all(MARKETS.map((m) => ticker24h(m.binance).catch(() => null))).then((a) => setTick({ 0: a[0], 1: a[1] }));
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const load = () => recentActivity().then(setActivity).catch(() => setActivity([]));
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, []);

  // private data sync
  const syncPrivate = useCallback(async () => {
    if (!client) return;
    try {
      await client.sync();
      setWalletBal(await client.tokenBalance().catch(() => 0n));
      setClaimable(BigInt(await view(CONTRACT_ID, 'get_claimable', { account: client.signer.accountId })));
      bump();
    } catch (e) { console.warn('sync', e.message); }
  }, [client, bump]);
  useEffect(() => {
    if (!client) return;
    syncPrivate();
    browserProver.prefetch('open');
    const t = setInterval(syncPrivate, 15000);
    return () => clearInterval(t);
  }, [client, syncPrivate]);

  // run an operation with progress UI
  const run = useCallback(async (title, fn, okText) => {
    const o = { title, start: Date.now(), stages: [{ stage: 'proving' }] };
    setOp({ ...o });
    const onStage = (stage, value) => {
      const last = o.stages[o.stages.length - 1];
      if (last && last.stage === stage) last.value = value; else o.stages.push({ stage, value });
      setOp({ ...o });
    };
    try {
      const r = await fn(onStage);
      o.done = true; o.tx = r?.hash; o.result = typeof okText === 'function' ? okText(r) : okText;
      setOp({ ...o });
      notify(o.result, 'ok', r?.hash);
    } catch (e) {
      console.warn(title, e);
      o.error = e.message || String(e);
      setOp({ ...o });
    } finally {
      await syncPrivate();
    }
  }, [notify, syncPrivate]);

  const m = MARKETS[mkt];
  const markMicro = round ? (mkt === 0 ? round.p_near : round.p_btc) : null;
  const fNow = round ? (mkt === 0 ? round.f_near : round.f_btc) : null;
  const roundAge = round ? Date.now() - round.ts_ms : null;
  const stale = roundAge != null && roundAge > 100_000;
  const fundingRate = config ? config.funding_rate_ppb_per_hour[mkt] / 1e7 : 0; // % per hour

  const positions = client ? client.state.positions.filter((p) => ['open', 'pending', 'closing'].includes(p.status)) : [];
  const shielded = client ? client.shieldedBalance() : 0n;

  const chartLines = useMemo(() => positions.filter((p) => Number(p.market) === mkt && p.status === 'open').flatMap((p) => [
    { price: Number(p.entry) / 1e6, color: '#a78bfa', title: `${sideName(p.side)} entry` },
    { price: Number(U.liqPrice(p)) / 1e6, color: '#f43f5e', title: 'liq' },
  ]), [positions.map((p) => p.commitment + p.status).join(), mkt]); // eslint-disable-line

  const connectWallet = async () => {
    setMenu(false);
    localStorage.setItem('umbra:useBurner', '0');
    const { modal } = await getSelector();
    modal.show();
  };
  const connectBurner = async () => {
    setMenu(false);
    try {
      if (!burnerInfo()) {
        setOp({ title: 'Creating a free testnet account', start: Date.now(), stages: [{ stage: 'Asking the NEAR testnet faucet for a new funded account' }] });
        const id = await createBurner();
        setOp({ title: 'Creating a free testnet account', start: Date.now(), stages: [{ stage: 'Account ready' }], done: true, result: `Created ${id}` });
      }
      localStorage.setItem('umbra:useBurner', '1');
      await refreshSigner();
    } catch (e) { setOp((o) => ({ ...(o || { title: 'Burner', start: Date.now(), stages: [] }), error: e.message })); }
  };
  const disconnect = async () => {
    setMenu(false);
    if (signer?.kind === 'burner') localStorage.setItem('umbra:useBurner', '0');
    else await signer?.signOut?.();
    await refreshSigner();
  };

  return (
    <div className="app">
      <header className="top">
        <Logo />
        <nav className="nav">
          <button className={page === 'trade' ? 'on' : ''} onClick={() => { setPage('trade'); location.hash = ''; }}>Trade</button>
          <button className={page === 'keeper' ? 'on' : ''} onClick={() => { setPage('keeper'); location.hash = 'keeper'; }} data-testid="nav-keeper">Keeper</button>
          <a href="https://github.com/wasimshekh00007-star/umbra#readme" target="_blank" rel="noreferrer">Docs</a>
        </nav>
        <div className="spacer" />
        {client && <button className="btn ghost sm" onClick={() => setModal('security')} data-testid="open-security">Keys & backup</button>}
        <div className="wallet">
          {signer ? (
            <button className="btn acct" onClick={() => setMenu(!menu)} data-testid="account-btn"><span className="live" />{short(signer.accountId.replace('.testnet', '')) || signer.accountId}</button>
          ) : (
            <button className="btn primary" onClick={() => setMenu(!menu)} data-testid="connect-btn">Connect</button>
          )}
          {menu && (
            <div className="menu" data-testid="connect-menu">
              {signer ? (
                <>
                  <div className="muted small pad">{signer.accountId} · {signer.kind === 'burner' ? 'burner' : 'wallet'}</div>
                  <button onClick={disconnect} data-testid="disconnect">Disconnect</button>
                </>
              ) : (
                <>
                  <button onClick={connectWallet} data-testid="connect-wallet">NEAR wallet <span className="muted small">MyNearWallet · Meteor</span></button>
                  <button onClick={connectBurner} data-testid="connect-burner">One-click burner account <span className="muted small">free testnet account, key kept in this browser</span></button>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      <div className="banner small">Testnet only · unaudited · test tokens have no value. Mark price comes from a permissioned relayer (median of Binance, Coinbase, Kraken).</div>

      {page === 'keeper' ? (
        <KeeperPage stats={stats} vault={vault} round={round} config={config} activity={activity} />
      ) : (
        <>
          <div className="mbar">
            <div className="mselect">
              {MARKETS.map((x) => <button key={x.id} className={x.id === mkt ? 'on' : ''} onClick={() => setMkt(x.id)} data-testid={`market-${x.base}`}>{x.symbol}</button>)}
            </div>
            <Stat label="Mark (oracle)" value={markMicro ? price(markMicro, m.decimals) : '—'} big testid="mark" />
            <Stat label="Oracle round" value={round ? `#${round.id} · ${ago(round.ts_ms)}` : '—'} warn={stale} />
            <Stat label="24h change" value={tick[mkt] ? pct(tick[mkt].change) : '—'} color={tick[mkt] ? (tick[mkt].change >= 0 ? 'up' : 'down') : ''} />
            <Stat label="Funding / 1h" value={config ? `${fundingRate >= 0 ? '+' : ''}${fundingRate.toFixed(4)}%` : '—'} hint="Positive: longs pay shorts" />
            <Stat label="Open interest" value={<span><Lock /> shielded</span>} hint="Position sizes are private, so open interest is not observable" />
            <Stat label="Vault liquidity" value={vault != null ? usd(vault, 0) : '—'} />
          </div>
          {stale && <div className="banner warn small">The oracle price is stale ({Math.round(roundAge / 1000)}s). Trading is paused by the contract until the relayer pushes a fresh price.</div>}

          <div className="mtabs">
            {['chart', 'book', 'trade'].map((t) => <button key={t} className={mobileTab === t ? 'on' : ''} onClick={() => setMobileTab(t)}>{t === 'chart' ? 'Chart' : t === 'book' ? 'Book & trades' : 'Trade'}</button>)}
          </div>

          <main className="grid">
            <section className={`panel chart-panel ${mobileTab === 'chart' ? 'm-on' : ''}`}>
              <Chart symbol={m.binance} decimals={m.decimals} mark={markMicro ? Number(markMicro) / 1e6 : null} lines={chartLines} />
            </section>
            <section className={`panel side-panel ${mobileTab === 'book' ? 'm-on' : ''}`}>
              <BookPanel markMicro={markMicro} m={m} vault={vault} round={round} />
              <TradesPanel activity={activity} />
            </section>
            <section className={`panel order-panel ${mobileTab === 'trade' ? 'm-on' : ''}`}>
              <OrderPanel client={client} market={mkt} m={m} round={round} stale={stale} shielded={shielded} walletBal={walletBal} run={run}
                onConnect={() => setMenu(true)} onDeposit={() => setModal('deposit')} onWithdraw={() => setModal('withdraw')} />
            </section>
            <section className="panel bottom-panel">
              <BottomTabs client={client} round={round} positions={positions} shielded={shielded} walletBal={walletBal} claimable={claimable} config={config} run={run}
                onDeposit={() => setModal('deposit')} onWithdraw={() => setModal('withdraw')} />
            </section>
          </main>
        </>
      )}

      {modal === 'deposit' && client && <AmountModal kind="deposit" max={walletBal || 0n} onClose={() => setModal(null)}
        onSubmit={(a) => { setModal(null); run('Shielded deposit', (s) => client.deposit(a, s), `Deposited ${num(a)} tUSDC into the shielded pool`); }} />}
      {modal === 'withdraw' && client && <AmountModal kind="withdraw" max={shielded} onClose={() => setModal(null)}
        onSubmit={(a) => { setModal(null); run('Withdraw with post-quantum authorisation', (s) => client.withdraw(a, s), `Withdrew ${num(a)} tUSDC to ${client.signer.accountId}`); }} />}
      {modal === 'security' && client && <SecurityModal client={client} onClose={() => setModal(null)} notify={notify} refresh={syncPrivate} />}
      <ProofModal op={op} onClose={() => setOp(null)} />
      <div className="toasts">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.msg} {t.tx && <a href={EXPLORER_TX(t.tx)} target="_blank" rel="noreferrer">tx</a>}</div>)}
      </div>
    </div>
  );
}

function Stat({ label, value, big, warn, color, hint, testid }) {
  return (
    <div className={`stat ${warn ? 'warn' : ''}`} title={hint || ''}>
      <span className="muted">{label}</span>
      <b className={`${big ? 'big' : ''} ${color || ''}`} data-testid={testid}>{value}</b>
    </div>
  );
}

function BookPanel({ markMicro, m, vault, round }) {
  return (
    <div className="book" data-testid="book">
      <div className="ph"><h4>Order book</h4><span className="tag"><Lock /> private</span></div>
      <p className="muted small">Umbra has no public order book. Orders are zero-knowledge proofs filled against the vault at the oracle mark, so there is no resting depth to show.</p>
      <div className="ladder">
        {[...Array(4)].map((_, i) => <div key={`a${i}`} className="lvl ask"><span>•••</span><span className="muted">private</span></div>)}
        <div className="lvl mid"><span>{markMicro ? price(markMicro, m.decimals) : '—'}</span><span className="muted">mark · spread 0</span></div>
        {[...Array(4)].map((_, i) => <div key={`b${i}`} className="lvl bid"><span>•••</span><span className="muted">private</span></div>)}
      </div>
      <dl className="kv small">
        <dt>Fill price</dt><dd>oracle mark (round {round?.id ?? '—'})</dd>
        <dt>Vault liquidity</dt><dd>{vault != null ? usd(vault, 0) : '—'}</dd>
        <dt>Max position</dt><dd>$100,000 notional</dd>
        <dt>Fees</dt><dd>0.05% open · 0.05% close</dd>
      </dl>
    </div>
  );
}

function TradesPanel({ activity }) {
  return (
    <div className="trades" data-testid="trades">
      <div className="ph"><h4>Public activity</h4><span className="muted small">real on-chain txs · amounts hidden</span></div>
      <div className="tlist">
        {activity === null && <div className="muted small pad">Loading…</div>}
        {activity && activity.length === 0 && <div className="muted small pad">No recent activity (or the explorer API is unavailable).</div>}
        {activity && activity.map((a) => (
          <a key={a.hash} className="trow" href={EXPLORER_TX(a.hash)} target="_blank" rel="noreferrer">
            <span className={a.method === 'liquidate' ? 'down' : a.method === 'open_position' ? 'acc' : ''}>{a.label}</span>
            <span className="muted"><Lock /> size</span>
            <span className="muted">{ago(a.ts)}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function OrderPanel({ client, market, m, round, stale, shielded, walletBal, run, onConnect, onDeposit, onWithdraw }) {
  const [side, setSide] = useState(0);
  const [tab, setTab] = useState('market');
  const [lev, setLev] = useState(10);
  const [margin, setMargin] = useState('');
  const mm = toMicro(margin);
  const q = useMemo(() => {
    if (!round || !mm || mm <= 0n || !client) return null;
    return client.quote({ market, side, leverage: lev, marginMicro: mm, round });
  }, [round, mm, lev, side, market, client]);
  const need = q ? mm + q.fee : 0n;
  let reason = '';
  if (!client) reason = 'connect';
  else if (stale || !round) reason = 'Oracle stale';
  else if (!mm) reason = 'Enter margin';
  else if (mm < U.MIN_MARGIN) reason = 'Min margin 5 tUSDC';
  else if (q && q.size * q.price > U.MAX_NOTIONAL_SCALED) reason = 'Max $100k notional';
  else if (need > shielded) reason = 'Insufficient shielded balance';
  const submit = () => run(`Open ${lev}x ${side === 0 ? 'long' : 'short'} ${m.symbol}`, (s) => client.open({ market, side, leverage: lev, marginMicro: mm }, s),
    (r) => `Opened private ${side === 0 ? 'long' : 'short'} ${num(r.position.size, 4)} ${m.base} @ ${price(r.position.entry, m.decimals)}`);
  return (
    <div className="order" data-testid="order-panel">
      <div className="seg">
        <button className={side === 0 ? 'long on' : 'long'} onClick={() => setSide(0)} data-testid="side-long">Long</button>
        <button className={side === 1 ? 'short on' : 'short'} onClick={() => setSide(1)} data-testid="side-short">Short</button>
      </div>
      <div className="tabs">
        <button className={tab === 'market' ? 'on' : ''} onClick={() => setTab('market')}>Market</button>
        <button className={tab === 'limit' ? 'on' : ''} onClick={() => setTab('limit')} data-testid="tab-limit">Limit <span className="soon">soon</span></button>
      </div>
      {tab === 'limit' ? (
        <div className="soon-box" data-testid="limit-soon">
          <b>Limit orders are coming soon.</b>
          <p className="muted small">Private limit orders need an on-chain encrypted order book or a trigger keeper that cannot see order details. The current contract only supports market orders at the oracle mark, so Umbra does not offer fake limit orders.</p>
        </div>
      ) : (
        <>
          <div className="lbl"><span className="muted">Available (shielded)</span><b data-testid="avail">{num(shielded)} tUSDC</b></div>
          <div className="field">
            <input inputMode="decimal" placeholder="Margin" value={margin} onChange={(e) => setMargin(e.target.value)} data-testid="margin-input" />
            <span>tUSDC</span>
          </div>
          <div className="lev">
            <div className="lbl"><span className="muted">Leverage</span><b data-testid="lev-value">{lev}x</b></div>
            <input type="range" min="1" max="20" step="1" value={lev} onChange={(e) => setLev(Number(e.target.value))} data-testid="lev-slider" />
            <div className="ticks">{[1, 5, 10, 15, 20].map((x) => <button key={x} onClick={() => setLev(x)}>{x}x</button>)}</div>
          </div>
          <dl className="kv">
            <dt>Size</dt><dd data-testid="q-size">{q ? `${num(q.size, 4)} ${m.base}` : '—'}</dd>
            <dt>Notional</dt><dd>{q ? usd(q.notional) : '—'}</dd>
            <dt>Entry (mark)</dt><dd>{q ? price(q.price, m.decimals) : '—'}</dd>
            <dt>Liquidation price</dt><dd className="down" data-testid="q-liq">{q ? price(q.liq, m.decimals) : '—'}</dd>
            <dt>Open fee (0.05%)</dt><dd>{q ? usd(q.fee, 4) : '—'}</dd>
            <dt>Maintenance margin</dt><dd>2.5%</dd>
          </dl>
          {reason === 'connect' ? (
            <button className="btn primary block" onClick={onConnect}>Connect to trade</button>
          ) : (
            <button className={`btn block ${side === 0 ? 'long' : 'short'}`} disabled={!!reason} onClick={submit} data-testid="submit-order">
              {reason || `${side === 0 ? 'Open Long' : 'Open Short'} · private`}
            </button>
          )}
          <p className="muted small center"><Lock /> Size, side, leverage and margin are proven in zero knowledge in your browser and never published.</p>
        </>
      )}
      {client && (
        <div className="acct-box">
          <div className="lbl"><span className="muted">Wallet tUSDC</span><b data-testid="wallet-bal">{walletBal != null ? num(walletBal) : '—'}</b></div>
          <div className="lbl"><span className="muted">Shielded balance</span><b>{num(shielded)}</b></div>
          <div className="row gap">
            <FaucetButton client={client} run={run} />
            <button className="btn sm" onClick={onDeposit} data-testid="deposit-btn">Deposit</button>
            <button className="btn sm" onClick={onWithdraw} data-testid="withdraw-btn" disabled={shielded === 0n}>Withdraw</button>
          </div>
        </div>
      )}
    </div>
  );
}

function FaucetButton({ client, run }) {
  const [at, setAt] = useState(0);
  useEffect(() => { view(TOKEN_ID, 'faucet_available_at', { account_id: client.signer.accountId }).then(setAt).catch(() => {}); }, [client]);
  const wait = at > Date.now();
  return (
    <button className="btn sm" disabled={wait} title={wait ? `available ${new Date(at).toLocaleTimeString()}` : ''} data-testid="faucet-btn"
      onClick={() => run('Testnet faucet', async () => { const r = await client.faucet(); setAt(Date.now() + 3_600_000); return r; }, 'Received 1,000 tUSDC from the faucet')}>
      {wait ? 'Faucet (cooldown)' : 'Faucet 1,000'}
    </button>
  );
}

function BottomTabs({ client, round, positions, shielded, walletBal, claimable, config, run, onDeposit, onWithdraw }) {
  const [tab, setTab] = useState('positions');
  const history = client ? client.state.history : [];
  const notes = client ? client.spendableNotes() : [];
  const tabs = [['positions', `Positions${positions.length ? ` (${positions.length})` : ''}`], ['orders', 'Open orders'], ['history', 'Trade history'], ['funding', 'Funding'], ['balances', 'Balances']];
  const pr = (p) => (round ? (Number(p.market) === 0 ? round.p_near : round.p_btc) : null);
  const fi = (p) => (round ? (Number(p.market) === 0 ? round.f_near : round.f_btc) : null);
  return (
    <div className="bottom">
      <div className="btabs">
        {tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)} data-testid={`tab-${k}`}>{l}</button>)}
        <span className="spacer" /><span className="tag"><Lock /> decrypted locally</span>
      </div>
      <div className="btable">
        {!client && <div className="empty">Connect a wallet to see your private positions. They are stored only in your browser.</div>}
        {client && tab === 'positions' && (
          positions.length === 0 ? <div className="empty">No open positions</div> : (
            <table data-testid="positions-table">
              <thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Liq.</th><th>Margin</th><th>uPnL (ROE)</th><th>Funding</th><th /></tr></thead>
              <tbody>
                {positions.map((p) => {
                  const mk = MARKETS[Number(p.market)];
                  const P = pr(p), F = fi(p);
                  const pnl = P ? U.unrealizedPnlMicro(p, P, F) : 0n;
                  const roe = Number(pnl) / Number(p.margin) * 100;
                  const fund = F ? Number(BigInt(p.size) * (BigInt(F) - BigInt(p.fEntry))) / 1e12 * (Number(p.side) === 0 ? -1 : 1) : 0;
                  return (
                    <tr key={String(p.commitment)} data-testid="position-row">
                      <td>{mk.symbol} <span className="muted">{p.leverage}x</span></td>
                      <td className={Number(p.side) === 0 ? 'up' : 'down'}>{sideName(p.side)}</td>
                      <td>{num(p.size, 4)} {mk.base}</td>
                      <td>{price(p.entry, mk.decimals)}</td>
                      <td>{P ? price(P, mk.decimals) : '—'}</td>
                      <td className="down">{price(U.liqPrice(p), mk.decimals)}</td>
                      <td>{usd(p.margin)}</td>
                      <td className={pnl >= 0n ? 'up' : 'down'} data-testid="pos-pnl">{usd(pnl)} ({pct(roe)})</td>
                      <td className={fund >= 0 ? 'up' : 'down'}>{fund >= 0 ? '+' : '-'}${Math.abs(fund).toFixed(4)}</td>
                      <td>{p.status === 'open'
                        ? <button className="btn sm" data-testid="close-btn" onClick={() => run(`Close ${mk.symbol} ${sideName(p.side).toLowerCase()}`, (s) => client.close(p, s), (r) => `Closed; ${num(r.payout)} tUSDC returned to your shielded balance`)}>Close</button>
                        : <span className="muted">{p.status}…</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        )}
        {client && tab === 'orders' && <div className="empty">No open orders. Umbra v1 executes market orders only; private limit orders are coming soon.</div>}
        {client && tab === 'history' && (
          history.length === 0 ? <div className="empty">No history yet</div> : (
            <table data-testid="history-table">
              <thead><tr><th>Time</th><th>Action</th><th>Details</th><th>Tx</th></tr></thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={i}>
                    <td className="muted">{new Date(h.ts).toLocaleString()}</td>
                    <td>{h.type.replace('_', ' ')}</td>
                    <td>{histDetail(h)}</td>
                    <td>{h.tx ? <a href={EXPLORER_TX(h.tx)} target="_blank" rel="noreferrer">{short(h.tx)}</a> : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
        {client && tab === 'funding' && (
          <table>
            <thead><tr><th>Market</th><th>Rate / 1h</th><th>Annualised</th><th>Index</th><th>Direction</th></tr></thead>
            <tbody>
              {MARKETS.map((mk) => {
                const r = config ? config.funding_rate_ppb_per_hour[mk.id] / 1e7 : 0;
                return (
                  <tr key={mk.id}><td>{mk.symbol}</td><td>{r.toFixed(4)}%</td><td>{(r * 24 * 365).toFixed(2)}%</td>
                    <td className="muted">{round ? String(mk.id === 0 ? round.f_near : round.f_btc) : '—'}</td>
                    <td>{r > 0 ? 'longs pay shorts' : r < 0 ? 'shorts pay longs' : 'none'}</td></tr>
                );
              })}
            </tbody>
          </table>
        )}
        {client && tab === 'balances' && (
          <div className="balances">
            <table>
              <thead><tr><th>Asset</th><th>Wallet</th><th>Shielded</th><th>Notes</th><th>Claimable</th></tr></thead>
              <tbody><tr><td>tUSDC</td><td>{walletBal != null ? num(walletBal) : '—'}</td><td data-testid="shielded-bal">{num(shielded)}</td><td>{notes.length}</td><td>{num(claimable)}</td></tr></tbody>
            </table>
            <div className="row gap">
              <button className="btn sm" onClick={onDeposit}>Deposit</button>
              <button className="btn sm" onClick={onWithdraw} disabled={shielded === 0n}>Withdraw</button>
              {notes.length > 1 && <button className="btn sm" onClick={() => { const s = [...notes].sort((a, b) => (a.amount < b.amount ? 1 : -1)); run('Merge shielded notes', (st) => client.merge(s[0], s[1], st), 'Notes merged'); }}>Merge notes</button>}
              {claimable > 0n && <button className="btn sm" onClick={() => run('Claim', () => client.tx('claim', {}, { gas: 50n }), 'Claimed')}>Claim</button>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function histDetail(h) {
  const mk = h.market != null ? MARKETS[h.market] : null;
  switch (h.type) {
    case 'deposit': case 'withdraw': case 'merge': case 'faucet': return `${num(h.amount)} tUSDC`;
    case 'open': return `${sideName(h.side)} ${num(h.size, 4)} ${mk.base} @ ${price(h.entry, mk.decimals)} · ${h.leverage}x · margin ${usd(h.margin)}`;
    case 'close': return `${sideName(h.side)} ${num(h.size, 4)} ${mk.base} ${price(h.entry, mk.decimals)} → ${price(h.exit, mk.decimals)} · PnL ${usd(h.pnl)}`;
    case 'liquidated': return `${sideName(h.side)} ${num(h.size, 4)} ${mk.base} @ ${price(h.entry, mk.decimals)} was liquidated`;
    case 'keeper_liquidation': return `earned ${usd(h.fee)} keeper fee`;
    default: return '';
  }
}

function KeeperPage({ stats, vault, round, config, activity }) {
  const liqs = (activity || []).filter((a) => a.method === 'liquidate');
  return (
    <main className="keeper" data-testid="keeper-page">
      <section className="panel pad">
        <h2>Liquidation keeper</h2>
        <p className="muted">Every position carries a hint encrypted (inside the zero-knowledge proof) to the keeper key. The keeper decrypts hints, watches the oracle and submits a liquidation proof when equity falls below the 2.5% maintenance margin. The proof shows the position is underwater without revealing it on-chain, and the keeper cannot touch the owner's funds; it earns a flat 0.5 tUSDC fee.</p>
        <p className="muted">On testnet the keeper key is private and held by the Umbra operator, who runs the keeper bot. Anyone holding that key can see position details, so this page shows public statistics only.</p>
      </section>
      <section className="kstats">
        <Stat label="Positions opened" value={stats ? stats.opens : '—'} />
        <Stat label="Closed by owners" value={stats ? stats.closes : '—'} />
        <Stat label="Liquidations" value={stats ? stats.liquidations : '—'} testid="stat-liqs" />
        <Stat label="Keeper fees paid" value={stats ? usd(stats.keeper_fees_paid) : '—'} />
        <Stat label="Vault (counterparty + insurance)" value={vault != null ? usd(vault, 0) : '—'} />
        <Stat label="Shielded deposits / withdrawals" value={stats ? `${usd(stats.total_deposited, 0)} / ${usd(stats.total_withdrawn, 0)}` : '—'} />
        <Stat label="Oracle round" value={round ? `#${round.id} · ${ago(round.ts_ms)}` : '—'} />
        <Stat label="Keeper fee" value={config ? usd(config.keeper_fee) : '—'} />
      </section>
      <section className="panel pad">
        <h4>Recent liquidations</h4>
        {liqs.length === 0 ? <p className="muted small">None in the latest activity window.</p> : liqs.map((a) => (
          <div key={a.hash} className="trow"><span className="down">Liquidation</span><a href={EXPLORER_TX(a.hash)} target="_blank" rel="noreferrer">{short(a.hash)}</a><span className="muted">{ago(a.ts)}</span></div>
        ))}
      </section>
    </main>
  );
}
