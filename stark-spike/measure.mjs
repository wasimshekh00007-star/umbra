// Calls the deployed STARK verifier with each proof and records gas (real testnet txs).
import fs from 'node:fs';
import { account, call } from '../sdk/node-signer.js';
const acct = await account('umbra-stark.testnet');
const out = [];
for (const f of fs.readdirSync('proofs').sort().filter((f) => !process.argv[2] || f.includes(process.argv[2]))) {
  const p = JSON.parse(fs.readFileSync(`proofs/${f}`));
  const r = await call(acct, 'umbra-stark.testnet', p.wide ? 'verify_wide' : 'verify_work', { proof: p.proof, start: p.start, result: p.result, min_bits: 90 }, { gas: 300_000_000_000_000n });
  const log = r.logs.find((l) => l.includes('stark verify')) || '';
  const fail = r.failure ? JSON.stringify(r.failure).slice(0, 200) : '';
  const row = { proof: f.replace('.json', ''), steps: p.steps, security_bits: p.security_bits, proof_bytes: p.proof_bytes, tx: r.hash, total_tgas: +(r.gasBurnt / 1e12).toFixed(1), log, failure: fail };
  out.push(row);
  console.log(JSON.stringify(row));
}
fs.writeFileSync('results.json', JSON.stringify(out, null, 1));
process.exit(0);
