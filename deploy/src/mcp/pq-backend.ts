/**
 * The MCP tools' view of a Nightcast PQ deployment (network/pq-oracle): the single-operator oracle whose
 * answer is SHA-256 keyed by the oracle's secret, so nothing in it rests on elliptic curves.
 *
 * The tools (tools.ts) are the same for both contracts: request, check, derive. Only the chain side
 * differs, so this file gives them a `RandomnessBackend` for the PQ contract:
 *  - the compiled contract and its keys come from a build directory (network/pq-oracle/check/run.sh
 *    leaves one in check/out-pq), loaded at run time: it is compiled with Compact 0.36.1, outside the
 *    workspaces;
 *  - the deployment record is the one ops/deploy.mjs writes;
 *  - the checks are the PQ ones: the contract is locked with exactly the build's circuits and verifier
 *    keys, the request is bound to the published oracle key, its id is the one the tag and seed give, and
 *    it was answered. The network checked the fulfil proof, which shows the output is
 *    SHA-256(domain, oracle secret, id) for the key the request is bound to.
 *
 * For now a server with its own wallet sends the requests (what LunaSpin's site uses), or a server without
 * one only reads and checks. Caller-pays (docs/CALLER-PAYS.md) is not offered for this contract yet.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encodeContractAddress } from '@midnight-ntwrk/compact-runtime';
import { afterProving, earlyProveDir, stateHexOf, writeHint } from '../early-prove.js';
import type { Check } from '../verify.js';
import type { RandomnessBackend } from './tools.js';

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const STATUS = ['pending', 'fulfilled', 'expired'];
export const PQ_PRIVATE_STATE_ID = 'nightcast-pq-requester';

/** A request as the PQ contract stores it (the fields the tools and checks read). */
export type PqRequest = {
  status: number;
  requester: Uint8Array;
  tag: Uint8Array;
  oracleKey: Uint8Array;
  deadline: bigint;
  output: Uint8Array;
  fee: bigint;
  collateral: bigint;
};

/** The parts of the PQ contract's ledger read here. */
export type PqLedger = {
  requests: { member(id: Uint8Array): boolean; lookup(id: Uint8Array): PqRequest };
  oracleKey: Uint8Array;
  oracleKeyReady: boolean;
  bondSlots: bigint;
};

/** The parts of the compiled contract's module used here. */
export type PqModule = {
  Contract: new (witnesses: unknown) => unknown;
  ledger(state: unknown): PqLedger;
  pureCircuits: {
    requestId(deployment: { bytes: Uint8Array }, requester: Uint8Array, tag: Uint8Array, seed: Uint8Array): Uint8Array;
    requesterCommitmentOf(secret: Uint8Array): Uint8Array;
  };
};

/** The parts of an on-chain contract state the checks read (a ledger 9 ContractState has them). */
export type PqStateView = {
  maintenanceAuthority: { committee: readonly unknown[]; threshold: number };
  operations(): (string | Uint8Array)[];
  operation(name: string): { verifierKey: Uint8Array } | undefined;
};

/** A compiled PQ contract: the module, how to read its ledger, its verifier keys, and the contract for Midnight.js. */
export type PqBuild = {
  dir: string;
  P: Pick<PqModule, 'pureCircuits'>;
  ledgerOf(state: PqStateView): PqLedger;
  /** Each circuit's verifier key, from the build's keys/ directory. */
  verifierKeys: Map<string, Uint8Array>;
  /** The contract as Midnight.js wants it, with the requester's witness and the build's circuit files. */
  compiled?(): unknown;
};

/** What ops/deploy.mjs writes about a deployment (the fields used here). */
export type PqRecord = {
  network: string;
  contractAddress: string;
  oracleKey: string;
  settings: { min: string; max: string; fee: string; collateral: string };
};

const HEX64 = /^[0-9a-f]{64}$/;

/** A PQ deployment record from its JSON text, with its fields checked. */
export const parsePqRecord = (text: string, where = 'the PQ record'): PqRecord => {
  const r = JSON.parse(text) as Partial<PqRecord>;
  const problems: string[] = [];
  if (typeof r.network !== 'string') problems.push('no network');
  if (typeof r.contractAddress !== 'string' || !HEX64.test(r.contractAddress)) problems.push('no contract address (64 hex characters)');
  if (typeof r.oracleKey !== 'string' || !HEX64.test(r.oracleKey)) problems.push('no oracle key (64 hex characters)');
  for (const k of ['min', 'max', 'fee', 'collateral'] as const) {
    if (!/^\d+$/.test(String(r.settings?.[k] ?? ''))) problems.push(`no settings.${k}`);
  }
  if (problems.length > 0) throw new Error(`${where} is not a Nightcast PQ deployment record: ${problems.join('; ')}`);
  return r as PqRecord;
};

