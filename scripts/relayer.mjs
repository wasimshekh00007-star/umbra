// Umbra price relayer: pushes the median of Binance/Coinbase/Kraken spot prices on-chain every INTERVAL seconds.
// TESTNET: this is a trusted, permissioned oracle (see README "Oracle").
import { account, call } from '../sdk/node-signer.js';
import { referencePrice } from '../sdk/prices.js';
import { CONTRACT_ID } from '../sdk/config.js';

const RELAYER = process.env.RELAYER || 'umbra-relayer.testnet';
const INTERVAL = Number(process.env.INTERVAL || 40);
const ONCE = process.argv.includes('--once');
const acct = await account(RELAYER);
async function tick() {
  try {
    const [n, b] = await Promise.all([referencePrice('NEAR'), referencePrice('BTC')]);
    const pNear = Math.round(n.price * 1e6), pBtc = Math.round(b.price * 1e6);
    const r = await call(acct, CONTRACT_ID, 'push_prices', { p_near: pNear, p_btc: pBtc }, { gas: 30_000_000_000_000n });
    console.log(new Date().toISOString(), r.failure ? 'FAIL ' + JSON.stringify(r.failure) : `round ${r.result?.id} NEAR ${n.price} BTC ${b.price} gas ${(r.gasBurnt / 1e12).toFixed(2)}T tx ${r.hash}`);
  } catch (e) {
    console.log(new Date().toISOString(), 'error', e.message);
  }
}
await tick();
if (!ONCE) setInterval(tick, INTERVAL * 1000);
