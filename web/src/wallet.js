// Wallet layer: NEAR Wallet Selector (MyNearWallet, Meteor) + an optional in-browser testnet burner account.
import { setupWalletSelector, actionCreators } from '@near-wallet-selector/core';
import { setupModal } from '@near-wallet-selector/modal-ui';
import { setupMyNearWallet } from '@near-wallet-selector/my-near-wallet';
import { setupMeteorWallet } from '@near-wallet-selector/meteor-wallet';
import { KeyPair, keyStores, connect } from 'near-api-js';
import { CONTRACT_ID, NETWORK, RPC_URLS } from '@sdk/config.js';
import { parseOutcome } from '@sdk/outcome.js';

const BURNER_KEY = 'umbra:burner';
let selectorP;

export function getSelector() {
  if (!selectorP) {
    selectorP = setupWalletSelector({
      network: NETWORK,
      modules: [setupMyNearWallet(), setupMeteorWallet()],
      createAccessKeyFor: { contractId: CONTRACT_ID, methodNames: [] },
      fallbackRpcUrls: RPC_URLS,
    }).then((selector) => {
      const modal = setupModal(selector, { contractId: CONTRACT_ID, theme: 'dark', description: 'Connect a NEAR testnet wallet to trade privately on Umbra.' });
      return { selector, modal };
    });
  }
  return selectorP;
}

function selectorSigner(selector, accountId) {
  return {
    accountId,
    kind: 'wallet',
    async call(receiverId, method, args, { gas, deposit }) {
      const wallet = await selector.wallet();
      const outcome = await wallet.signAndSendTransaction({
        signerId: accountId,
        receiverId,
        actions: [actionCreators.functionCall(method, args, BigInt(gas), BigInt(deposit))],
      });
      if (!outcome) throw new Error('wallet did not return a transaction result');
      return parseOutcome(outcome);
    },
    async signOut() { const w = await selector.wallet(); await w.signOut(); },
  };
}

// ---------------------------------------------------------------- burner account
export function burnerInfo() {
  try { return JSON.parse(localStorage.getItem(BURNER_KEY)); } catch { return null; }
}

export async function createBurner() {
  const id = `umbra-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, '0')).join('')}.testnet`;
  const kp = KeyPair.fromRandom('ed25519');
  const res = await fetch('https://helper.nearprotocol.com/account', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ newAccountId: id, newAccountPublicKey: kp.getPublicKey().toString() }),
  });
  if (!res.ok) throw new Error(`testnet faucet refused to create an account (${res.status}). Try again in a minute or use a wallet.`);
  localStorage.setItem(BURNER_KEY, JSON.stringify({ accountId: id, secretKey: kp.toString(), createdAt: Date.now() }));
  // wait until the account is visible on RPC
  for (let i = 0; i < 20; i++) {
    const r = await fetch(RPC_URLS[0], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'query', params: { request_type: 'view_account', finality: 'final', account_id: id } }) }).then((x) => x.json()).catch(() => ({}));
    if (r.result) break;
    await new Promise((s) => setTimeout(s, 1500));
  }
  return id;
}

export function forgetBurner() { localStorage.removeItem(BURNER_KEY); }

async function burnerSigner(info) {
  const keyStore = new keyStores.InMemoryKeyStore();
  await keyStore.setKey(NETWORK, info.accountId, KeyPair.fromString(info.secretKey));
  const near = await connect({ networkId: NETWORK, nodeUrl: RPC_URLS[0], keyStore });
  const acct = await near.account(info.accountId);
  return {
    accountId: info.accountId,
    kind: 'burner',
    async call(contractId, methodName, args, { gas, deposit }) {
      try {
        const outcome = await acct.functionCall({ contractId, methodName, args, gas: BigInt(gas), attachedDeposit: BigInt(deposit) });
        return parseOutcome(outcome);
      } catch (e) {
        if (e.transaction_outcome || e.kind) return { hash: e.transaction_outcome?.id, failure: e.kind || e.message, gasBurnt: 0 };
        throw e;
      }
    },
    async signOut() {},
  };
}

/** Resolve the active signer: wallet-selector account first, then burner. */
export async function activeSigner(preferBurner) {
  const b = burnerInfo();
  if (preferBurner && b) return burnerSigner(b);
  const { selector } = await getSelector();
  const acc = selector.store.getState().accounts.find((a) => a.active) || selector.store.getState().accounts[0];
  if (acc) return selectorSigner(selector, acc.accountId);
  if (b && localStorage.getItem('umbra:useBurner') === '1') return burnerSigner(b);
  return null;
}