export const readPqRecord = (file: string): PqRecord => parsePqRecord(readFileSync(file, 'utf8'), file);

/**
 * Load a PQ build directory. The compiled contract imports the Compact runtime from where it sits (in the
 * repository, network/node_modules links the copy Midnight.js's compact-js uses), so the runtime and
 * compact-js are loaded from there too: one runtime for the contract and the ledger reads.
 */
export const loadPqBuild = async (dirIn: string): Promise<PqBuild> => {
  const dir = resolve(dirIn);
  const entry = join(dir, 'contract', 'index.js');
  if (!existsSync(entry)) throw new Error(`no compiled Nightcast PQ contract in ${dir} (network/pq-oracle/check/run.sh makes one)`);
  const keysDir = join(dir, 'keys');
  const verifierKeys = new Map<string, Uint8Array>();
  for (const f of existsSync(keysDir) ? readdirSync(keysDir) : []) {
    if (f.endsWith('.verifier')) verifierKeys.set(f.slice(0, -'.verifier'.length), new Uint8Array(readFileSync(join(keysDir, f))));
  }
  if (verifierKeys.size === 0) throw new Error(`${dir} has no verifier keys (keys/*.verifier): compile it with its keys`);
  const near = createRequire(entry);
  const load = async (name: string) => import(pathToFileURL(near.resolve(name)).href);
  const P = (await import(pathToFileURL(entry).href)) as PqModule;
  const runtime = (await load('@midnight-ntwrk/compact-runtime')) as { StateValue: { decode(x: unknown): unknown } };
  const { CompiledContract } = (await load('@midnight-ntwrk/compact-js')) as {
    CompiledContract: { make(name: string, c: unknown): unknown; withWitnesses(c: unknown, w: unknown): unknown; withCompiledFileAssets(c: unknown, dir: string): unknown };
  };
  const witnesses = {
    requesterSecret: ({ privateState }: { privateState: { requesterSecret?: Uint8Array } }) => {
      if (!privateState.requesterSecret) throw new Error('no requester secret in private state');
      return [privateState, privateState.requesterSecret];
    },
    // A requester never runs the oracle's or the operator's circuits.
    oracleSecretKey: () => {
      throw new Error('this server only makes requests');
    },
    operatorSecret: () => {
      throw new Error('this server only makes requests');
    },
  };
  return {
    dir,
    P,
    ledgerOf: (state) => P.ledger(runtime.StateValue.decode((state as unknown as { data: { state: { encode(): unknown } } }).data.state.encode())),
    verifierKeys,
    compiled: () => CompiledContract.withCompiledFileAssets(CompiledContract.withWitnesses(CompiledContract.make('nightcast-pq', P.Contract), witnesses), dir),
  };
};

const opName = (o: string | Uint8Array): string => (typeof o === 'string' ? o : Buffer.from(o).toString());

/** The checks anyone can run on a deployment from public data: locked, with exactly the build's circuits and keys. */
export const pqDeploymentChecks = (build: Pick<PqBuild, 'verifierKeys'>, state: PqStateView | null | undefined, address: string): Check[] => {
  if (!state) return [{ name: 'contract exists', ok: false, detail: `nothing at ${address}` }];
  const checks: Check[] = [{ name: 'contract exists', ok: true, detail: address }];
  // An authority whose threshold exceeds its committee can never sign anything (lock.ts).
  const auth = state.maintenanceAuthority;
  const locked = auth.threshold > auth.committee.length;
  checks.push({ name: 'locked', ok: locked, detail: locked ? 'nobody can change its code' : 'the contract can still be changed' });
  const want = [...build.verifierKeys.keys()].sort();
  const have = state.operations().map(opName).sort();
  const extra = have.filter((o) => !want.includes(o));
  const missing = want.filter((o) => !have.includes(o));
  const wrong = want.filter((o) => {
    const vk = have.includes(o) ? state.operation(o)?.verifierKey : undefined;
    return vk !== undefined && hex(vk) !== hex(build.verifierKeys.get(o)!);
  });
  const ok = extra.length === 0 && missing.length === 0 && wrong.length === 0;
  checks.push({
    name: 'the published circuits',
    ok,
    detail: ok
      ? `exactly its ${want.length} circuits, each with the compiled verifier key (so the network checked the oracle's proof with the fulfil circuit anyone can compile)`
      : [extra.length && `extra: ${extra.join(', ')}`, missing.length && `missing: ${missing.join(', ')}`, wrong.length && `keys differ: ${wrong.join(', ')}`].filter(Boolean).join('; '),
  });
  return checks;
};

