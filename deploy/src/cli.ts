#!/usr/bin/env node
/**
 * nightcast-deploy: deploy Nightcast already locked (no admin key ever
 * exists), activate the oracle key and publish fingerprints anyone can check.
 *
 *   ./nightcast deploy     --network preprod --oracle oracle.secret --operator operator.secret
 *   ./nightcast accept-key --network preprod --oracle oracle.secret
 *   ./nightcast lock       --network preprod --maintenance-key-file <file>
 *   ./nightcast verify     --network preprod
 *   ./nightcast fingerprints
 *   ./nightcast wallet new  --out wallet.secret
 *   ./nightcast wallet show --network preprod --wallet wallet.secret
 *   ./nightcast wallet send --network preprod --wallet wallet.secret --to mn_addr_... --amount 5 [--confirm]
 *   ./nightcast oracle     --network preprod --oracle oracle.secret --wallet wallet.secret
 *   ./nightcast request    --network preprod --requester requester.secret --wallet wallet.secret --wait
 *   ./nightcast status     --network preprod --id <request id>
 *   ./nightcast blockfrost save --network preprod
 *
 * Preprod's public indexer is run by Blockfrost and needs a project
 * id: `blockfrost save` stores it in ~/nightcast-secrets/blockfrost-preprod.secret,
 * or pass --blockfrost <file> or set NIGHTCAST_BLOCKFROST_PROJECT_ID.
 *
 * The wallet that pays fees comes from --wallet (a file from `wallet new`) or
 * NIGHTCAST_WALLET_SEED (hex); on the `local` network a genesis wallet is the
 * default.
 */
// First, so nothing can print a Blockfrost project id before the filter is in place.
import './redact-output.js';
// Then make the wallet SDK's `Wallet.Sync: [object Object]` errors readable.
import './explain-errors.js';
import { webcrypto } from 'node:crypto';
import { totalmem } from 'node:os';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LedgerTransaction } from '@midnight-ntwrk/midnight-js/types';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { fromHex, oraclePublicKey, parseOracleSecretKey, pureCircuits, Status, toHex } from '@nightcast/contract';
import { drawStarfall } from '@nightcast/sdk';
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider';
import { compilerInfo, type Fingerprints, localFingerprints } from './fingerprints.js';
import { isLocked, lockMaintenanceAuthority } from './lock.js';
import {
  BLOCKFROST,
  blockfrostProjectId,
  connect,
  createLogger,
  decodedPublicData,
  defaultBlockfrostFile,
  readContractState,
  redact,
  isNetwork,
  type Network,
  NETWORKS,
  nightcastProviders,
  contractProviders,
  prepareProviders,
  nightIn,
  pendingNightIn,
  openWallet,
  registerNewNight,
  sendNight,
  FAUCETS,
  publicEndpoints,
  type Session,
  type WalletOptions,
  walletAddress,
  walletBalances,
  waitForSpendableDust,
  checkNightAddress,
  nightNow,
} from './network.js';
import { failureText, walletStateFile } from './wallet.js';
import { sendLanded, sendPlan } from './wallet-send.js';
import { currentCommit, type DeploymentRecord, readRecord, recordPath, writeRecord } from './record.js';
import { checkRequest } from './check.js';
import { callerPaysBackend, midnightBackend } from './mcp/backend.js';
import { loadPqBuild, pqBackend, type PqStateView, readPqRecord } from './mcp/pq-backend.js';
import { cachedReader, stateCacheSecs } from './state-cache.js';
import { nodeStateEnabled, withNodeContractState } from './node-state.js';
import { prepareRequestTx } from './mcp/prepare.js';
import { checkPreparedRequest, isPreparedEra } from './mcp/prepared-tx.js';
import { FeeGate, feeCoinsOf, mcpParallelFromEnv } from './mcp/gate.js';
import { type McpMode, RESTART, runMcp, Watchdog } from './mcp/serve.js';
import { privateHttp } from './mcp/http.js';
import { describeFeeCoins, freeDustCoins, healthOptions, minutesFromEnv, noticingFailures, oracleSpeedFromEnv, parallelFromEnv, WalletHealth } from './wallet-health.js';
import { meter, overLimitReason } from './blockfrost-meter.js';
import { OracleTally, upkeepConfig, upkeepWanted } from './upkeep.js';
import { startUpkeep, talking } from './upkeep-run.js';
import { takeStdout } from './mcp/stdio.js';
import {
  describeRequest,
  expireRequest,
  readRequest,
  startOracleService,
  type SubmittedRequest,
  submitRequest,
  textLabel,
  waitForResult,
} from './service.js';
import { acceptOracleKey, deployNightcastLocked, depositBond, withdrawBond } from './steps.js';
import { type Check, formatChecks, verifyDeployment } from './verify.js';

const USAGE = `usage:
  ./nightcast deploy       --network <${NETWORKS.join('|')}> --oracle <file> --operator <file> --wallet <file> [--min 60] [--max 86400] [--accept] [--proof-server-port <port>]
  ./nightcast accept-key   --network <network> --oracle <oracle secret file> --wallet <file> [--proof-server-port <port>]
  ./nightcast lock         --network <network> --maintenance-key-file <file> --wallet <file> [--proof-server-port <port>]
                           (only for contracts deployed by older versions, which locked in a second transaction)
  ./nightcast verify       --network <network> [--address <contract address>]
  ./nightcast fingerprints
  ./nightcast doctor       --network <network> [--proof-server-port <port>]
  ./nightcast wallet new   --out <file>
  ./nightcast wallet show  --network <network> --wallet <file> [--proof-server-port <port>]
  ./nightcast wallet forget --network <network> --wallet <file>
                           (set aside the wallet's saved sync state, so the next command syncs it from the start)
  ./nightcast wallet send  --network <network> --wallet <file> --to <mn_addr_... address> (--amount <NIGHT> | --all) [--confirm] [--proof-server-port <port>]
                           (send NIGHT to another wallet; without --confirm it only says what it would send. A transfer can't be undone)
  ./nightcast oracle       --network <network> --oracle <oracle secret file> --wallet <file> [--requesters <hex,...>] [--poll <seconds>] [--proof-server-port <port>]
  ./nightcast request      --network <network> --requester <requester secret file> --wallet <file> [--tag <text>] [--seed <64 hex>] [--deadline-mins 30] [--wait] [--proof-server-port <port>]
  ./nightcast status       --network <network> --id <request id>
  ./nightcast check        --network <network> --id <request id> [--tag <text> --seed <hex>]
                           (confirm a request's result from public data; with its tag and seed, also that it's the request asked for)
  ./nightcast expire       --network <network> --id <request id> --wallet <file>
  ./nightcast selftest     --network <network> --requester <requester secret file> --wallet <file> [--proof-server-port <port>]
                           (end-to-end: a request the oracle answers, checked; and one it must skip, expired)
  ./nightcast blockfrost save --network <network> [--out <file>]
  ./nightcast bond deposit  --network <network> --slots <n> --wallet <file> [--proof-server-port <port>]
                           (add n slots to the oracle's bond: each is the collateral of one request)
  ./nightcast bond withdraw --network <network> --slots <n> --oracle <oracle secret file> --wallet <file> [--proof-server-port <port>]
                           (the oracle takes n free slots back, to its payout; slots held by pending requests stay)
  ./nightcast mcp          --network <network> [--requester <requester secret file> [--wallet <file>]]
                           [--http <host:port> [--proxy-hops <n>] [--origins <a,b>]] [--per-hour 6] [--per-day 200]
                           [--prepares-per-hour 30] [--proof-server-port <port>] [--pq-record <file> --pq-build <dir>]
                           (an MCP server for AI agents: check requests and derive results. Over stdio by default, with
                           a wallet and requester it also makes requests, paid by that wallet. With --http and a requester
                           but no wallet, each caller pays its own request from its own wallet (docs/CALLER-PAYS.md);
                           --wallet with --http is only for a private server on a loopback address. See docs/MCP.md.
                           With --pq-record and --pq-build it serves a Nightcast PQ deployment instead (network/pq-oracle):
                           its record from ops/deploy.mjs and its compiled contract with keys; not with caller-pays yet)
  ./nightcast pay          --network <network> --wallet <file> --era <v8|v9> --tx <hex or @file> [--seed <64 hex>]
                           [--refund-to <mn_addr_...>] [--confirm] [--proof-server-port <port>]
                           (pay and send a request a hosted Nightcast MCP server prepared for you. It first checks the
                           transaction is only Nightcast's request, for its fee, refunding a miss to this wallet or
                           --refund-to, with your seed if given. Without --confirm it only shows what it would pay)

Deploy takes --fee <NIGHT> (what each request pays the oracle) and --collateral <NIGHT> (how much
of the oracle's bond each request sets aside, paid to the requester if it expires); both default
to 0. accept-key takes --payout <mn_addr... or hex> (where the oracle is paid; default: its wallet).

--oracle, --operator and --requester take files from \`./nightcast keygen\`. --wallet takes a
file from \`./nightcast wallet new\` (or set NIGHTCAST_WALLET_SEED). Deploy uses only the
public parts of key files, except with --accept, which needs the oracle secret.

Preprod needs a Blockfrost project id (https://blockfrost.io): save it once with
\`./nightcast blockfrost save --network preprod\`, or pass --blockfrost <file> to any
command, or set NIGHTCAST_BLOCKFROST_PROJECT_ID.`;

