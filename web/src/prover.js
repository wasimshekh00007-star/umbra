// In-browser Groth16 prover (snarkjs). Circuit files are downloaded once with progress and cached in memory.
import * as snarkjs from 'snarkjs';

const cache = new Map();
const base = new URL('zk/', document.baseURI).href;

async function download(url, onProgress) {
  if (cache.has(url)) return cache.get(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not download ${url} (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got, total);
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  cache.set(url, buf);
  return buf;
}

export const browserProver = {
  async prove(circuit, input, onStage = () => {}) {
    const files = [`${base}${circuit}.wasm`, `${base}${circuit}.zkey`];
    const sizes = [0, 0];
    const got = [0, 0];
    const [wasm, zkey] = await Promise.all(files.map((u, i) => download(u, (g, t) => {
      got[i] = g; sizes[i] = t;
      const T = sizes[0] + sizes[1];
      onStage('download', T ? Math.min(99, Math.round(((got[0] + got[1]) / T) * 100)) : null);
    })));
    onStage('witness');
    const t0 = performance.now();
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, { type: 'mem', data: wasm }, { type: 'mem', data: zkey });
    onStage('proved', Math.round(performance.now() - t0));
    return { proof, publicSignals };
  },
  prefetch(circuit) {
    return Promise.all([`${base}${circuit}.wasm`, `${base}${circuit}.zkey`].map((u) => download(u, () => {}))).catch(() => {});
  },
};
