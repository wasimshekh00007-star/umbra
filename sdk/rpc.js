// Minimal JSON-RPC view client with endpoint fallback (browser + node).
import { RPC_URLS } from './config.js';

let rpcIndex = 0;
export async function rpc(method, params) {
  let lastErr;
  for (let i = 0; i < RPC_URLS.length; i++) {
    const url = RPC_URLS[(rpcIndex + i) % RPC_URLS.length];
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'umbra', method, params }) });
      if (!r.ok) throw new Error(`RPC ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(j.error.data || j.error.message || JSON.stringify(j.error));
      rpcIndex = (rpcIndex + i) % RPC_URLS.length;
      return j.result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export async function view(contractId, method, args = {}) {
  const b64 = typeof Buffer !== 'undefined' ? Buffer.from(JSON.stringify(args)).toString('base64') : btoa(JSON.stringify(args));
  const res = await rpc('query', { request_type: 'call_function', finality: 'optimistic', account_id: contractId, method_name: method, args_base64: b64 });
  if (res.error) throw new Error(res.error);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(res.result)));
}

export async function viewAccount(accountId) {
  return rpc('query', { request_type: 'view_account', finality: 'final', account_id: accountId });
}

export async function txStatus(hash, sender) {
  return rpc('EXPERIMENTAL_tx_status', { tx_hash: hash, sender_account_id: sender, wait_until: 'EXECUTED' });
}
