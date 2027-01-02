// Shared parts of Nightcast PQ's scripts: the compiled contract (Compact 0.36.1, ledger 9) with its
// witnesses, the three kinds of secret (the oracle's, the operator's, a requester's), the deployment
// record, and a session with a wallet from @nightcast/deploy. Modelled on network/threshold/ops.
import '@nightcast/deploy/explain-errors';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { blockfrostProjectId, connect, contractProviders, nodeStateEnabled, openWallet, submitAfterNodeHas, submitUrls, walletAddress, withNodeContractState } from '@nightcast/deploy';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { findDeployedContract } from '@midnight-ntwrk/midnight-js/contracts';
import { ContractState } from '@midnight-ntwrk/midnight-js-protocol/v9';
// network/node_modules' runtime: the one the compiled contract uses too.
import { StateValue } from '@midnight-ntwrk/compact-runtime';
import { throughHiccups } from '../../threshold/ops/hiccups.mjs';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..');
/** The compiled contract with its keys: what check/run.sh leaves in check/out-pq. */
export const BUILD = process.env.NIGHTCAST_PQ_BUILD ?? join(ROOT, 'check', 'out-pq');
export const hex = (b) => Buffer.from(b).toString('hex');
export const fromHex = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, ''), 'hex'));
export const say = (m) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const tn = (star) => `${(Number(star) / 1e6).toLocaleString('en', { maximumFractionDigits: 6 })} tNIGHT`;
export const night = (s) => BigInt(Math.round(Number(s) * 1e6));
export const errorText = (e) => {
  const parts = [];
  for (let x = e, i = 0; x && i < 6; x = x.cause, i++) parts.push(x instanceof Error ? `${x.name}: ${x.message}` : String(x));
  return parts.join(' <- ').replace(/\s+/g, ' ').slice(0, 900);
};
export const jsonText = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x instanceof Uint8Array ? hex(x) : x), 2) + '\n';
export { throughHiccups };

// ------------------------------------------------------------------ the contract
if (!existsSync(join(BUILD, 'contract', 'index.js'))) throw new Error(`no compiled contract in ${BUILD}: run network/pq-oracle/check/run.sh first`);
export const P = await import(pathToFileURL(join(BUILD, 'contract', 'index.js')).href);

const need = (v, what) => { if (v === undefined) throw new Error(`no ${what} in private state`); return v; };
/** What the circuits ask their caller for: the oracle's secret, the operator's secret, a requester's secret (32 bytes each). */
export const witnesses = {
  oracleSecretKey: ({ privateState }) => [privateState, need(privateState.oracleSecret, 'oracle secret')],
  operatorSecret: ({ privateState }) => [privateState, need(privateState.operatorSecret, 'operator secret')],
  requesterSecret: ({ privateState }) => [privateState, need(privateState.requesterSecret, 'requester secret')],
};
export const compiled = () => CompiledContract.withCompiledFileAssets(CompiledContract.withWitnesses(CompiledContract.make('nightcast-pq', P.Contract), witnesses), BUILD);
export const circuitsBuilt = () => readdirSync(join(BUILD, 'keys')).filter((f) => f.endsWith('.verifier')).map((f) => f.slice(0, -'.verifier'.length)).sort();
export const verifierKey = (circuit) => readFileSync(join(BUILD, 'keys', `${circuit}.verifier`));
/** The contract's ledger from a ledger 9 contract state. */
export const ledgerOf = (state) => P.ledger(StateValue.decode(state.data.state.encode()));

export const keyOf = (oracleSecret) => P.pureCircuits.publicKey(oracleSecret);
export const operatorCommitmentOf = (s) => P.pureCircuits.operatorCommitmentOf(s);
export const requesterCommitmentOf = (s) => P.pureCircuits.requesterCommitmentOf(s);
/** The value an oracle must give for a request: SHA-256("ncpq:out:v0" || sk || id), as the circuit computes it. */
export const outputOf = (oracleSecret, id) => P.pureCircuits.evaluate(oracleSecret, id);

