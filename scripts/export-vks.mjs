// Convert snarkjs verification keys into the little-endian byte layout used by NEAR's alt_bn128 host functions.
// Layout: alpha(G1 64) | beta(G2 128) | gamma(G2 128) | delta(G2 128) | nIC u32 LE | IC[i] (G1 64 each)
// G1 = x LE32 | y LE32 ; G2 = x.c0 | x.c1 | y.c0 | y.c1 (each LE32)
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const le = (dec) => { const b = Buffer.alloc(32); let x = BigInt(dec); for (let i = 0; i < 32; i++) { b[i] = Number(x & 0xffn); x >>= 8n; } return b; };
const g1 = (p) => Buffer.concat([le(p[0]), le(p[1])]);
const g2 = (p) => Buffer.concat([le(p[0][0]), le(p[0][1]), le(p[1][0]), le(p[1][1])]);
for (const c of ['deposit', 'withdraw', 'open', 'close', 'liquidate', 'merge']) {
  const vk = JSON.parse(fs.readFileSync(`${ROOT}/circuits/keys/${c}_vk.json`));
  const n = Buffer.alloc(4); n.writeUInt32LE(vk.IC.length);
  const out = Buffer.concat([g1(vk.vk_alpha_1), g2(vk.vk_beta_2), g2(vk.vk_gamma_2), g2(vk.vk_delta_2), n, ...vk.IC.map(g1)]);
  fs.writeFileSync(`${ROOT}/contract/umbra-perp/src/vk/${c}.bin`, out);
  console.log(c, 'nPublic', vk.nPublic, 'bytes', out.length);
}