/** The checks of one request: the deployment's, then the request's own. */
export const pqRequestChecks = (
  record: Pick<PqRecord, 'contractAddress' | 'oracleKey'>,
  build: Pick<PqBuild, 'verifierKeys' | 'P'>,
  state: PqStateView | null | undefined,
  id: Uint8Array,
  request: PqRequest | undefined,
  inputs?: { tag: Uint8Array; seed: Uint8Array },
): Check[] => {
  const checks = pqDeploymentChecks(build, state, record.contractAddress);
  if (!state) return checks;
  if (!request) {
    checks.push({ name: 'request exists', ok: false, detail: `no request ${hex(id)} in this contract` });
    return checks;
  }
  checks.push({ name: 'request exists', ok: true, detail: hex(id) });
  const bound = hex(request.oracleKey) === record.oracleKey.toLowerCase();
  checks.push({
    name: 'bound to the published oracle key',
    ok: bound,
    detail: bound ? `yes (${record.oracleKey.slice(0, 16)}…, a SHA-256 commitment to the oracle's secret)` : `a different key, ${hex(request.oracleKey)} (was the oracle key changed?)`,
  });
  if (inputs) {
    const expected = build.P.pureCircuits.requestId({ bytes: encodeContractAddress(record.contractAddress) }, request.requester, inputs.tag, inputs.seed);
    const same = hex(expected) === hex(id);
    checks.push({ name: 'id matches the tag and seed', ok: same, detail: same ? 'the request is the one that was asked for' : `they give ${hex(expected)}` });
  }
  const answered = request.status === 1 && request.output.some((b) => b !== 0);
  const status = STATUS[request.status] ?? String(request.status);
  checks.push({
    name: 'answered',
    ok: answered,
    detail: answered
      ? `output ${hex(request.output)}: the network verified the oracle's proof that it is SHA-256(domain, oracle secret, id) for the bound key`
      : status === 'expired'
        ? 'expired: the oracle did not answer in time, so the round must be voided, never redrawn'
        : `status ${status}`,
  });
  return checks;
};

/** What a server with its own wallet needs to send requests (as in backend.ts). */
export type PqRequester = {
  secret: Uint8Array;
  /** Where a missed request's fee and collateral go: this server's wallet (known once it's open). */
  refundTo: Promise<Uint8Array>;
  /** Midnight.js providers for the PQ build (its circuit files), once the wallet is open. */
  providers: Promise<unknown>;
  onSubmitError?: (err: unknown) => void;
  onSubmitted?: () => void;
  log?: (line: string) => void;
  schedule?<T>(job: () => Promise<T>): Promise<T>;
  readyToSend?: () => string | undefined;
  describe?: () => string | undefined;
  /** Where to leave a hint for the oracle once a request is proved (early proving); default NIGHTCAST_EARLY_PROVE_DIR. */
  earlyDir?: string;
  /** Sends one request (tests replace it; by default Midnight.js's findDeployedContract and callTx.request). */
  send?: (tag: Uint8Array, seed: Uint8Array, deadline: bigint, refundTo: Uint8Array) => Promise<{ txId: string }>;
};