// ------------------------------------------------------------------ secrets and files
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const writeSecret = (file, body) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(body, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
};
export const ROLES = { oracle: 'pq-oracle', operator: 'pq-operator', requester: 'pq-requester' };
/** A new 32-byte secret in a file (mode 600; never overwrites), with what may be shown of it. Returns the public part. */
export const newSecretFile = (file, kind) => {
  const secret = webcrypto.getRandomValues(new Uint8Array(32));
  const pub = kind === 'oracle' ? keyOf(secret) : kind === 'operator' ? operatorCommitmentOf(secret) : requesterCommitmentOf(secret);
  writeSecret(file, { role: ROLES[kind], secret: hex(secret), public: hex(pub) });
  return pub;
};
export const secretFrom = (file, kind) => {
  const k = readJson(file);
  if (k.role !== ROLES[kind]) throw new Error(`${file} is not a ${ROLES[kind]} secret`);
  const s = fromHex(k.secret);
  if (s.length !== 32) throw new Error(`${file}: the secret is not 32 bytes`);
  return s;
};
export const walletSeedFrom = (file) => {
  const w = readJson(file);
  if (w.role !== 'wallet' || !w.seed) throw new Error(`${file} is not a wallet file from \`./nightcast wallet new\``);
  return w.seed;
};
/** No default network: a script that lost its network must stop, not quietly use another one (21 Dec 2026). */
export const checkNetwork = (network) => {
  if (!['preview', 'preprod', 'local'].includes(network)) throw new Error(`--network is required: preview, preprod or local (got ${JSON.stringify(network ?? '')})`);
  return network;
};
export const recordFile = (network) => process.env.NIGHTCAST_PQ_RECORD ?? join(ROOT, 'deployments', `${checkNetwork(network)}.json`);
export const readRecord = (network) => {
  const f = recordFile(network);
  if (!existsSync(f)) throw new Error(`no deployment record at ${f}: deploy first (network/pq-oracle/ops/deploy.mjs deploy)`);
  return readJson(f);
};

// ------------------------------------------------------------------ the chain
/**
 * A session and an open wallet (synced, with DUST), then `f({ session, wallet, providers, read,
 * readState, handle, me, meBytes })`. `read()` gives the contract's ledger, `readState()` its ledger 9
 * state (null if the indexer doesn't show it), and `handle(id, privateState)` a contract handle whose
 * `callTx` sends transactions. The wallet is stopped afterwards.
 */
export const withChain = async ({ network, proofServerPort, walletFile, address, onWallet }, f) => {
  checkNetwork(network);
  const session = await connect(network, { proofServerPort, projectId: blockfrostProjectId(network), waitForBlockfrost: true });
  try {
    const wallet = await openWallet(session, { seed: walletSeedFrom(walletFile), onWallet });
    try {
      const providers = contractProviders(session, wallet, BUILD);
      if (nodeStateEnabled()) {
        // The contract as the node's newest block has it, ahead of the indexer (deploy/src/node-state.ts); and no
        // transaction built on it is sent before the node it goes to has that block.
        const newest = withNodeContractState(providers.publicDataProvider, { url: session.config.node, log: say });
        providers.publicDataProvider = newest;
        providers.midnightProvider = submitAfterNodeHas(providers.midnightProvider, submitUrls()[0] ?? session.config.node, () => newest.newestHeight(), say);
        say("reading the contract from the node's newest block (NIGHTCAST_NODE_STATE=1)");
      }
      const readState = async (a = address) => {
        const r = await throughHiccups(() => providers.publicDataProvider.queryContractState(a), 'reading the contract');
        if (!r) return null;
        return (r.contractState ?? r).deserialize({ v9: ContractState });
      };
      const read = async (a = address) => {
        const s = await readState(a);
        if (!s) throw new Error(`no contract at ${a}`);
        return ledgerOf(s);
      };
      const handles = new Map();
      const handle = async (privateStateId, privateState) => {
        if (!handles.has(privateStateId)) {
          handles.set(privateStateId, await findDeployedContract(providers, { contractAddress: address, compiledContract: compiled(), privateStateId, initialPrivateState: privateState }));
        }
        return handles.get(privateStateId);
      };
      return await f({ session, wallet, providers, read, readState, handle, me: walletAddress(wallet), meBytes: fromHex(wallet.unshieldedKeystore.getAddress()) });
    } finally {
      await wallet.stop().catch(() => undefined);
    }
  } finally {
    await session.shutdown().catch(() => undefined);
  }
};

/** A transaction the chain recorded as anything but a full success is a failure. */
export const succeeded = (r, what) => {
  const status = r?.public?.status ?? r?.status;
  const txId = r?.public?.txId ?? r?.txId;
  if (status !== undefined && status !== 'SucceedEntirely') throw new Error(`${what}: the chain recorded it as ${status}${txId ? ` (transaction ${txId})` : ''}`);
  return r;
};
export const txIdOf = (r) => r?.public?.txId ?? r?.txId;
