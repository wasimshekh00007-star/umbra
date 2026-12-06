// Reference spot prices from public exchange APIs (median of available sources). Used by the relayer
// to push on-chain mark prices, and by the UI for the chart. Never trusted on-chain by itself.
const SOURCES = {
  NEAR: [
    async () => Number((await (await fetch('https://api.binance.com/api/v3/ticker/price?symbol=NEARUSDT')).json()).price),
    async () => Number((await (await fetch('https://api.coinbase.com/v2/prices/NEAR-USD/spot')).json()).data.amount),
    async () => Number(Object.values((await (await fetch('https://api.kraken.com/0/public/Ticker?pair=NEARUSD')).json()).result)[0].c[0]),
  ],
  BTC: [
    async () => Number((await (await fetch('https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT')).json()).price),
    async () => Number((await (await fetch('https://api.coinbase.com/v2/prices/BTC-USD/spot')).json()).data.amount),
    async () => Number(Object.values((await (await fetch('https://api.kraken.com/0/public/Ticker?pair=XBTUSD')).json()).result)[0].c[0]),
  ],
};
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
export async function referencePrice(asset) {
  const vals = (await Promise.allSettled(SOURCES[asset].map((f) => f()))).filter((r) => r.status === 'fulfilled' && r.value > 0 && Number.isFinite(r.value)).map((r) => r.value);
  if (vals.length < 2) throw new Error(`not enough price sources for ${asset} (${vals.length})`);
  return { price: median(vals), sources: vals.length };
}