/** --blockfrost <file>, if given. */
let blockfrostFileArg: string | undefined;

/** The Blockfrost project id for a network that needs one, else undefined. */
const projectIdFor = (network: Network): string | undefined =>
  BLOCKFROST[network] ? blockfrostProjectId(network, blockfrostFileArg) : undefined;

/**
 * Read a line without echoing it (for pasting a project id). Falls back to
 * reading all of stdin when it isn't a terminal.
 */
const askHidden = (question: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c: string) => (data += c));
      stdin.on('end', () => resolve(data));
      stdin.on('error', reject);
      return;
    }
    process.stdout.write(question);
    let input = '';
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      process.stdout.write('\n');
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          finish();
          return resolve(input);
        }
        if (ch === '\u0003') {
          finish();
          return reject(new Error('cancelled'));
        }
        if (ch === '\u007f' || ch === '\b') input = input.slice(0, -1);
        else input += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });

type KeyFile = { role: string; secret?: string; public: unknown };

const readKeyFile = (path: string, role: string): KeyFile => {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as KeyFile;
  if (parsed.role !== role) throw new Error(`${path} is a ${parsed.role} file, expected ${role}`);
  return parsed;
};

const oraclePublicFrom = (file: KeyFile): { x: bigint; y: bigint } => {
  const pub = file.public as { x: string; y: string };
  const key = { x: BigInt(pub.x), y: BigInt(pub.y) };
  if (file.secret) {
    const derived = oraclePublicKey(parseOracleSecretKey(file.secret));
    if (derived.x !== key.x || derived.y !== key.y) throw new Error('oracle file: public key does not match its secret');
  }
  return key;
};

/** Wallet seed from --wallet <file> or NIGHTCAST_WALLET_SEED. */
const walletSeed = (file: string | undefined): string | undefined => {
  if (file) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { role?: string; seed?: string };
    if (parsed.role !== 'wallet' || !parsed.seed) throw new Error(`${file} is not a wallet file from \`./nightcast wallet new\``);
    return parsed.seed;
  }
  return process.env.NIGHTCAST_WALLET_SEED;
};

/** Wallet options that tell the user what's happening while the wallet gets ready. */
const walletOptions = (network: Network, seed: string | undefined, showAddress = false): WalletOptions => ({
  seed,
  onAddress: (address) => {
    if (!showAddress) return;
    const faucet = FAUCETS[network];
    process.stdout.write(
      `\nWallet address: ${address}\n\n` +
        (faucet ? `New wallet? You can request test NIGHT now, while it syncs: open ${faucet}\nand paste the address above.\n\n` : '') +
        `Syncing the wallet. A new wallet reads the whole chain, which can take a while;\n` +
        `progress is shown every 30 seconds...\n`,
    );
  },
  onNoFunds: (address) =>
    process.stdout.write(
      `\nThis wallet has no NIGHT yet. Get some from the ${network} faucet:\n` +
        `  1. Open ${FAUCETS[network] ?? 'the faucet for this network'}\n` +
        `  2. Paste this address: ${address}\n` +
        `  3. Complete the captcha and request tokens.\n` +
        `Waiting for the NIGHT to arrive (leave this running)...\n\n`,
    ),
  onWaitingForDust: () =>
    process.stdout.write('Registered the NIGHT for DUST (the fee token). Waiting for the first DUST...\n'),
});

const formatNight = (atoms: bigint): string => {
  const whole = atoms / 1_000_000n;
  const frac = (atoms % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
};

const networkArg = (value: string | undefined): Network => {
  if (!value || !isNetwork(value)) throw new Error(`--network must be one of ${NETWORKS.join(', ')}`);
  return value;
};

const portArg = (value: string | undefined): number | undefined => (value ? Number.parseInt(value, 10) : undefined);

/** A whole number of at least 1, from a flag. */
const countArg = (value: string, name: string): number => {
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1) throw new Error(`${name} takes a whole number of at least 1`);
  return Number(value);
};

/** How many proxies in front of an HTTP server add to X-Forwarded-For: --proxy-hops <n>, or --trust-proxy for one. */
const proxyHopsArg = (hops: string | undefined, trustProxy: boolean | undefined): number => {
  if (hops === undefined) return trustProxy ? 1 : 0;
  if (!/^\d+$/.test(hops.trim()) || Number(hops) > 10) throw new Error('--proxy-hops takes a whole number from 0 to 10');
  if (trustProxy && Number(hops) !== 1) throw new Error('--trust-proxy means --proxy-hops 1: give one or the other');
  return Number(hops);
};

const withSession = async <T>(
  network: Network,
  proofServerPort: number | undefined,
  run: (s: Session) => Promise<T>,
  /** A long-running service waits out a Blockfrost refusal (over its request limit) instead of failing. */
  opts: { service?: boolean } = {},
) => {
  const session = await connect(network, { proofServerPort, projectId: projectIdFor(network), waitForBlockfrost: opts.service === true });
  // A service that Blockfrost starts refusing must not sit there knocking (a wallet mid-sync would, for ever):
  // after five minutes of refusals it exits for a restart, and the new process waits at connect's gate.
  // The services' own checks get there first (two minutes) where they can stop cleanly.
  const guard = opts.service
    ? setInterval(() => {
        const refused = overLimitReason(meter, Date.now(), 5 * 60_000);
        if (!refused) return;
        process.stderr.write(`Stopping to wait: ${refused}.\n`);
        process.exit(RESTART);
      }, 30_000)
    : undefined;
  guard?.unref();
  try {
    return await run(session);
  } finally {
    clearInterval(guard);
    await session.shutdown().catch((e) => session.logger.warn(`shutdown: ${e}`));
  }
};

/** A read-only indexer connection for commands that need no wallet. */
/** The indexer's public data provider for a network, as Midnight.js reads it (raw, era-tagged states). */
const rawPublicDataFor = (network: Network) => {
  if (network === 'local') throw new Error('this command on `local` must run inside the same session as the deploy');
  const config = publicEndpoints(network, createLogger('warn'), projectIdFor(network));
  return indexerPublicDataProvider(config.indexer, config.indexerWS);
};

/** The same, answering decoded ledger states. */
const publicDataFor = (network: Network) => decodedPublicData(rawPublicDataFor(network));

const localFingerprintsOrNone = (): Fingerprints | undefined => {
  try {
    return localFingerprints();
  } catch {
    return undefined;
  }
};

const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

/** A wallet's own unshielded address, as the 32 bytes contracts pay to. */
const walletBytes = (wallet: { unshieldedKeystore: { getAddress(): string } }): Uint8Array => fromHex(wallet.unshieldedKeystore.getAddress());

