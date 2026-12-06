// Node-only helper: sign transactions with keys from ~/.near-credentials (legacy keychain).
import os from 'node:os';
import path from 'node:path';
import { connect, keyStores } from 'near-api-js';
import { NETWORK, RPC_URLS } from './config.js';
import { parseOutcome } from './outcome.js';

export async function account(accountId) {
  const keyStore = new keyStores.UnencryptedFileSystemKeyStore(path.join(os.homedir(), '.near-credentials'));
  const near = await connect({ networkId: NETWORK, nodeUrl: RPC_URLS[0], keyStore });
  return near.account(accountId);
}

export async function call(acct, contractId, methodName, args, { gas = 300_000_000_000_000n, deposit = 0n } = {}) {
  let outcome;
  try {
    outcome = await acct.functionCall({ contractId, methodName, args, gas, attachedDeposit: deposit });
  } catch (e) {
    if (e.transaction_outcome || e.kind) return { hash: e.transaction_outcome?.id, failure: e.kind || e.message, gasBurnt: e.transaction_outcome?.outcome?.gas_burnt || 0 };
    throw e;
  }
  return parseOutcome(outcome);
}