export const pqBackend = (
  network: string,
  record: PqRecord,
  build: PqBuild,
  /** The contract's state, decoded (null if there is none); share one read between checks (state-cache.ts). */
  readState: (() => Promise<PqStateView | null>) & { reads?: () => number },
  requester?: PqRequester,
): RandomnessBackend => {
  let opened = false;
  let openError: string | undefined;
  requester?.providers.then(
    () => (opened = true),
    (e: unknown) => (openError = e instanceof Error ? e.message : String(e)),
  );
  const deployment = { bytes: encodeContractAddress(record.contractAddress) };
  const commitment = requester ? build.P.pureCircuits.requesterCommitmentOf(requester.secret) : new Uint8Array(32);
  const idFor = (tag: Uint8Array, seed: Uint8Array) => build.P.pureCircuits.requestId(deployment, commitment, tag, seed);

  let contract: Promise<unknown> | undefined;
  const defaultSend = async (tag: Uint8Array, seed: Uint8Array, deadline: bigint, refundTo: Uint8Array) => {
    if (!build.compiled) throw new Error('this build cannot send requests');
    const providers = await requester!.providers;
    contract ??= import('@midnight-ntwrk/midnight-js/contracts')
      .then(({ findDeployedContract }) =>
        findDeployedContract(providers as never, {
          contractAddress: record.contractAddress,
          compiledContract: build.compiled!(),
          privateStateId: PQ_PRIVATE_STATE_ID,
          initialPrivateState: { requesterSecret: requester!.secret },
        } as never),
      )
      .catch((err: unknown) => {
        contract = undefined;
        throw err;
      });
    const c = (await contract) as {
      callTx: { request(t: Uint8Array, s: Uint8Array, d: bigint, refundTo: { bytes: Uint8Array }): Promise<{ public: { txId: string; status?: string } }> };
    };
    const dir = requester!.earlyDir ?? earlyProveDir();
    const r = dir ? await sendWithHint(providers, dir, tag, seed, deadline, refundTo) : await c.callTx.request(tag, seed, deadline, { bytes: refundTo });
    if (r.public.status !== undefined && r.public.status !== 'SucceedEntirely') {
      throw new Error(`the chain recorded the request as ${r.public.status} (transaction ${r.public.txId})`);
    }
    return { txId: r.public.txId };
  };

  // The same steps as callTx.request (build, prove, balance, send, wait), with a hint for the oracle written as soon as
  // the request is proved (early-prove.ts): the request id and the contract's state once it lands.
  const sendWithHint = async (providers: unknown, dir: string, tag: Uint8Array, seed: Uint8Array, deadline: bigint, refundTo: Uint8Array) => {
    const { createUnprovenCallTx, submitTx } = await import('@midnight-ntwrk/midnight-js/contracts');
    const p = providers as { proofProvider: { proveTx(tx: never, config?: never): Promise<unknown> } };
    const built = (await createUnprovenCallTx(p as never, {
      compiledContract: build.compiled!(),
      contractAddress: record.contractAddress,
      circuitId: 'request',
      args: [tag, seed, deadline, { bytes: refundTo }],
      privateStateId: PQ_PRIVATE_STATE_ID,
    } as never)) as unknown as { public: { nextContractStateEncoded: unknown }; private: { unprovenTx: unknown } };
    const id = hex(idFor(tag, seed));
    const hint = () => {
      writeHint(dir, { contract: record.contractAddress, id, state: stateHexOf(built.public.nextContractStateEncoded), at: Date.now() });
      requester!.log?.(`left a hint for the oracle to prove its answer to ${id} early`);
    };
    const sent = (await submitTx({ ...p, proofProvider: afterProving(p.proofProvider, hint) } as never, {
      unprovenTx: built.private.unprovenTx,
      circuitId: 'request',
    } as never)) as unknown as { txId: string; status?: string };
    return { public: { txId: sent.txId, status: sent.status } };
  };

  return {
    network,
    contractAddress: record.contractAddress,
    minWindow: Number(record.settings.min),
    maxWindow: Number(record.settings.max),
    requestFee: BigInt(record.settings.fee),
    collateralPerRequest: BigInt(record.settings.collateral),
    canRequest: requester !== undefined,
    notReady: () => (!requester ? undefined : openError ? `the wallet could not open (${openError})` : opened ? undefined : "this server's wallet is still opening and syncing"),
    idFor,
    ...(requester?.schedule ? { schedule: requester.schedule } : {}),
    async submit(tag, seed, deadline) {
      if (!requester) throw new Error('this server has no wallet');
      if (!opened) throw new Error("this server's wallet is still opening");
      const notNow = requester.readyToSend?.();
      if (notNow) throw new Error(`not sending now: ${notNow}; this server restarts to resync its wallet, so try again in a minute`);
      try {
        const id = hex(idFor(tag, seed));
        const startedAt = Date.now();
        const about = requester.describe?.();
        requester.log?.(`sending request ${id}${about ? ` (${about})` : ''}`);
        const r = await (requester.send ?? defaultSend)(tag, seed, deadline, await requester.refundTo);
        requester.log?.(`request ${id} on chain after ${Math.round((Date.now() - startedAt) / 1000)} s (transaction ${r.txId})`);
        requester.onSubmitted?.();
        return r;
      } catch (err) {
        requester.onSubmitError?.(err);
        throw err;
      }
    },
    async read(id, inputs) {
      const state = await readState();
      const ledger = state ? build.ledgerOf(state) : undefined;
      const request = ledger?.requests.member(id) ? ledger.requests.lookup(id) : undefined;
      // The tools read status, deadline, output, fee and collateral, which both contracts' requests have.
      return { request: request as never, checks: pqRequestChecks(record, build, state, id, request, inputs) };
    },
    now: () => Date.now() / 1000,
    ...(readState.reads ? { stateReads: readState.reads } : {}),
  };
};
