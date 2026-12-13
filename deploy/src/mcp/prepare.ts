/**
 * Building a caller-pays request on a hosted MCP server (docs/CALLER-PAYS.md): the contract call
 * `request(tag, seed, deadline, refundTo)`, proven and left unsealed for the caller's wallet to balance.
 *
 * It runs Midnight.js's own call path (find the contract, build the call, prove it) with a wallet provider
 * that has no coins: when Midnight.js hands it the proven transaction to balance, it keeps the transaction
 * and stops there. So nothing is ever balanced, signed or submitted by the server, and the transaction it
 * returns is exactly the one Midnight.js would have balanced for its own wallet.
 *
 * Only the proven transaction leaves this file: the unproven one carries the private inputs of the proof
 * (the payer's requester secret) and is never returned.
 */
import { webcrypto } from 'node:crypto';
import { ZswapSecretKeys } from '@midnight-ntwrk/midnight-js-protocol/v9';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js/contracts';
import type { MidnightProvider, UnboundTx, WalletProvider } from '@midnight-ntwrk/midnight-js/types';
import { inMemoryPrivateStateProvider } from '@midnight-ntwrk/testkit-js';
import { compiledNightcast, NIGHTCAST_PRIVATE_STATE_ID, type NightcastProviders } from '../network.js';
import { isPreparedEra, type PreparedEra } from './prepared-tx.js';

/** The providers a prepare reads from: the chain, the circuit files and the proof server (no wallet). */
export type PrepareProviders = Pick<NightcastProviders, 'publicDataProvider' | 'zkConfigProvider' | 'proofProvider'> & { networkId: string };

export type PreparedTx = { era: PreparedEra; bytes: Uint8Array };

const ERAS = ['v8', 'v9'] as const;

class Captured extends Error {
  constructor() {
    super('prepared: stopped before balancing');
  }
}

/**
 * Builds and proves one request for `refundTo`, made under `requesterSecret`, valid for `ttlSeconds`.
 * Resolves with the proven, unsealed transaction.
 */
export const prepareRequestTx = async (
  base: PrepareProviders,
  contractAddress: string,
  requesterSecret: Uint8Array,
  call: { tag: Uint8Array; seed: Uint8Array; deadline: bigint; refundTo: Uint8Array },
  ttlSeconds: number,
): Promise<PreparedTx> => {
  let captured: UnboundTx | undefined;
  // Keys for the call's context only: a throwaway wallet that never holds a coin and never syncs.
  const keys = ZswapSecretKeys.fromSeed(webcrypto.getRandomValues(new Uint8Array(32)));
  const coinPublicKey = keys.coinPublicKey;
  const encryptionPublicKey = keys.encryptionPublicKey;
  const walletProvider: WalletProvider = {
    supportedEras: ERAS,
    getCoinPublicKey: () => coinPublicKey,
    getEncryptionPublicKey: () => encryptionPublicKey,
    balanceTx: async (tx) => {
      captured = tx;
      throw new Captured();
    },
  };
  const midnightProvider: MidnightProvider = {
    supportedEras: ERAS,
    submitTx: async () => {
      throw new Error('a hosted server never submits a caller-pays request');
    },
  };
  const providers = {
    publicDataProvider: base.publicDataProvider,
    zkConfigProvider: base.zkConfigProvider,
    proofProvider: base.proofProvider,
    // A fresh store per call: concurrent prepares for different payers never share a secret.
    privateStateProvider: inMemoryPrivateStateProvider(),
    walletProvider,
    midnightProvider,
    config: { networkId: base.networkId, ttlSeconds },
  } as unknown as NightcastProviders;
  const nightcast = await findDeployedContract(providers, {
    contractAddress,
    compiledContract: compiledNightcast(),
    privateStateId: NIGHTCAST_PRIVATE_STATE_ID,
    initialPrivateState: { requesterSecret },
  } as never);
  const c = nightcast as unknown as {
    callTx: { request(t: Uint8Array, s: Uint8Array, d: bigint, refundTo: { bytes: Uint8Array }): Promise<unknown> };
  };
  try {
    await c.callTx.request(call.tag, call.seed, call.deadline, { bytes: call.refundTo });
  } catch (err) {
    if (!captured) throw err;
  }
  if (!captured) throw new Error('the request was not prepared (Midnight.js never asked for balancing)');
  const tx = captured as UnboundTx;
  if (tx.stage !== 'Unbound' || !isPreparedEra(tx.era)) throw new Error(`the prepared transaction is a ${tx.era} ${tx.stage} one, not a proven, unsealed one`);
  return { era: tx.era, bytes: tx.serialize() };
};
