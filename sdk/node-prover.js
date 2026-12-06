import fs from 'node:fs';
import * as snarkjs from 'snarkjs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
export const nodeProver = {
  async prove(circuit, input, onStage = () => {}) {
    onStage('proving');
    const t = Date.now();
    const r = await snarkjs.groth16.fullProve(input, `${ROOT}/web/public/zk/${circuit}.wasm`, `${ROOT}/web/public/zk/${circuit}.zkey`);
    r.ms = Date.now() - t;
    return r;
  },
};
export function fileStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  return {
    load: (k) => read()[k] ?? null,
    save: (k, v) => { const o = read(); o[k] = v; fs.writeFileSync(file, JSON.stringify(o)); },
  };
}
export function memStore() { const m = new Map(); return { load: (k) => m.get(k) ?? null, save: (k, v) => m.set(k, v) }; }