/** An unshielded address from `mn_addr_...` or 64 hex characters. */
const parseUserAddress = (s: string): Uint8Array => {
  const h = s.trim().replace(/^0x/, '');
  if (/^[0-9a-fA-F]{64}$/.test(h)) return fromHex(h);
  let parsed: MidnightBech32m;
  try {
    parsed = MidnightBech32m.parse(s.trim());
  } catch (err) {
    throw new Error(`${s} is not an address (mn_addr_... or 64 hex characters): ${err instanceof Error ? err.message : String(err)}`);
  }
  if (parsed.type !== 'addr' || parsed.data.length !== 32) throw new Error(`${s} is not an unshielded wallet address (mn_addr_...)`);
  return Uint8Array.from(parsed.data);
};

/** NIGHT as text ("2", "0.5") to atoms. */
const nightArg = (v: string | undefined, name: string): bigint => {
  if (v === undefined) return 0n;
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(v.trim());
  if (!m) throw new Error(`${name} takes NIGHT with up to 6 decimals, e.g. 0.5`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
};

const runVerify = async (session: Session | undefined, network: Network, address?: string): Promise<boolean> => {
  const record = readRecord(network);
  if (address && address !== record.contractAddress) throw new Error(`record is for ${record.contractAddress}, not ${address}`);
  const publicConfig = () => {
    if (network === 'local') throw new Error('verify on `local` must run inside the same session as the deploy');
    const logger = createLogger('warn');
    return publicEndpoints(network, logger, projectIdFor(network));
  };
  const config = session ? session.config : publicConfig();
  const state = await readContractState(indexerPublicDataProvider(config.indexer, config.indexerWS), record.contractAddress);
  let local: Fingerprints | undefined;
  try {
    local = localFingerprints();
  } catch {
    local = undefined;
  }
  const checks = verifyDeployment(record, state, local);
  process.stdout.write(`Nightcast on ${network} at ${record.contractAddress}\n${formatChecks(checks)}\n`);
  return checks.every((c) => c.ok);
};

const main = async (argv: string[]): Promise<number> => {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      wallet: { type: 'string' },
      requester: { type: 'string' },
      'pq-record': { type: 'string' },
      'pq-build': { type: 'string' },
      requesters: { type: 'string' },
      poll: { type: 'string' },
      tag: { type: 'string' },
      seed: { type: 'string' },
      'deadline-mins': { type: 'string', default: '30' },
      wait: { type: 'boolean', default: false },
      id: { type: 'string' },
      out: { type: 'string' },
      network: { type: 'string' },
      oracle: { type: 'string' },
      operator: { type: 'string' },
      min: { type: 'string', default: '60' },
      max: { type: 'string', default: '86400' },
      accept: { type: 'boolean', default: false },
      address: { type: 'string' },
      'maintenance-key-file': { type: 'string' },
      'proof-server-port': { type: 'string' },
      to: { type: 'string' },
      amount: { type: 'string' },
      all: { type: 'boolean', default: false },
      confirm: { type: 'boolean', default: false },
      blockfrost: { type: 'string' },
      http: { type: 'string' },
      fee: { type: 'string' },
      collateral: { type: 'string' },
      payout: { type: 'string' },
      slots: { type: 'string' },
      'trust-proxy': { type: 'boolean', default: false },
      'proxy-hops': { type: 'string' },
      'prepares-per-hour': { type: 'string' },
      era: { type: 'string' },
      tx: { type: 'string' },
      'refund-to': { type: 'string' },
      origins: { type: 'string' },
      'per-hour': { type: 'string' },
      'per-day': { type: 'string' },
    },
    strict: true,
  });
  blockfrostFileArg = values.blockfrost;

  switch (command) {
    case 'fingerprints': {
      process.stdout.write(JSON.stringify({ compiler: compilerInfo(), verifierKeys: localFingerprints() }, null, 2) + '\n');
      return 0;
    }

    case 'verify': {
      return (await runVerify(undefined, networkArg(values.network), values.address)) ? 0 : 1;
    }

    case 'deploy': {
      const network = networkArg(values.network);
      if (!values.oracle || !values.operator) throw new Error(USAGE);
      const oracleFile = readKeyFile(values.oracle, 'oracle');
      const operatorFile = readKeyFile(values.operator, 'operator');
      const oracleKey = oraclePublicFrom(oracleFile);
      const operatorCommitment = String(operatorFile.public);
      if (values.accept && !oracleFile.secret) throw new Error('--accept needs the oracle secret file');
      const params = {
        oraclePublicKey: oracleKey,
        operatorCommitment: fromHex(operatorCommitment),
        minWindow: BigInt(values.min!),
        maxWindow: BigInt(values.max!),
        requestFee: nightArg(values.fee, '--fee'),
        collateralPerRequest: nightArg(values.collateral, '--collateral'),
      };
      const fingerprints = localFingerprints();

      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          session.logger.info('Deploying Nightcast, locked from the start (no admin key ever exists)...');
          const deployed = await deployNightcastLocked(providers, params);
          session.logger.info(`Deployed at ${deployed.contractAddress} (tx ${deployed.txId}); nobody can change its code`);

          const onChain = await readContractState(providers.publicDataProvider, deployed.contractAddress);
          const authority = onChain!.maintenanceAuthority;
          const record: DeploymentRecord = {
            network,
            contractAddress: deployed.contractAddress,
            deployedAt: new Date().toISOString(),
            sourceCommit: currentCommit(),
            compiler: compilerInfo(),
            parameters: {
              oraclePublicKey: { x: oracleKey.x.toString(), y: oracleKey.y.toString() },
              operatorCommitment,
              minWindow: params.minWindow.toString(),
              maxWindow: params.maxWindow.toString(),
              requestFee: params.requestFee.toString(),
              collateralPerRequest: params.collateralPerRequest.toString(),
            },
            // Locked in the deploy transaction itself, so there is no separate lock transaction.
            transactions: { deploy: deployed.txId, lockAuthority: deployed.txId },
            maintenanceAuthority: {
              committeeSize: authority.committee.length,
              threshold: authority.threshold,
              counter: authority.counter.toString(),
            },
            verifierKeys: fingerprints,
          };
          writeRecord(record);

          if (values.accept) {
            await waitForSpendableDust(wallet, session.logger);
            session.logger.info('Activating the oracle key...');
            const payout = values.payout ? parseUserAddress(values.payout) : walletBytes(wallet);
            const accepted = await acceptOracleKey(providers, deployed.contractAddress, parseOracleSecretKey(oracleFile.secret!), payout);
            record.transactions.acceptOracleKey = accepted.txId;
            writeRecord(record);
          }

          session.logger.info(`Record written to ${recordPath(network)}`);
          const ok = await runVerify(session, network);
          if (!values.accept) {
            session.logger.info(
              `Next: the oracle runs \`./nightcast accept-key --network ${network} --oracle <oracle secret file>\``,
            );
          }
          return ok || !values.accept ? 0 : 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'accept-key': {
      const network = networkArg(values.network);
      if (!values.oracle) throw new Error(USAGE);
      const oracleFile = readKeyFile(values.oracle, 'oracle');
      if (!oracleFile.secret) throw new Error(`${values.oracle} has no secret`);
      const record = readRecord(network);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          // Fees (and the bond, when withdrawn) are paid here: --payout, or this wallet.
          const payout = values.payout ? parseUserAddress(values.payout) : walletBytes(wallet);
          session.logger.info(`The oracle will be paid at ${Buffer.from(payout).toString('hex')}`);
          const accepted = await acceptOracleKey(providers, record.contractAddress, parseOracleSecretKey(oracleFile.secret!), payout);
          record.transactions.acceptOracleKey = accepted.txId;
          writeRecord(record);
          return (await runVerify(session, network)) ? 0 : 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'lock': {
      const network = networkArg(values.network);
      const file = values['maintenance-key-file'];
      if (!file) throw new Error(USAGE);
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { contractAddress: string | null; maintenanceKey: string };
      const record = readRecord(network);
      if (saved.contractAddress && saved.contractAddress !== record.contractAddress) {
        throw new Error('key file is for a different deployment');
      }
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          const state = await readContractState(providers.publicDataProvider, record.contractAddress);
          if (state && isLocked(state.maintenanceAuthority)) {
            session.logger.info('Already locked.');
          } else {
            const locked = await lockMaintenanceAuthority(providers, record.contractAddress, saved.maintenanceKey, {
              onStage: (m) => session.logger.info(m),
            });
            record.transactions.lockAuthority = locked.txId;
            record.maintenanceAuthority = {
              committeeSize: locked.authority.committee.length,
              threshold: locked.authority.threshold,
              counter: locked.authority.counter.toString(),
            };
            writeRecord(record);
          }
          rmSync(file, { force: true });
          session.logger.info(`Locked. Deleted ${file}; the key can no longer do anything.`);
          return (await runVerify(session, network)) ? 0 : 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'doctor': {
      const network = networkArg(values.network);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const c = session.config;
        process.stdout.write(
          redact(
            `\nNetwork:      ${network} (${c.networkId})\nNode:         ${c.node}\nIndexer:      ${c.indexer}\nProof server: ${c.proofServer}\n\n`,
          ) +
            (session.problems.length === 0
              ? 'Everything answered. You are ready to go.\n'
              : `Problems:\n${session.problems.map((p) => `  - ${p}`).join('\n')}\n`),
        );
        const gb = totalmem() / 1024 ** 3;
        if (gb < 5) {
          process.stdout.write(
            `\nWarning: this computer (or Ubuntu on Windows) has only ${gb.toFixed(1)} GB of memory. Paying fees on Preprod\n` +
              `can need more. On Windows, add 'memory=6GB' under [wsl2] in %UserProfile%\\.wslconfig, run 'wsl --shutdown'\n` +
              `and restart Docker Desktop (see docs/preprod-guide.md).\n`,
          );
        }
        return session.problems.length === 0 ? 0 : 1;
      });
    }

    case 'blockfrost': {
      if (positionals[0] !== 'save') throw new Error('usage: ./nightcast blockfrost save --network <network> [--out <file>]');
      const network = networkArg(values.network);
      const endpoints = BLOCKFROST[network];
      if (!endpoints) throw new Error(`${network} doesn't use Blockfrost; no project id needed`);
      const out = values.out ?? defaultBlockfrostFile(network);
      process.stdout.write(
        `Paste your Blockfrost project id for Midnight ${network} and press Enter.\n` +
          `(Nothing shows while you paste; that's on purpose.)\n`,
      );
      // Project ids are letters and digits; drop anything else a paste may carry.
      const id = (await askHidden('Project id: ')).replace(/[^A-Za-z0-9]/g, '');
      if (!id) throw new Error('nothing was pasted; run the command again');
      const res = await fetch(`${endpoints.indexer}?project_id=${encodeURIComponent(id)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"query":"{ __typename }"}',
        signal: AbortSignal.timeout(30_000),
      }).catch((err: unknown) => err as Error);
      if (res instanceof Error) {
        process.stdout.write(`Couldn't reach Blockfrost to check it (${res.message}); saving it anyway.\n`);
      } else if (!res.ok) {
        throw new Error(
          `Blockfrost refused that project id (HTTP ${res.status}). Check you copied the whole id, and that the project's ` +
            `network is Midnight ${network}. Nothing was saved.`,
        );
      }
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, id + '\n', { mode: 0o600 });
      chmodSync(out, 0o600);
      process.stdout.write(
        `${res instanceof Error ? '' : 'Blockfrost accepted it. '}Saved to ${out} (${id.length} characters; keep it private).\n` +
          `Next: ./nightcast doctor --network ${network}\n`,
      );
      return 0;
    }

    case 'wallet': {
      const sub = positionals[0];
      if (sub === 'new') {
        if (!values.out) throw new Error('usage: ./nightcast wallet new --out <file>');
        const seed = toHex(webcrypto.getRandomValues(new Uint8Array(32)));
        writeFileSync(values.out, JSON.stringify({ role: 'wallet', seed }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        process.stdout.write(
          `New wallet seed written to ${values.out} (keep it private; anyone with it can spend from the wallet).\n` +
            `Next: ./nightcast wallet show --network preprod --wallet ${values.out}\n`,
        );
        return 0;
      }
      if (sub === 'forget') {
        const network = networkArg(values.network);
        const seed = walletSeed(values.wallet);
        if (!seed) throw new Error('usage: ./nightcast wallet forget --network <network> --wallet <file>');
        const file = walletStateFile(network, seed);
        if (!existsSync(file)) {
          process.stdout.write(`This wallet has no saved state on ${network}; the next command syncs it from the start anyway.\n`);
          return 0;
        }
        // Keep the old state (renamed) rather than deleting it.
        const aside = `${file}.old-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        renameSync(file, aside);
        process.stdout.write(
          `Set the saved state aside (${aside}).\n` +
            `The next command with this wallet syncs it from the start. On Preprod that reads about 1.7 million events\n` +
            `and can take an hour or more; progress is shown every 30 seconds. Your keys and coins are not affected.\n`,
        );
        return 0;
      }
      if (sub === 'send') {
        const usage = 'usage: ./nightcast wallet send --network <network> --wallet <file> --to <mn_addr_... address> (--amount <NIGHT> | --all) [--confirm]';
        const network = networkArg(values.network);
        const seed = walletSeed(values.wallet);
        const to = values.to?.trim();
        if (!seed || !to) throw new Error(usage);
        const amount = nightArg(values.amount, '--amount');
        return withSession(network, portArg(values['proof-server-port']), async (session) => {
          // The address must be an unshielded one for this network, before the wallet is even opened.
          try {
            checkNightAddress(to, session.config.walletNetworkId);
          } catch (err) {
            throw new Error(`${to} is not a NIGHT address (mn_addr_...) on ${network}: ${err instanceof Error ? err.message : String(err)}`);
          }
          const wallet = await openWallet(session, walletOptions(network, seed));
          try {
            const from = walletAddress(wallet);
            if (from === to) throw new Error("that is this wallet's own address");
            const before = await walletBalances(wallet);
            const plan = sendPlan(before.night, { amount, all: values.all });
            process.stdout.write(
              `From:   ${from}\nTo:     ${to}\nAmount: ${formatNight(plan.atoms)} NIGHT of the wallet's ${formatNight(before.night)}; ${formatNight(plan.left)} stays\n`,
            );
            if (!values.confirm) {
              process.stdout.write('Nothing was sent. Check the address, then run it again with --confirm. A transfer can\'t be undone.\n');
              return 0;
            }
            if (before.dustCoins < 1) throw new Error('the wallet has no DUST coin free to pay the fee with: try again in a few minutes');
            const txId = await sendNight(wallet, to, plan.atoms, session.config.walletNetworkId);
            process.stdout.write(`Sent: transaction ${txId}\n`);
            // In flight, the coin it spends is out of the wallet with all its change, so the balance drops at once:
            // it has landed when nothing is booked any more and the change is back (sendLanded).
            const until = Date.now() + 10 * 60_000;
            for (;;) {
              const now = await nightNow(wallet);
              if (sendLanded(before.night, plan.atoms, now)) {
                process.stdout.write(`It landed. The wallet now holds ${formatNight(now.night)} NIGHT.\n`);
                return 0;
              }
              if (Date.now() > until) {
                process.stdout.write("The wallet hasn't shown it landing within 10 minutes. Look up the transaction before sending anything again.\n");
                return 1;
              }
              await new Promise((r) => setTimeout(r, 5_000));
            }
          } finally {
            await wallet.stop().catch(() => undefined);
          }
        });
      }
      if (sub !== 'show') throw new Error('usage: ./nightcast wallet <new|show|forget|send> ...');
      const network = networkArg(values.network);
      const seed = walletSeed(values.wallet);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, seed, true));
        try {
          const { night, dust, nightUtxos, nightRegistered, dustCoins } = await walletBalances(wallet);
          process.stdout.write(`NIGHT: ${formatNight(night)} (${night} STAR)\nDUST:  ${dust} (pays transaction fees; it builds up over time)\n`);
          process.stdout.write(`Coins: ${nightUtxos} NIGHT UTXO(s), ${nightRegistered} generating DUST; ${dustCoins} DUST coin(s)\n`);
          return 0;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'oracle': {
      const network = networkArg(values.network);
      if (!values.oracle) throw new Error(USAGE);
      const oracleFile = readKeyFile(values.oracle, 'oracle');
      if (!oracleFile.secret) throw new Error(`${values.oracle} has no secret`);
      const secretKey = parseOracleSecretKey(oracleFile.secret);
      const record = readRecord(network);
      const requesters = values.requesters?.split(',').map((r) => r.trim()).filter(Boolean);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const { night, dust } = await walletBalances(wallet);
          session.logger.info(`Wallet ${walletAddress(wallet)}: ${formatNight(night)} NIGHT, ${dust} DUST`);
          const providers = nightcastProviders(session, wallet);
          // A stuck wallet (wallet-health.ts) is fixed by a restart: exit 75 and systemd starts the oracle again.
          const health = new WalletHealth(healthOptions());
          health.walletOpen(); // open and synced: a DUST view lagging the chain counts from now on
          // The latest wallet state, for how many fees it can pay at once (NIGHTCAST_PARALLEL).
          let free = 1;
          let lastState: unknown;
          const watch = wallet.wallet.state().subscribe((s) => {
            health.see(s);
            free = freeDustCoins(s);
            lastState = s;
          });
          const tally = new OracleTally();
          const logger = talking(noticingFailures(session.logger, (msg) => health.failed(msg)), (line) => tally.see(line));
          // Every look is a Blockfrost request on Preprod (17,280 a day at 5 s): look every 15 s there
          // while nothing is waiting, and every 5 s while a request is.
          // NIGHTCAST_POLL_SECS sets it too (--poll wins), so a VM can change it in a drop-in.
          const pollSecs = values.poll !== undefined ? Number(values.poll) : process.env.NIGHTCAST_POLL_SECS ? Number(process.env.NIGHTCAST_POLL_SECS) : BLOCKFROST[network] ? 15 : 5;
          if (!(pollSecs >= 1)) throw new Error('--poll (or NIGHTCAST_POLL_SECS) must be a number of seconds, 1 or more');
          const speed = oracleSpeedFromEnv();
          const running = await startOracleService(providers, record.contractAddress, secretKey, logger, {
            pollMs: pollSecs * 1000,
            busyPollMs: Math.min(pollSecs, speed.busyPollSecs) * 1000,
            newRequestDelayMs: speed.newRequestDelaySecs * 1000,
            requesters,
            // Several answers at once (default 1), each paying from its own DUST coin.
            parallel: parallelFromEnv(),
            freeFeeCoins: () => free,
            describeFeeCoins: () => describeFeeCoins(lastState),
            // Don't spend minutes proving an answer the wallet can't pay for: restart first (below).
            beforeFulfil: () => {
              const why = health.readyToPay();
              if (why) throw new Error(`not answering yet: ${why}; restarting the oracle first`);
            },
          });
          const upkeep = upkeepConfig();
          const stopUpkeep = upkeepWanted(upkeep)
            ? startUpkeep({ config: upkeep, session, wallet, providers, contractAddress: record.contractAddress, secretKey, oracle: running.oracle, tally })
            : () => undefined;
          session.logger.info('Press Ctrl+C to stop.');
          // A pass that never finishes leaves the service running but answering nothing (16 Nov 2026:
          // upkeep stopped writing its status at 09:04 CET, and a request went unanswered for its
          // whole window). Restart when the oracle hasn't finished a look for NIGHTCAST_LOOK_STALL_MINUTES.
          const lookStallMs = minutesFromEnv(process.env.NIGHTCAST_LOOK_STALL_MINUTES, 4) * 60_000;
          let check: NodeJS.Timeout | undefined;
          const code = await new Promise<number>((resolve) => {
            process.once('SIGINT', () => resolve(0));
            process.once('SIGTERM', () => resolve(0));
            check = setInterval(() => {
              const sinceLook = Date.now() - running.lastLookAt();
              const why = health.stuck() ?? (sinceLook >= lookStallMs ? `it hasn't looked at the contract's requests for ${Math.floor(sinceLook / 60_000)} minutes` : undefined);
              const refused = overLimitReason();
              if (refused) {
                session.logger.error(`Stopping the oracle to wait: ${refused}.`);
                resolve(RESTART);
              } else if (why) {
                session.logger.error(`Restarting the oracle: ${why}.`);
                resolve(RESTART);
              }
            }, 5_000);
          });
          clearInterval(check);
          // Stopping waits for the pass in flight. If that pass never finishes, a restart would
          // hang here for ever with the service still "active" (16 Nov 2026, from 09:27 CET for
          // 2.5 hours): exit after a minute regardless. systemd starts it again.
          const deadline = setTimeout(() => {
            process.stderr.write(`The oracle didn't stop within 60 s; exiting (${code}) anyway.\n`);
            process.exit(code);
          }, 60_000);
          deadline.unref();
          stopUpkeep();
          watch.unsubscribe();
          session.logger.info('Stopping the oracle...');
          await running.stop();
          return code;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      }, { service: true });
    }

    case 'bond': {
      const network = networkArg(values.network);
      const action = positionals[0];
      if (action !== 'deposit' && action !== 'withdraw') throw new Error(USAGE);
      const record = readRecord(network);
      const slots = values.slots === undefined ? 0n : BigInt(values.slots);
      if (slots <= 0n || slots > 65_535n) throw new Error('--slots must be 1 to 65535 (one slot is the collateral of one request)');
      const oracleSk = action === 'withdraw' ? (() => {
        if (!values.oracle) throw new Error('bond withdraw needs --oracle (only the current oracle can withdraw)');
        const f = readKeyFile(values.oracle, 'oracle');
        if (!f.secret) throw new Error(`${values.oracle} has no secret`);
        return parseOracleSecretKey(f.secret);
      })() : undefined;
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          const tx =
            action === 'deposit'
              ? await depositBond(providers, record.contractAddress, slots)
              : await withdrawBond(providers, record.contractAddress, oracleSk!, slots);
          process.stdout.write(`Done (transaction ${tx.txId}).\n`);
          return (await runVerify(session, network)) ? 0 : 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'pay': {
      // Pays and sends a request a hosted Nightcast MCP server prepared (docs/CALLER-PAYS.md): checks that it
      // is only Nightcast's request call, paying Nightcast's fee and refunding a miss to this wallet (or
      // --refund-to), then this wallet balances, signs and sends it.
      const usage =
        './nightcast pay --network <network> --wallet <file> --era <v8|v9> --tx <hex or @file> [--seed <64 hex>] [--refund-to <mn_addr_...>] [--confirm] [--proof-server-port <port>]';
      const network = networkArg(values.network);
      const seed = walletSeed(values.wallet);
      if (!seed || !values.era || !values.tx) throw new Error(usage);
      const era = values.era.trim();
      if (!isPreparedEra(era)) throw new Error('--era takes the ledger era the server gave with the transaction: v8 or v9');
      const text = values.tx.startsWith('@') ? readFileSync(values.tx.slice(1), 'utf8') : values.tx;
      const hex = text.trim().replace(/^0x/, '');
      if (!/^([0-9a-fA-F]{2})+$/.test(hex)) throw new Error('--tx takes the transaction as hex (or @file holding it)');
      const bytes = fromHex(hex);
      if (values.seed !== undefined && !/^(0x)?[0-9a-fA-F]{64}$/.test(values.seed.trim())) throw new Error('--seed takes 64 hex characters');
      const requestSeed = values.seed === undefined ? undefined : fromHex(values.seed.trim().replace(/^0x/, ''));
      const record = readRecord(network);
      const requestFee = BigInt(record.parameters.requestFee ?? '0');
      const expect = { contractAddress: record.contractAddress, requestFee, ...(requestSeed ? { seed: requestSeed } : {}) };
      const refuse = (problems: string[]) => {
        if (problems.length > 0) throw new Error(`Not paying this transaction: ${problems.join('; ')}.`);
      };
      // Before any wallet opens: what this transaction does must be exactly a request to this network's contract.
      refuse(checkPreparedRequest(era, bytes, expect));
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const refundText = values['refund-to']?.trim();
        if (refundText) {
          try {
            checkNightAddress(refundText, session.config.walletNetworkId);
          } catch (err) {
            throw new Error(`--refund-to ${refundText} is not a NIGHT address (mn_addr_...) on ${network}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        const wallet = await openWallet(session, walletOptions(network, seed));
        try {
          const refundTo = refundText ? parseUserAddress(refundText) : walletBytes(wallet);
          // And a missed request must be refunded to this wallet (or the address given).
          refuse(checkPreparedRequest(era, bytes, { ...expect, refundTo }));
          process.stdout.write(
            `Contract: ${record.contractAddress} (Nightcast on ${network})\n` +
              `Call:     request (nothing else is in the transaction)\n` +
              `Fee:      ${formatNight(requestFee)} NIGHT from this wallet, plus the network fee in DUST\n` +
              `Refund:   ${refundText ?? walletAddress(wallet)}, if the oracle misses the deadline\n`,
          );
          if (!values.confirm) {
            process.stdout.write('Nothing was paid or sent. Run it again with --confirm to pay from this wallet and send it.\n');
            return 0;
          }
          const before = await walletBalances(wallet);
          if (before.night < requestFee) throw new Error(`this wallet holds ${formatNight(before.night)} NIGHT; the request needs ${formatNight(requestFee)}`);
          if (before.dustCoins < 1) throw new Error('the wallet has no DUST coin free to pay the network fee with: try again in a few minutes');
          const unbound = LedgerTransaction.fromBytes(era, 'Unbound', bytes) as unknown as Parameters<typeof wallet.balanceTx>[0];
          const finalized = await wallet.balanceTx(unbound);
          const txId = await wallet.submitTx(finalized);
          process.stdout.write(`Sent: transaction ${txId}\nFollow the request with ./nightcast check --network ${network} --id <the request id the server gave>\n`);
          return 0;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'mcp': {
      const network = networkArg(values.network);
      // A Nightcast PQ deployment (network/pq-oracle) instead of the classic contract: its record and its build.
      if (values['pq-record'] && !values['pq-build']) throw new Error('--pq-record needs --pq-build <dir> (the compiled PQ contract with its keys)');
      if (values['pq-build'] && !values['pq-record']) throw new Error('--pq-build needs --pq-record <file> (the record ops/deploy.mjs wrote)');
      const pq = values['pq-record'] ? { record: readPqRecord(values['pq-record']), build: await loadPqBuild(values['pq-build']!) } : undefined;
      if (pq && pq.record.network !== network) throw new Error(`${values['pq-record']} is a deployment on ${pq.record.network}, not ${network}`);
      const pqReader = (publicData: Parameters<typeof readContractState>[0]) =>
        cachedReader(async () => (await readContractState(publicData, pq!.record.contractAddress)) as unknown as PqStateView | null, stateCacheSecs() * 1000);
      const record = pq ? (undefined as unknown as DeploymentRecord) : readRecord(network);
      const stdioOut = values.http ? undefined : (() => {
        // stdout carries the protocol: the log and everything else go to stderr
        process.env.NIGHTCAST_LOG_FD = '2';
        return takeStdout();
      })();
      let mode: McpMode;
      if (stdioOut) mode = { kind: 'stdio', out: stdioOut };
      else {
        const m = /^(.+):(\d+)$/.exec(values.http!);
        if (!m) throw new Error('--http takes host:port, e.g. 127.0.0.1:6350');
        mode = { kind: 'http', host: m[1], port: Number(m[2]), proxyHops: proxyHopsArg(values['proxy-hops'], values['trust-proxy']), origins: values.origins?.split(',').map((x) => x.trim()).filter(Boolean) ?? [] };
      }
      const limits = {
        ...(values['per-hour'] ? { requestsPerClientHour: countArg(values['per-hour'], '--per-hour') } : {}),
        ...(values['per-day'] ? { requestsPerDay: countArg(values['per-day'], '--per-day') } : {}),
        ...(values['prepares-per-hour'] ? { preparesPerClientHour: countArg(values['prepares-per-hour'], '--prepares-per-hour') } : {}),
      };
      if (!values.requester) {
        if (values.wallet) throw new Error('--wallet needs --requester (the requester secret the requests are made with)');
        const backend = pq
          ? pqBackend(network, pq.record, pq.build, pqReader(rawPublicDataFor(network)))
          : midnightBackend(network, record, rawPublicDataFor(network));
        return runMcp({ backend, mode, logger: createLogger(), limits });
      }
      const requesterFile = readKeyFile(values.requester, pq ? 'pq-requester' : 'requester');
      if (!requesterFile.secret) throw new Error(`${values.requester} has no secret`);
      const secret = fromHex(requesterFile.secret);
      if (mode.kind === 'http' && !values.wallet) {
        if (pq) throw new Error('a Nightcast PQ server does not offer caller-pays yet: give it --wallet, on a loopback --http address');
        // A hosted server: each caller's own wallet pays its request (docs/CALLER-PAYS.md). The server holds
        // no wallet and pays nothing; it proves each request and the caller balances, signs and sends it.
        const httpMode = mode;
        return withSession(network, portArg(values['proof-server-port']), async (session) => {
          const providers = prepareProviders(session);
          const requestFee = BigInt(record.parameters.requestFee ?? '0');
          const backend = callerPaysBackend(midnightBackend(network, record, providers.publicDataProvider), {
            serverSecret: secret,
            walletNetworkId: session.config.walletNetworkId,
            prepare: async (requesterSecret, call, ttl) => {
              const tx = await prepareRequestTx(providers, record.contractAddress, requesterSecret, call, ttl);
              // The same check a caller's wallet runs (./nightcast pay): never hand out a transaction that fails it.
              const problems = checkPreparedRequest(tx.era, tx.bytes, { contractAddress: record.contractAddress, requestFee, refundTo: call.refundTo, seed: call.seed });
              if (problems.length > 0) throw new Error(`the prepared transaction failed its own check: ${problems.join('; ')}`);
              return tx;
            },
            log: (line) => session.logger.info(line),
          });
          return runMcp({ backend, mode: httpMode, logger: session.logger, limits, restartWhen: () => overLimitReason(), usage: () => meter.usage() });
        }, { service: true });
      }
      if (mode.kind === 'http' && !privateHttp(mode)) {
        throw new Error(
          '--wallet on an HTTP server is only for a private server on this machine (a loopback --http address such as 127.0.0.1, with no --proxy-hops).\n' +
            'A server others can reach lets each caller pay from their own wallet: run it without --wallet (docs/CALLER-PAYS.md).',
        );
      }
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const watchdog = new Watchdog(20, Date.now, healthOptions());
        // Serve straight away; the wallet opens in the background (minutes).
        const wallet = openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        const providers = wallet.then((w) => {
          session.logger.info(`Wallet open: requests are on (${walletAddress(w)}).`);
          watchdog.walletOpen();
          return pq ? contractProviders(session, w, pq.build.dir) : nightcastProviders(session, w);
        });
        providers.catch((e: unknown) => session.logger.error(`The wallet could not open: ${e instanceof Error ? e.message : String(e)}`));
        // Several requests in flight at once (NIGHTCAST_MCP_PARALLEL, default 1), as many as the wallet has fee coins for.
        const parallel = mcpParallelFromEnv();
        let lastState: unknown;
        void wallet.then((w) => w.wallet.state().subscribe((s) => (lastState = s))).catch(() => undefined);
        const gate = parallel > 1 ? new FeeGate(parallel, () => feeCoinsOf(lastState), (why) => session.logger.info(`A request waits: ${why}.`)) : undefined;
        if (gate) {
          session.logger.info(`Sending up to ${parallel} requests at once, as many as the wallet has DUST coins for.`);
          // Keep a DUST coin for each request in flight: register NIGHT that doesn't generate DUST yet, and split a
          // lone NIGHT UTXO by sending half of it to this wallet's own address (each registered UTXO makes a coin).
          const keepCoins = async (): Promise<void> => {
            const w = await wallet;
            const c = feeCoinsOf(lastState);
            if (c.free + c.booked >= parallel || gate.sending() > 0) return;
            const b = await walletBalances(w);
            if (b.nightRegistered < b.nightUtxos) {
              await gate.exclusive(() => registerNewNight(w, session.logger));
            } else if (b.nightUtxos < parallel && b.night >= 2_000_000n) {
              const half = b.night / 2n;
              const txId = await gate.exclusive(() => sendNight(w, walletAddress(w), half, session.config.walletNetworkId));
              session.logger.info(`Split this wallet's NIGHT for another DUST coin (${parallel} requests at once need ${parallel}): transaction ${txId}.`);
            }
          };
          let keeping = false;
          const keep = () => {
            if (keeping) return;
            keeping = true;
            keepCoins()
              .catch((err: unknown) => session.logger.warn(`Making another DUST coin failed (trying again later): ${failureText(err, 300)}`))
              .finally(() => (keeping = false));
          };
          setTimeout(keep, 2 * 60_000).unref?.();
          setInterval(keep, 10 * 60_000).unref?.();
        }
        // A send refused for want of a free coin, while others were in flight, is tried once more on its own.
        const schedule = gate
          ? async <T>(job: () => Promise<T>): Promise<T> => {
              try {
                return await gate.run(job);
              } catch (err) {
                if (!/insufficient\s*funds/i.test(failureText(err, 2000))) throw err;
                session.logger.warn('A request found no free DUST coin; sending it again once the others are done.');
                return gate.exclusive(job);
              }
            }
          : undefined;
        const requester = {
          secret,
          ...(schedule ? { schedule } : {}),
          log: (line: string) => session.logger.info(line),
          refundTo: wallet.then(walletBytes),
          onSubmitted: () => watchdog.submitted(),
          readyToSend: () => watchdog.readyToSend(),
          describe: () => {
            const age = watchdog.dustAgeSecs();
            return age === undefined ? undefined : `the wallet's DUST view is ${age} s old`;
          },
          onSubmitError: (err: unknown) => {
            session.logger.warn(`A request failed: ${failureText(err)}`);
            watchdog.failed(err);
          },
        };
        // The answers the website asks about, from the node's newest block when NIGHTCAST_NODE_STATE=1 (node-state.ts).
        // Only these reads: the requests themselves are built on the indexer's state, as before.
        const indexed = indexerPublicDataProvider(session.config.indexer, session.config.indexerWS);
        const publicData = nodeStateEnabled() ? withNodeContractState(indexed, { url: session.config.node, log: (m) => session.logger.warn(m) }) : indexed;
        if (nodeStateEnabled()) session.logger.info("Answering checks from the node's newest block (NIGHTCAST_NODE_STATE=1).");
        const backend = pq
          ? pqBackend(network, pq.record, pq.build, pqReader(publicData), { ...requester, providers })
          : midnightBackend(network, record, publicData, { ...requester, providers: providers as Promise<ReturnType<typeof nightcastProviders>> });
        if (pq) session.logger.info(`Serving Nightcast PQ at ${pq.record.contractAddress} on ${network} (oracle key ${pq.record.oracleKey.slice(0, 16)}…).`);
        // How old the wallet's DUST view is, every 10 minutes: a view going stale shows before a request meets it.
        setInterval(() => {
          const age = watchdog.dustAgeSecs();
          if (age !== undefined) session.logger.info(`The wallet's DUST view is ${age} s old.`);
        }, 10 * 60_000).unref?.();
        // The wallet's address and NIGHT on /health, so the oracle can top it up when it runs low (upkeep.ts).
        let walletInfo: { address: string; night: string } | undefined;
        void wallet
          .then((w) => {
            const address = walletAddress(w);
            w.wallet.state().subscribe((s) => {
              try {
                // Counting a coin that is being spent: mid-request the balance alone reads 0 (a wrong top-up, 12 Nov 2026).
                walletInfo = { address, night: String(nightIn(s) + pendingNightIn(s)) };
              } catch {
                // a part that hasn't started yet
              }
            });
          })
          .catch(() => undefined);
        try {
          return await runMcp({
            backend,
            mode,
            logger: session.logger,
            limits,
            watchdog,
            walletState: wallet.then((w) => w.wallet.state()),
            walletInfo: () => walletInfo,
            restartWhen: () => overLimitReason(),
            usage: () => meter.usage(),
          });
        } finally {
          await wallet.then((w) => w.stop()).catch(() => undefined);
        }
      }, { service: mode.kind === 'http' });
    }

    case 'request': {
      const network = networkArg(values.network);
      if (!values.requester) throw new Error(USAGE);
      const requesterFile = readKeyFile(values.requester, 'requester');
      if (!requesterFile.secret) throw new Error(`${values.requester} has no secret`);
      const requesterSecret = fromHex(requesterFile.secret);
      const record = readRecord(network);
      const maxMins = Number(record.parameters.maxWindow) / 60;
      const mins = Math.min(Number(values['deadline-mins']), maxMins);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          session.logger.info('Submitting a request...');
          const req = await submitRequest(providers, record.contractAddress, requesterSecret, {
            tag: values.tag,
            deadlineSecs: Math.floor(mins * 60),
            // a raffle's list fingerprint (listCommitment), or random
            seed: values.seed ? fromHex(values.seed) : undefined,
            // a missed request's fee and collateral come back to this wallet
            refundTo: walletBytes(wallet),
          });
          const tagText = values.tag ?? 'nightcast-test';
          process.stdout.write(
            `\nRequest id: ${toHex(req.id)}\nDeadline:   ${new Date(Number(req.deadline) * 1000).toISOString()}\n` +
              `Tag:        ${tagText}\nSeed:       ${toHex(req.seed)} (public; with the tag, it lets anyone check the id)\n\n`,
          );
          if (!values.wait) {
            process.stdout.write(
              `Check it with: ./nightcast check --network ${network} --id ${toHex(req.id)} --tag ${tagText} --seed ${toHex(req.seed)}\n`,
            );
            return 0;
          }
          session.logger.info('Waiting for the oracle to answer...');
          const result = await waitForResult(providers, record.contractAddress, req.id, {
            timeoutMs: (mins + 1) * 60_000,
          });
          process.stdout.write(describeRequest(req.id, result) + '\n');
          if (result?.status === Status.fulfilled) {
            const words = [0n, 1n].map((i) => toHex(pureCircuits.randomWord(result.output, i)));
            const draw = drawStarfall(toHex(result.output));
            process.stdout.write(
              `words    ${words.join(' ')}\nlotto    ${draw.numbers.join(' ')} + Moonball ${draw.moonball} (Starfall example)\n`,
            );
            const state = await readContractState(providers.publicDataProvider, record.contractAddress);
            const checks = checkRequest(record, state, req.id, result, {
              inputs: { tag: req.tag, seed: req.seed },
              deployment: false,
            });
            process.stdout.write(`\nChecks from public data:\n${formatChecks(checks)}\n`);
            return checks.every((c) => c.ok) ? 0 : 1;
          }
          return 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'check': {
      const network = networkArg(values.network);
      if (!values.id) throw new Error(USAGE);
      if (values.seed && !values.tag) throw new Error('--seed needs the --tag the request was made with');
      const record = readRecord(network);
      const id = fromHex(values.id);
      const publicDataProvider = publicDataFor(network);
      const state = await publicDataProvider.queryContractState(record.contractAddress);
      const r = await readRequest({ publicDataProvider }, record.contractAddress, id);
      const checks = checkRequest(record, state, id, r, {
        inputs: values.seed ? { tag: textLabel(values.tag!), seed: fromHex(values.seed) } : undefined,
        local: localFingerprintsOrNone(),
      });
      process.stdout.write(`Request ${values.id} on ${network}\n${formatChecks(checks)}\n`);
      if (!values.seed) process.stdout.write('(Pass --tag and --seed as well to check the id is the request that was asked for.)\n');
      return checks.every((c) => c.ok) ? 0 : 1;
    }

    case 'expire': {
      const network = networkArg(values.network);
      if (!values.id) throw new Error(USAGE);
      const record = readRecord(network);
      const id = fromHex(values.id);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          const before = await readRequest(providers, record.contractAddress, id);
          if (!before) throw new Error(`no request ${values.id}`);
          if (before.status !== Status.pending) {
            process.stdout.write(describeRequest(id, before) + '\n(Nothing to do: it is no longer pending.)\n');
            return 0;
          }
          session.logger.info('Marking the request as expired...');
          const txId = await expireRequest(providers, record.contractAddress, id);
          session.logger.info(`Expired (tx ${txId})`);
          process.stdout.write(describeRequest(id, await readRequest(providers, record.contractAddress, id)) + '\n');
          return 0;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'selftest': {
      const network = networkArg(values.network);
      if (!values.requester) throw new Error(USAGE);
      const requesterFile = readKeyFile(values.requester, 'requester');
      if (!requesterFile.secret) throw new Error(`${values.requester} has no secret`);
      const requesterSecret = fromHex(requesterFile.secret);
      const record = readRecord(network);
      const minWindow = Number(record.parameters.minWindow);
      return withSession(network, portArg(values['proof-server-port']), async (session) => {
        const log = session.logger;
        const wallet = await openWallet(session, walletOptions(network, walletSeed(values.wallet)));
        try {
          const providers = nightcastProviders(session, wallet);
          const address = record.contractAddress;
          const stateNow = () => readContractState(providers.publicDataProvider, address);
          const all: Check[] = [];

          // The deployment itself, as `verify`.
          const deployment = verifyDeployment(record, await stateNow(), localFingerprintsOrNone());
          process.stdout.write(`\nNightcast on ${network} at ${address}\n${formatChecks(deployment)}\n`);
          all.push(...deployment);

          // 1. A request the oracle answers.
          process.stdout.write('\n1/2  A request for the oracle to answer (the oracle must be running)\n');
          const answered = await submitRequest(providers, address, requesterSecret, { tag: 'nightcast-selftest', deadlineSecs: 30 * 60, refundTo: walletBytes(wallet) });
          process.stdout.write(`     id ${toHex(answered.id)}, waiting for the answer...\n`);
          const r1 = await waitForResult(providers, address, answered.id, { timeoutMs: 31 * 60_000 });
          const c1 = checkRequest(record, await stateNow(), answered.id, r1, {
            inputs: { tag: answered.tag, seed: answered.seed },
            deployment: false,
          });
          if (r1?.status === Status.pending) {
            c1.push({ name: 'answered in time', ok: false, detail: 'no answer within 30 minutes: is the oracle running?' });
          }
          process.stdout.write(`${formatChecks(c1)}\n`);
          all.push(...c1);

          // 2. A request too close to its deadline for the oracle to take, which
          //    then expires: what happens to a draw the oracle doesn't answer.
          process.stdout.write('\n2/2  A request the oracle must skip, then marked expired\n');
          let skipped: SubmittedRequest | undefined;
          for (let attempt = 0; attempt < 3 && !skipped; attempt++) {
            try {
              skipped = await submitRequest(providers, address, requesterSecret, {
                tag: 'nightcast-selftest-expire',
                deadlineSecs: minWindow + 50 + 30 * attempt,
                refundTo: walletBytes(wallet),
              });
            } catch (err) {
              // Usually the proof took long enough that the deadline was too soon by the time it landed.
              log.warn(`The short request was refused (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); trying with a little more time`);
            }
          }
          if (!skipped) {
            const c = { name: 'short request accepted', ok: false, detail: 'refused three times' };
            process.stdout.write(`${formatChecks([c])}\n`);
            all.push(c);
          } else {
            const deadline = Number(skipped.deadline);
            process.stdout.write(`     id ${toHex(skipped.id)}, deadline ${new Date(deadline * 1000).toISOString()}; waiting for it to pass...\n`);
            while (Date.now() / 1000 < deadline + 20) await sleep(5_000);
            const c2: Check[] = [];
            let r2 = await readRequest(providers, address, skipped.id);
            if (r2?.status === Status.fulfilled) {
              c2.push({
                name: 'oracle skipped the short request',
                ok: false,
                detail: 'the oracle answered it in time, so expiry was not tested; run selftest again',
              });
            } else {
              for (let attempt = 0; attempt < 5 && r2?.status === Status.pending; attempt++) {
                try {
                  await expireRequest(providers, address, skipped.id);
                } catch (err) {
                  // The chain's clock can be a little behind ours.
                  log.warn(`expire was refused (${err instanceof Error ? err.message.split('\n')[0] : String(err)}); trying again in 30 s`);
                  await sleep(30_000);
                }
                r2 = await waitForResult(providers, address, skipped.id, { pollMs: 5_000, timeoutMs: 60_000 });
              }
              c2.push(
                ...checkRequest(record, await stateNow(), skipped.id, r2, {
                  inputs: { tag: skipped.tag, seed: skipped.seed },
                  expect: 'expired',
                  deployment: false,
                }),
              );
            }
            process.stdout.write(`${formatChecks(c2)}\n`);
            all.push(...c2);
          }

          const failed = all.filter((c) => !c.ok);
          process.stdout.write(
            failed.length === 0
              ? '\nSelftest passed: answered and checked from public data, and a skipped request expired.\n'
              : `\nSelftest found ${failed.length} problem(s): ${failed.map((c) => c.name).join(', ')}\n`,
          );
          return failed.length === 0 ? 0 : 1;
        } finally {
          await wallet.stop().catch(() => undefined);
        }
      });
    }

    case 'status': {
      const network = networkArg(values.network);
      if (!values.id) throw new Error(USAGE);
      const record = readRecord(network);
      const id = fromHex(values.id);
      if (network === 'local') throw new Error('status on `local` must run inside the same session');
      const logger = createLogger('warn');
      const config = publicEndpoints(network, logger, projectIdFor(network));
      const publicDataProvider = decodedPublicData(indexerPublicDataProvider(config.indexer, config.indexerWS));
      const r = await readRequest({ publicDataProvider }, record.contractAddress, id);
      process.stdout.write(describeRequest(id, r) + '\n');
      return 0;
    }

    default:
      process.stderr.write(USAGE + '\n');
      return command ? 1 : 0;
  }
};

const invokedDirectly = (): boolean => {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/**
 * Ctrl+C: some libraries we use install their own signal handlers, which
 * stops Node's default exit. The first press asks the command to stop (the
 * oracle shuts down cleanly) and exits after 20 seconds at most; a second
 * press exits at once. Wallet progress is saved every 2 minutes regardless.
 */
const installStopKeys = (): void => {
  let presses = 0;
  const stop = () => {
    presses += 1;
    if (presses > 1) {
      process.stderr.write('\nStopped.\n');
      process.exit(130);
    }
    process.stderr.write('\nStopping... (press Ctrl+C again to stop immediately)\n');
    setTimeout(() => {
      process.stderr.write('Stopped.\n');
      process.exit(130);
    }, 20_000);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
};

if (invokedDirectly()) {
  installStopKeys();
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      process.stderr.write(redact(failureText(err)) + '\n');
      process.exit(1);
    },
  );
}

export { main };
