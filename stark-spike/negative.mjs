// Negative check: a valid proof with a wrong public output must be rejected on-chain.
import fs from 'node:fs';
import { account, call } from '../sdk/node-signer.js';
const acct = await account('umbra-stark.testnet');
const p = JSON.parse(fs.readFileSync('proofs/n1024_96bit.json'));
const r = await call(acct, 'umbra-stark.testnet', 'verify_work', { proof: p.proof, start: p.start, result: (BigInt(p.result) + 1n).toString(), min_bits: 90 }, { gas: 300_000_000_000_000n });
console.log(JSON.stringify({ tx: r.hash, logs: r.logs, value: r.value, failure: r.failure }));
process.exit(0);
