// Public reference market data for the chart (Binance with Coinbase fallback) and Umbra's public on-chain activity.
import { CONTRACT_ID } from '@sdk/config.js';

const COINBASE = { NEARUSDT: 'NEAR-USD', BTCUSDT: 'BTC-USD' };
const CB_GRAN = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 21600, '1d': 86400 };

export async function klines(symbol, interval) {
  try {
    const r = await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=400`);
    if (!r.ok) throw new Error();
    const j = await r.json();
    return { source: 'Binance spot', data: j.map((k) => ({ time: k[0] / 1000, open: +k[1], high: +k[2], low: +k[3], close: +k[4], value: +k[5] })) };
  } catch {
    const r = await fetch(`https://api.exchange.coinbase.com/products/${COINBASE[symbol]}/candles?granularity=${CB_GRAN[interval] || 900}`);
    const j = await r.json();
    return { source: 'Coinbase spot', data: j.map((k) => ({ time: k[0], low: k[1], high: k[2], open: k[3], close: k[4], value: k[5] })).reverse() };
  }
}

export async function ticker24h(symbol) {
  try {
    const r = await fetch(`https://api.binance.com/api/v3/ticker/24hr?symbol=${symbol}`);
    if (!r.ok) throw new Error();
    const j = await r.json();
    return { change: +j.priceChangePercent, high: +j.highPrice, low: +j.lowPrice, volume: +j.quoteVolume };
  } catch {
    const r = await fetch(`https://api.exchange.coinbase.com/products/${COINBASE[symbol]}/stats`);
    const j = await r.json();
    return { change: ((+j.last - +j.open) / +j.open) * 100, high: +j.high, low: +j.low, volume: +j.volume * +j.last };
  }
}

const LABEL = { open_position: 'Shielded open', close_position: 'Shielded close', liquidate: 'Liquidation', withdraw: 'Withdrawal', merge_notes: 'Note merge', register_pq_key: 'PQ key registered', rotate_pq_key: 'PQ key rotated' };
/** Recent public Umbra transactions (method + time only; amounts are hidden by design). */
export async function recentActivity() {
  const r = await fetch(`https://api-testnet.nearblocks.io/v1/account/${CONTRACT_ID}/txns-only?per_page=25`);
  if (!r.ok) throw new Error('activity feed unavailable');
  const j = await r.json();
  return (j.txns || [])
    .map((t) => ({ hash: t.transaction_hash, method: t.actions?.[0]?.method, ts: Number(BigInt(t.block_timestamp) / 1_000_000n), ok: t.outcomes?.status !== false }))
    .filter((t) => LABEL[t.method])
    .map((t) => ({ ...t, label: LABEL[t.method] }));
}
