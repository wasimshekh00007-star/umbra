export const usd = (micro, dp = 2) => {
  const v = Number(micro) / 1e6;
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
};
export const num = (micro, dp = 2) => (Number(micro) / 1e6).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const price = (microUsd, dp) => (Number(microUsd) / 1e6).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
export const pct = (x, dp = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(dp)}%`;
export const ago = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
export const short = (h) => (h ? `${h.slice(0, 6)}…${h.slice(-4)}` : '');
export const toMicro = (s) => {
  const t = String(s ?? '').trim();
  if (!/^\d*(\.\d{0,6})?$/.test(t) || t === '' || t === '.') return null;
  const [a, b = ''] = t.split('.');
  return BigInt(a || '0') * 1_000_000n + BigInt((b + '000000').slice(0, 6));
};
