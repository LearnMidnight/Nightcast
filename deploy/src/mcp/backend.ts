/**
 * The MCP tools' view of a real Nightcast deployment: requests through this
 * server's wallet (when it has one), reads and checks from the indexer.
 */
import { encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import type { PublicDataProvider } from '@midnight-ntwrk/midnight-js-types';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js/contracts';
import { ledgerOf, Nightcast, pureCircuits } from '@nightcast/contract';
import { checkRequest } from '../check.js';
import { type Fingerprints, localFingerprints } from '../fingerprints.js';
import { compiledNightcast, NIGHTCAST_PRIVATE_STATE_ID, type NightcastProviders, readContractState } from '../network.js';
import type { DeploymentRecord } from '../record.js';
import { cachedReader, stateCacheSecs } from '../state-cache.js';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { payerSecret } from './caller-pays.js';
import type { Prepared, RandomnessBackend } from './tools.js';

const localOrNone = (): Fingerprints | undefined => {
  try {
    return localFingerprints();
  } catch {
    return undefined;
  }
};

export const midnightBackend = (
  network: string,
  record: DeploymentRecord,
  publicData: PublicDataProvider,
  requester?: {
    secret: Uint8Array;
    /** Where a missed request's fee and collateral go: this server's wallet (known once it's open). */
    refundTo: Promise<Uint8Array>;
    /** The wallet's providers, once the wallet is open (it can take minutes). */
    providers: Promise<NightcastProviders>;
    onSubmitError?: (err: unknown) => void;
    onSubmitted?: () => void;
    /** Timing lines: when a request starts and when it is on chain (where a request's time goes). */
    log?: (line: string) => void;
    /** Runs each submit (mcp/gate.ts); without it the tools send one at a time. */
    schedule?<T>(job: () => Promise<T>): Promise<T>;
    /** Why not to send now (the wallet's DUST view too old to date a fee: the server restarts), if so. */
    readyToSend?: () => string | undefined;
    /** Said with each send's first line (how old the wallet's DUST view is). */
    describe?: () => string | undefined;
  },
  /** How long one read of the contract's state answers every check (NIGHTCAST_STATE_CACHE_SECS, default 15 s; 0 = no sharing). */
  stateCacheMs: number = stateCacheSecs() * 1000,
): RandomnessBackend => {
  let opened: NightcastProviders | undefined;
  let openError: string | undefined;
  requester?.providers.then(
    (p) => (opened = p),
    (e: unknown) => (openError = e instanceof Error ? e.message : String(e)),
  );
  const deployment = { bytes: encodeContractAddress(record.contractAddress) };
  const commitment = requester ? pureCircuits.requesterCommitmentOf(requester.secret) : new Uint8Array(32);
  const local = localOrNone();
  // The state holds every request: one read answers every check in the window (state-cache.ts).
  const readState = cachedReader(() => readContractState(publicData, record.contractAddress), stateCacheMs);
  let contract: Promise<Awaited<ReturnType<typeof findDeployedContract>>> | undefined;
  const handle = () =>
    (contract ??= findDeployedContract(opened!, {
      contractAddress: record.contractAddress,
      compiledContract: compiledNightcast(),
      privateStateId: NIGHTCAST_PRIVATE_STATE_ID,
      initialPrivateState: { requesterSecret: requester!.secret },
    } as never).catch((err) => {
      contract = undefined;
      throw err;
    }) as never);
  return {
    network,
    contractAddress: record.contractAddress,
    minWindow: Number(record.parameters.minWindow),
    maxWindow: Number(record.parameters.maxWindow),
    requestFee: BigInt(record.parameters.requestFee ?? '0'),
    collateralPerRequest: BigInt(record.parameters.collateralPerRequest ?? '0'),
    canRequest: requester !== undefined,
    notReady: () => (!requester ? undefined : openError ? `the wallet could not open (${openError})` : opened ? undefined : "this server's wallet is still opening and syncing"),
    idFor: (tag, seed) => pureCircuits.requestId(deployment, commitment, tag, seed),
    ...(requester?.schedule ? { schedule: requester.schedule } : {}),
    async submit(tag, seed, deadline) {
      if (!requester) throw new Error('this server has no wallet');
      if (!opened) throw new Error("this server's wallet is still opening");
      // Refuse at once rather than fail after the wallet library's 2-minute retry; the server restarts and resyncs.
      const notNow = requester.readyToSend?.();
      if (notNow) throw new Error(`not sending now: ${notNow}; this server restarts to resync its wallet, so try again in a minute`);
      try {
        const c = (await handle()) as unknown as {
          callTx: { request(t: Uint8Array, s: Uint8Array, d: bigint, refundTo: { bytes: Uint8Array }): Promise<{ public: { txId: string } }> };
        };
        // A missed request's fee and collateral come back to this server's wallet.
        const id = Buffer.from(pureCircuits.requestId(deployment, commitment, tag, seed)).toString('hex');
        const startedAt = Date.now();
        const about = requester.describe?.();
        requester.log?.(`sending request ${id}${about ? ` (${about})` : ''}`);
        const r = await c.callTx.request(tag, seed, deadline, { bytes: await requester.refundTo });
        requester.log?.(`request ${id} on chain after ${Math.round((Date.now() - startedAt) / 1000)} s (transaction ${r.public.txId})`);
        requester.onSubmitted?.();
        return { txId: r.public.txId };
      } catch (err) {
        requester.onSubmitError?.(err);
        throw err;
      }
    },
    async read(id, inputs) {
      const state = await readState();
      const requests = state ? ledgerOf(state).requests : undefined;
      const request = requests?.member(id) ? requests.lookup(id) : undefined;
      const checks = checkRequest(record, state as never, id, request, { inputs, local });
      return { request, checks };
    },
    now: () => Date.now() / 1000,
    stateReads: readState.reads,
  };
};

/**
 * A hosted server's backend where each caller pays (docs/CALLER-PAYS.md): `read` and the checks as in
 * `midnightBackend` without a requester, plus `prepare`, which builds and proves a request for the caller's
 * own wallet to balance and send. No wallet: the server never pays a fee.
 */
export const callerPaysBackend = (
  readOnly: RandomnessBackend,
  o: {
    /** The server's requester secret: each payer's secret is derived from it and the payer's refund address. */
    serverSecret: Uint8Array;
    /** The wallet network id addresses are checked against (`mn_addr_preprod1...` on Preprod). */
    walletNetworkId: string;
    /** Builds and proves one request under a payer's secret (mcp/prepare.ts). */
    prepare: (requesterSecret: Uint8Array, call: { tag: Uint8Array; seed: Uint8Array; deadline: bigint; refundTo: Uint8Array }, ttlSeconds: number) => Promise<Prepared>;
    log?: (line: string) => void;
  },
): RandomnessBackend => {
  const deployment = { bytes: encodeContractAddress(readOnly.contractAddress) };
  return {
    ...readOnly,
    canRequest: true,
    payment: 'caller',
    refundAddress: (text) => refundAddressBytes(text, o.walletNetworkId),
    idForPayer: (refundTo, tag, seed) => pureCircuits.requestId(deployment, pureCircuits.requesterCommitmentOf(payerSecret(o.serverSecret, refundTo)), tag, seed),
    async prepare(call, ttlSeconds) {
      const startedAt = Date.now();
      const id = Buffer.from(pureCircuits.requestId(deployment, pureCircuits.requesterCommitmentOf(payerSecret(o.serverSecret, call.refundTo)), call.tag, call.seed)).toString('hex');
      const tx = await o.prepare(payerSecret(o.serverSecret, call.refundTo), call, ttlSeconds);
      o.log?.(`prepared request ${id} for its caller to pay (${tx.bytes.length} bytes, proven in ${Math.round((Date.now() - startedAt) / 1000)} s)`);
      return tx;
    },
  };
};

/** An unshielded address (`mn_addr_...`) of the network with this wallet network id, as the 32 bytes contracts pay to. */
export const refundAddressBytes = (text: string, walletNetworkId: string): Uint8Array => {
  const parsed = MidnightBech32m.parse(text.trim());
  if (parsed.type !== 'addr') throw new Error(`it is a ${parsed.type} address, not an unshielded wallet address`);
  return Uint8Array.from(parsed.decode(UnshieldedAddress, walletNetworkId as never).data);
};
