#!/usr/bin/env bash
# Phase-2 Groth16 setup on top of the PSE perpetual powers of tau (80 contributions, 2^15).
# Phase 2 here is a single-contributor ceremony: see README "Trusted setup".
set -euo pipefail
cd "$(dirname "$0")"
PTAU=ptau/ppot_0080_15.ptau
mkdir -p keys
for c in ${@:-deposit withdraw open close liquidate merge}; do
  npx snarkjs groth16 setup artifacts/$c.r1cs $PTAU keys/${c}_0.zkey >/dev/null
  npx snarkjs zkey contribute keys/${c}_0.zkey keys/${c}.zkey --name="umbra-v1-$c" -e="$(head -c 64 /dev/urandom | od -An -tx1 | tr -d " \n")" >/dev/null
  npx snarkjs zkey export verificationkey keys/${c}.zkey keys/${c}_vk.json >/dev/null
  rm keys/${c}_0.zkey
  echo "done $c"
done
