import { describe, it, expect } from 'vitest';
import { generateOperatorSecret, generateOracleSecretKey, NightcastSimulator, oraclePublicKey } from '@nightcast/contract';
import { checkRequest } from '../check.js';
import { compareFingerprints, onChainFingerprints } from '../fingerprints.js';
import { isLocked } from '../lock.js';
import { indexerTag, ownIndexer } from '../endpoints.js';
import { blockfrostProjectId, blockfrostServes, createLogger, nodeEndpoints, publicEndpoints, redact } from '../network.js';
import { dustStartFile, walletStateFile } from '../wallet.js';
import type { DeploymentRecord } from '../record.js';
import { type ContractStateView, verifyDeployment } from '../verify.js';

const vk = (s: string) => new TextEncoder().encode(s);

const fakeState = (opts: {
  committee: number;
  threshold: number;
  keys: Record<string, string>;
  acceptKey?: boolean;
  /** Propose a replacement key after accepting the first. */
  proposeKey?: boolean;
  sk?: bigint;
}): { state: ContractStateView; sk: bigint } => {
  const sk = opts.sk ?? generateOracleSecretKey();
  const sim = new NightcastSimulator({
    oracleSecretKey: sk,
    operatorSecret: generateOperatorSecret(),
    minWindow: 60n,
    maxWindow: 86_400n,
    acceptKey: opts.acceptKey ?? true,
  });
  if (opts.proposeKey) sim.proposeOracleKey(oraclePublicKey(generateOracleSecretKey()));
  const state: ContractStateView = {
    maintenanceAuthority: { committee: Array(opts.committee).fill('k'), threshold: opts.threshold, counter: 1n },
    operations: () => Object.keys(opts.keys),
    operation: (name) => ({ verifierKey: vk(opts.keys[name as string]) }),
    data: sim.publicState(),
  };
  return { state, sk };
};

const recordFor = (sk: bigint, verifierKeys: Record<string, string>): DeploymentRecord => {
  const pk = oraclePublicKey(sk);
  return {
    network: 'local',
    contractAddress: 'addr',
    deployedAt: '2026-10-20T00:00:00Z',
    compiler: { compiler: '0.31.1', language: '0.23.0', runtime: '0.16.0' },
    parameters: { oraclePublicKey: { x: pk.x.toString(), y: pk.y.toString() }, operatorCommitment: '00', minWindow: '60', maxWindow: '86400' },
    transactions: {},
    verifierKeys,
  };
};

describe('isLocked', () => {
  it('is true only when the threshold exceeds the committee', () => {
    expect(isLocked({ committee: [], threshold: 1, counter: 1n })).toBe(true);
    expect(isLocked({ committee: ['a'], threshold: 2, counter: 1n })).toBe(true);
    expect(isLocked({ committee: ['a'], threshold: 1, counter: 0n })).toBe(false);
    expect(isLocked({ committee: ['a', 'b'], threshold: 2, counter: 0n })).toBe(false);
  });
});

describe('fingerprints', () => {
  it('hashes on-chain verifier keys and reports differences', () => {
    const chain = onChainFingerprints({
      operations: () => ['fulfil', 'request'],
      operation: (n) => ({ verifierKey: vk(`key-${String(n)}`) }),
    });
    expect(Object.keys(chain)).toEqual(['fulfil', 'request']);
    expect(chain.fulfil).toMatch(/^[0-9a-f]{64}$/);
    expect(compareFingerprints(chain, chain)).toEqual([]);
    expect(compareFingerprints({ ...chain, expire: 'x' }, chain)).toEqual(['expire: missing']);
    expect(compareFingerprints(chain, { ...chain, request: 'y' })).toEqual([`request: y (expected ${chain.request})`]);
    expect(compareFingerprints({ fulfil: chain.fulfil }, chain)).toEqual(['request: unexpected circuit']);
  });
});

describe('verifyDeployment', () => {
  const keys = { fulfil: 'kf', request: 'kr' };
  const fps = onChainFingerprints({ operations: () => Object.keys(keys), operation: (n) => ({ verifierKey: vk(keys[n as 'fulfil']) }) });

  it('passes a locked deployment with the published keys and an active oracle key', () => {
    const { state, sk } = fakeState({ committee: 0, threshold: 1, keys });
    const checks = verifyDeployment(recordFor(sk, fps), state, fps);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });

  it('fails when the authority can still sign', () => {
    const { state, sk } = fakeState({ committee: 1, threshold: 1, keys });
    const failed = verifyDeployment(recordFor(sk, fps), state).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(['maintenance authority locked']);
  });

  it('fails when a verifier key was swapped', () => {
    const { state, sk } = fakeState({ committee: 0, threshold: 1, keys: { ...keys, fulfil: 'evil' } });
    const failed = verifyDeployment(recordFor(sk, fps), state).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(['verifier keys match the published fingerprints']);
  });

  it('fails when the oracle has not accepted its key', () => {
    const { state, sk } = fakeState({ committee: 0, threshold: 1, keys, acceptKey: false });
    const failed = verifyDeployment(recordFor(sk, fps), state).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(['oracle key accepted']);
  });

  it('reports a pending oracle key change', () => {
    const { state, sk } = fakeState({ committee: 0, threshold: 1, keys, proposeKey: true });
    const checks = verifyDeployment(recordFor(sk, fps), state);
    expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['no oracle key change pending']);
    expect(checks.find((c) => c.name === 'no oracle key change pending')?.detail).toMatch(/can take effect from/);
  });

  it('reports a missing contract', () => {
    expect(verifyDeployment(recordFor(1n, fps), null)).toEqual([
      { name: 'contract exists', ok: false, detail: 'nothing at addr' },
    ]);
  });
});

describe('Preview endpoints', () => {
  const logger = createLogger('silent');
  const indexer = { NIGHTCAST_INDEXER_URL: 'http://100.74.218.21:8089/api/v4/graphql', NIGHTCAST_INDEXER_WS: 'ws://100.74.218.21:8089/api/v4/graphql/ws' };
  const node = { NIGHTCAST_NODE_URL: 'http://100.74.218.21:9945', NIGHTCAST_NODE_WS: 'ws://100.74.218.21:9945' };

  it('are Midnight\'s own Preview node and indexer, with no project id', () => {
    const c = publicEndpoints('preview', logger, undefined, {});
    expect(new URL(c.indexer).hostname).toMatch(/preview\.midnight\.network$/);
    expect(new URL(c.node).hostname).toMatch(/preview\.midnight\.network$/);
    expect(c.networkId).toBe('preview');
  });

  it('use a node and an indexer of your own when the environment names them, alone or together', () => {
    const both = publicEndpoints('preview', logger, undefined, { ...indexer, ...node });
    expect([both.indexer, both.indexerWS, both.node, both.nodeWS]).toEqual([indexer.NIGHTCAST_INDEXER_URL, indexer.NIGHTCAST_INDEXER_WS, node.NIGHTCAST_NODE_URL, node.NIGHTCAST_NODE_WS]);
    expect(both.networkId).toBe('preview');
    const onlyNode = publicEndpoints('preview', logger, undefined, node);
    expect(onlyNode.node).toBe(node.NIGHTCAST_NODE_URL);
    expect(new URL(onlyNode.indexer).hostname).toMatch(/preview\.midnight\.network$/);
    const onlyIndexer = publicEndpoints('preview', logger, undefined, indexer);
    expect(onlyIndexer.indexer).toBe(indexer.NIGHTCAST_INDEXER_URL);
    expect(new URL(onlyIndexer.node).hostname).toMatch(/preview\.midnight\.network$/);
    expect(blockfrostServes('preview', { ...indexer, ...node })).toEqual({ indexer: false, node: false });
  });

  it('refuse half a node, or addresses of the wrong kind', () => {
    expect(() => publicEndpoints('preview', logger, undefined, { NIGHTCAST_NODE_URL: node.NIGHTCAST_NODE_URL })).toThrow(/go together/);
    expect(() => publicEndpoints('preview', logger, undefined, { NIGHTCAST_NODE_URL: 'ws://x:1', NIGHTCAST_NODE_WS: 'ws://x:1' })).toThrow(/http or https/);
    expect(() => publicEndpoints('preview', logger, undefined, { NIGHTCAST_NODE_URL: 'http://x:1', NIGHTCAST_NODE_WS: 'http://x:1' })).toThrow(/ws or wss/);
    expect(publicEndpoints('preview', logger, undefined, { NIGHTCAST_NODE_URL: 'blockfrost', NIGHTCAST_NODE_WS: 'blockfrost' }).node).toMatch(/preview\.midnight\.network/);
  });
});

describe('Blockfrost endpoints', () => {
  const logger = createLogger('silent');

  it('adds the project id to every Preprod endpoint: indexer and node are both Blockfrost\'s', () => {
    const saved = { url: process.env.NIGHTCAST_NODE_URL, ws: process.env.NIGHTCAST_NODE_WS };
    delete process.env.NIGHTCAST_NODE_URL;
    delete process.env.NIGHTCAST_NODE_WS;
    try {
      const c = publicEndpoints('preprod', logger, 'preprodABC123');
      for (const url of [c.indexer, c.indexerWS, c.node, c.nodeWS]) {
        expect(new URL(url).hostname).toMatch(/blockfrost\.io$/);
        expect(new URL(url).searchParams.get('project_id')).toBe('preprodABC123');
      }
      // Midnight's own Preprod RPC answers 410 since 23 Nov 2026
      expect(c.node).not.toContain('rpc.preprod.midnight.network');
      expect(new URL(c.indexerWS).pathname).toBe('/api/v0/ws');
      expect(c.networkId).toBe('preprod');
    } finally {
      if (saved.url !== undefined) process.env.NIGHTCAST_NODE_URL = saved.url;
      if (saved.ws !== undefined) process.env.NIGHTCAST_NODE_WS = saved.ws;
    }
  });

  it('uses another node when NIGHTCAST_NODE_URL / NIGHTCAST_NODE_WS name one, and Blockfrost\'s for "blockfrost"', () => {
    const bf = { indexer: 'https://i.blockfrost.io', indexerWS: 'wss://i.blockfrost.io', node: 'https://rpc.blockfrost.io', nodeWS: 'wss://rpc.blockfrost.io' };
    const own = nodeEndpoints(bf, 'p', { NIGHTCAST_NODE_URL: 'http://127.0.0.1:9944', NIGHTCAST_NODE_WS: 'ws://127.0.0.1:9944' });
    expect(own).toEqual({ node: 'http://127.0.0.1:9944', nodeWS: 'ws://127.0.0.1:9944' });
    const named = nodeEndpoints(bf, 'p', { NIGHTCAST_NODE_URL: 'blockfrost', NIGHTCAST_NODE_WS: 'blockfrost' });
    expect(named).toEqual(nodeEndpoints(bf, 'p', {}));
    expect(new URL(named.nodeWS).searchParams.get('project_id')).toBe('p');
  });

  it('explains how to get a project id when there is none', () => {
    expect(() => publicEndpoints('preprod', logger)).toThrow(/blockfrost save/);
  });

  describe('with an indexer of your own', () => {
    const indexer = { NIGHTCAST_INDEXER_URL: 'http://10.0.0.75:8088/api/v4/graphql', NIGHTCAST_INDEXER_WS: 'ws://10.0.0.75:8088/api/v4/graphql/ws' };
    const node = { NIGHTCAST_NODE_URL: 'http://10.0.0.75:9944', NIGHTCAST_NODE_WS: 'ws://10.0.0.75:9944' };

    it('uses it, and with a node of your own too asks nothing of Blockfrost and needs no project id', () => {
      const c = publicEndpoints('preprod', logger, undefined, { ...indexer, ...node });
      expect([c.indexer, c.indexerWS, c.node, c.nodeWS]).toEqual([indexer.NIGHTCAST_INDEXER_URL, indexer.NIGHTCAST_INDEXER_WS, node.NIGHTCAST_NODE_URL, node.NIGHTCAST_NODE_WS]);
      expect(c.networkId).toBe('preprod');
      expect(blockfrostServes('preprod', { ...indexer, ...node })).toEqual({ indexer: false, node: false });
    });

    it("still needs a project id for Blockfrost's node when only the indexer is yours, and says which is missing", () => {
      expect(() => publicEndpoints('preprod', logger, undefined, indexer)).toThrow(/the indexer is set; the node is not/);
      const c = publicEndpoints('preprod', logger, 'p', indexer);
      expect(c.indexer).toBe(indexer.NIGHTCAST_INDEXER_URL);
      expect(new URL(c.node).hostname).toMatch(/blockfrost\.io$/);
      expect(new URL(c.node).searchParams.get('project_id')).toBe('p');
      expect(blockfrostServes('preprod', indexer)).toEqual({ indexer: false, node: true });
      // and the other way round
      expect(() => publicEndpoints('preprod', logger, undefined, node)).toThrow(/the node is set; the indexer is not/);
      expect(blockfrostServes('preprod', node)).toEqual({ indexer: true, node: false });
      expect(blockfrostServes('preprod', {})).toEqual({ indexer: true, node: true });
      expect(blockfrostServes('preview', {})).toEqual({ indexer: false, node: false });
    });

    it('takes both addresses or neither, of the right kind, and "blockfrost" for the usual one', () => {
      expect(ownIndexer({})).toBeUndefined();
      expect(ownIndexer({ NIGHTCAST_INDEXER_URL: 'blockfrost', NIGHTCAST_INDEXER_WS: ' blockfrost ' })).toBeUndefined();
      expect(ownIndexer(indexer)).toEqual({ indexer: indexer.NIGHTCAST_INDEXER_URL, indexerWS: indexer.NIGHTCAST_INDEXER_WS });
      expect(() => ownIndexer({ NIGHTCAST_INDEXER_URL: indexer.NIGHTCAST_INDEXER_URL })).toThrow(/go together.*Only NIGHTCAST_INDEXER_URL is set/s);
      expect(() => ownIndexer({ NIGHTCAST_INDEXER_WS: indexer.NIGHTCAST_INDEXER_WS })).toThrow(/Only NIGHTCAST_INDEXER_WS is set/);
      expect(() => ownIndexer({ NIGHTCAST_INDEXER_URL: indexer.NIGHTCAST_INDEXER_WS, NIGHTCAST_INDEXER_WS: indexer.NIGHTCAST_INDEXER_WS })).toThrow(/NIGHTCAST_INDEXER_URL must start with http/);
      expect(() => ownIndexer({ NIGHTCAST_INDEXER_URL: indexer.NIGHTCAST_INDEXER_URL, NIGHTCAST_INDEXER_WS: indexer.NIGHTCAST_INDEXER_URL })).toThrow(/NIGHTCAST_INDEXER_WS must start with ws/);
      expect(() => ownIndexer({ NIGHTCAST_INDEXER_URL: '10.0.0.75:8088', NIGHTCAST_INDEXER_WS: indexer.NIGHTCAST_INDEXER_WS })).toThrow(/NIGHTCAST_INDEXER_URL/);
    });

    it("keeps what a wallet read from it apart from what it read from the usual indexer", () => {
      // the usual indexer: the names existing installations already have
      expect(indexerTag({})).toBe('');
      expect(walletStateFile('preprod', 'seed', {})).toMatch(/[\\/]preprod-[0-9a-f]{16}\.json$/);
      expect(dustStartFile('preprod', {})).toMatch(/[\\/]preprod-dust-ledger9-start\.json$/);
      // another indexer: its own mark, the same for the same indexer whatever follows the path
      const tag = indexerTag(indexer);
      expect(tag).toMatch(/^-at-[0-9a-f]{8}$/);
      expect(indexerTag({ ...indexer, NIGHTCAST_INDEXER_URL: `${indexer.NIGHTCAST_INDEXER_URL}/` })).toBe(tag);
      expect(indexerTag({ ...indexer, NIGHTCAST_INDEXER_URL: 'http://127.0.0.1:8088/api/v4/graphql' })).not.toBe(tag);
      expect(walletStateFile('preprod', 'seed', indexer)).toMatch(new RegExp(`[\\\\/]preprod${tag}-[0-9a-f]{16}\\.json$`));
      expect(walletStateFile('preprod', 'seed', indexer)).not.toBe(walletStateFile('preprod', 'seed', {}));
      expect(dustStartFile('preprod', indexer)).toMatch(new RegExp(`[\\\\/]preprod${tag}-dust-ledger9-start\\.json$`));
    });
  });

  it('needs no project id for Preview', () => {
    expect(publicEndpoints('preview', logger).indexer).toContain('indexer.preview.midnight.network');
  });

  it('hides project ids in text', () => {
    expect(redact('wss://x/api/v0/ws?project_id=preprodSECRET&a=1 failed')).toBe('wss://x/api/v0/ws?project_id=***&a=1 failed');
    expect(redact('see https://x?project_id=abc)')).toBe('see https://x?project_id=***)');
  });

  it('reads the project id from the environment first', () => {
    process.env.NIGHTCAST_BLOCKFROST_PROJECT_ID = ' fromEnv ';
    try {
      expect(blockfrostProjectId('preprod', '/does/not/exist')).toBe('fromEnv');
    } finally {
      delete process.env.NIGHTCAST_BLOCKFROST_PROJECT_ID;
    }
    expect(() => blockfrostProjectId('preprod', '/does/not/exist')).toThrow(/does not exist/);
  });
});

describe('output redaction', () => {
  it('hides project ids written straight to a stream, as text or bytes', async () => {
    const { redactingWrite } = await import('../redact-output.js');
    const seen: unknown[] = [];
    const write = redactingWrite(((chunk: unknown) => {
      seen.push(chunk);
      return true;
    }) as typeof process.stdout.write);
    write('RPC-CORE: disconnected from wss://rpc.x/?project_id=nightpreprodABC: 1000\n');
    write(Buffer.from('url https://x/api/v0?project_id=nightpreprodXYZ&a=1'));
    write('nothing secret here');
    expect(seen).toEqual([
      'RPC-CORE: disconnected from wss://rpc.x/?project_id=***: 1000\n',
      'url https://x/api/v0?project_id=***&a=1',
      'nothing secret here',
    ]);
  });

  it('is installed on stdout and stderr by the CLI', async () => {
    const cli = await import('node:fs').then((fs) => fs.readFileSync(new URL('../cli.ts', import.meta.url), 'utf8'));
    expect(cli.indexOf("import './redact-output.js'")).toBeLessThan(cli.indexOf("from '@midnight-ntwrk"));
  });
});

describe('wallet error messages', () => {
  // Shaped like the SDK's errors: a tagged error whose message is an object.
  const syncError = (message: unknown, cause?: unknown) =>
    Object.assign(new Error(String(message)), { _tag: 'Wallet.Sync', message, ...(cause ? { cause } : {}) });

  it('finds the reason inside an object message', async () => {
    const { describeWalletError } = await import('../explain-errors.js');
    const err = syncError({ message: 'Unexpected server response: 429', error: new Error('Too Many Requests') });
    expect(describeWalletError(err)).toBe('Unexpected server response: 429: Too Many Requests');
  });

  it('describes a closed WebSocket and a GraphQL error list', async () => {
    const { describeWalletError } = await import('../explain-errors.js');
    expect(describeWalletError(syncError({ code: 1006, reason: '' }))).toBe('connection closed (code 1006)');
    expect(describeWalletError(syncError({ errors: [{ message: 'daily request limit reached' }] }))).toBe(
      'daily request limit reached',
    );
  });

  it('shows a plain object when there is no message to read', async () => {
    const { describeWalletError } = await import('../explain-errors.js');
    expect(describeWalletError(syncError({ status: 503 }))).toBe('{ status: 503 }');
  });

  it('replaces the SDK print with one line, and counts repeats', async () => {
    const { wrapConsoleError } = await import('../explain-errors.js');
    const lines: string[] = [];
    const print = wrapConsoleError((...args: unknown[]) => lines.push(args.map(String).join(' ')));
    const err = syncError({ message: 'socket hang up' });
    for (let i = 0; i < 10; i++) print(err);
    print('something else', 42);
    expect(lines).toEqual([
      'Wallet sync problem: socket hang up. The wallet retries by itself.',
      'Wallet sync problem: socket hang up (seen 10 times; the wallet keeps retrying)',
      'something else 42',
    ]);
  });
});

describe('checkRequest', () => {
  const keys = { expire: 'ke', fulfil: 'kf', request: 'kr' };
  const fps = onChainFingerprints({ operations: () => Object.keys(keys), operation: (n) => ({ verifierKey: vk(keys[n as 'fulfil']) }) });
  const label = (t: string) => {
    const b = new Uint8Array(32);
    b.set(new TextEncoder().encode(t));
    return b;
  };
  const setup = () => {
    const sk = generateOracleSecretKey();
    const sim = new NightcastSimulator({ oracleSecretKey: sk, operatorSecret: generateOperatorSecret(), minWindow: 60n, maxWindow: 86_400n });
    const record = { ...recordFor(sk, fps), contractAddress: sim.address };
    const view = (): ContractStateView => ({
      maintenanceAuthority: { committee: [], threshold: 1, counter: 1n },
      operations: () => Object.keys(keys),
      operation: (name) => ({ verifierKey: vk(keys[name as 'fulfil']) }),
      data: sim.publicState(),
    });
    const tag = label('selftest');
    const seed = label('seed-1');
    const id = sim.request(tag, seed, BigInt(sim.now + 600));
    const lookup = () => sim.getLedger().requests.lookup(id);
    return { sk, sim, record, view, tag, seed, id, lookup };
  };
  const failing = (checks: { name: string; ok: boolean }[]) => checks.filter((c) => !c.ok).map((c) => c.name);

  it('passes a fulfilled request, including the id from its tag and seed', () => {
    const { sk, sim, record, view, tag, seed, id, lookup } = setup();
    sim.fulfil(id, { oracleSecretKey: sk });
    const checks = checkRequest(record, view(), id, lookup(), { inputs: { tag, seed }, local: fps });
    expect(failing(checks)).toEqual([]);
    expect(checks.map((c) => c.name)).toContain('id matches the tag and seed');
    expect(checks.map((c) => c.name)).toContain('input fixed by the request id');
  });

  it('notices a wrong seed, an unanswered request and a missing one', () => {
    const { sk, sim, record, view, tag, id, lookup } = setup();
    expect(failing(checkRequest(record, view(), id, lookup(), { deployment: false }))).toEqual(['answered']);
    sim.fulfil(id, { oracleSecretKey: sk });
    expect(failing(checkRequest(record, view(), id, lookup(), { inputs: { tag, seed: label('other') }, deployment: false }))).toEqual([
      'id matches the tag and seed',
    ]);
    expect(failing(checkRequest(record, view(), label('nope'), undefined, { deployment: false }))).toEqual(['request exists']);
  });

  it('checks an expired request, and says to void rather than redraw', () => {
    const { sim, record, view, id, lookup } = setup();
    sim.advance(601);
    sim.expire(id);
    expect(failing(checkRequest(record, view(), id, lookup(), { expect: 'expired', deployment: false }))).toEqual([]);
    const asFulfilled = checkRequest(record, view(), id, lookup(), { deployment: false });
    expect(asFulfilled.find((c) => c.name === 'answered')?.detail).toMatch(/voided, never redrawn/);
  });
});

describe('two-DUST-spend option (ledger 9 OutsideTimeToDismiss workaround)', () => {
  it('adds the option to a 5.x dust wallet under --root, once, and leaves unknown code alone', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, mkdtempSync: mkd, readFileSync: read, writeFileSync } = await import('node:fs');
    const { join: j } = await import('node:path');
    const { tmpdir: tmp } = await import('node:os');
    const { fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL('../../scripts/patch-dust-two-spends.mjs', import.meta.url));
    const project = mkd(j(tmp(), 'two-spends-'));
    const pkg = j(project, 'node_modules', '@midnightntwrk', 'wallet-sdk-dust-wallet');
    mkdirSync(j(pkg, 'dist', 'v2'), { recursive: true });
    const file = j(pkg, 'dist', 'v2', 'Transacting.js');
    // the two places the patch edits, as dust-wallet 5.0.0 has them
    const original = [
      'const distributeFeeAcrossInputs = (inputs, fee) => inputs.reduce(({ result, remaining }, input) => {',
      '    const deduction = remaining >= input.value ? input.value : remaining;',
      '    return { result: [...result, { ...input, value: deduction }], remaining: remaining - deduction };',
      '}, { result: [], remaining: fee }).result;',
      'const go = () => {',
      '        if (deficit <= 0n) {',
      '            return { fee, recipeInputs: distributeFeeAcrossInputs(inputs, fee - existingDust) };',
      '        }',
      '};',
      '',
    ].join('\n');
    writeFileSync(file, original);
    const run = (...args: string[]) => execFileSync(process.execPath, [script, '--root', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    run();
    const patched = read(file, 'utf8');
    expect(patched).toContain('/* nightcast: two dust spends */');
    expect(patched).toContain('NIGHTCAST_DUST_MIN_SPENDS');
    expect(patched).toContain('recipeInputs: __nightcastSpread(inputs, fee - existingDust)');
    run();
    expect(read(file, 'utf8')).toBe(patched); // once
    run('--check');
    writeFileSync(file, 'something else entirely\n');
    expect(() => run('--check')).toThrow(); // code it doesn't know: left alone, and --check says so
    expect(read(file, 'utf8')).toBe('something else entirely\n');
  });

  it('adds coins that hold DUST, largest first, and never asks an empty coin for a speck', async () => {
    const { pathToFileURL } = await import('node:url');
    const { fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL('../../scripts/patch-dust-two-spends.mjs', import.meta.url));
    const { HELPERS, NEW_BASE_CASE } = (await import(pathToFileURL(script).href)) as { HELPERS: string; NEW_BASE_CASE: string };
    expect(NEW_BASE_CASE).toContain('remaining.filter((coin) => coin.value > 0n)');
    expect(NEW_BASE_CASE).toContain('(a.value > b.value ? -1 : a.value < b.value ? 1 : 0)');

    type Coin = { id: string; value: bigint };
    const spread = new Function(
      'process',
      `const distributeFeeAcrossInputs = (inputs, fee) => inputs.reduce(({ result, remaining }, input) => {
         const deduction = remaining >= input.value ? input.value : remaining;
         return { result: [...result, { ...input, value: deduction }], remaining: remaining - deduction };
       }, { result: [], remaining: fee }).result;
       ${HELPERS}
       return __nightcastSpread;`,
    )({ env: { NIGHTCAST_DUST_MIN_SPENDS: '2' } }) as (inputs: Coin[], fee: bigint) => Coin[];
    // two coins with DUST: the first pays all but a speck, the second a speck
    expect(spread([{ id: 'a', value: 500n }, { id: 'b', value: 300n }], 100n)).toEqual([{ id: 'a', value: 99n }, { id: 'b', value: 1n }]);
    // an empty second coin can't pay a speck: the fee is spread the wallet's own way (nothing from it)
    expect(spread([{ id: 'a', value: 500n }, { id: 'b', value: 0n }], 100n)).toEqual([{ id: 'a', value: 100n }, { id: 'b', value: 0n }]);
  });

  it('adds the largest-first option where the wallet has largestFirst, also to a wallet patched before it existed', async () => {
    const { pathToFileURL, fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL('../../scripts/patch-dust-two-spends.mjs', import.meta.url));
    const m = (await import(pathToFileURL(script).href)) as {
      patchSource: (src: string) => string; MARKER: string; LARGEST_MARKER: string; SELECTION_CALL: string; NEW_SELECTION_CALL: string;
      BASE_CASE: string; SPREAD_END: string; HELPERS: string; NEW_BASE_CASE: string;
    };
    // the places the patch edits, as dust-wallet 5.1.0 has them
    const wallet = [
      'const largestFirst = (coins) => coins.filter((coin) => coin.value > 0n).toSorted((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0)).at(0);',
      'const distributeFeeAcrossInputs = (inputs, fee) => inputs.reduce(({ result, remaining }, input) => {',
      '    return { result: [...result, { ...input, value: 0n }], remaining };',
      '}, { result: [], remaining: fee }).result;',
      'const go = () => {',
      m.BASE_CASE,
      '};',
      `const pick = () => ${m.SELECTION_CALL};`,
      '',
    ].join('\n');
    const both = m.patchSource(wallet);
    expect(both).toContain(m.MARKER);
    expect(both).toContain(m.LARGEST_MARKER);
    expect(m.patchSource(both)).toBe('already');
    // patched by the version before: only the second part is added
    const before = wallet.replace(m.SPREAD_END, `${m.SPREAD_END}${m.HELPERS}`).replace(m.BASE_CASE, m.NEW_BASE_CASE);
    const upgraded = m.patchSource(before);
    expect(upgraded).toContain(m.LARGEST_MARKER);
    expect(upgraded.split(m.MARKER).length).toBe(before.split(m.MARKER).length);
    // a wallet without largestFirst (5.0) gets the first option only
    expect(m.patchSource(wallet.replace(/^const largestFirst.*$/m, ''))).not.toContain(m.LARGEST_MARKER);

    // the switch: the wallet's own order unless NIGHTCAST_DUST_LARGEST_FIRST=1
    const choose = (env: Record<string, string>) =>
      new Function('process', 'largestFirst', 'selectWithLargestFirstRetry', 'select', `return ${m.NEW_SELECTION_CALL};`).call(
        { getCoinSelection: () => 'configured' },
        { env },
        'largest',
        (_select: unknown, chosen: unknown) => chosen,
        undefined,
      );
    expect(choose({})).toBe('configured');
    expect(choose({ NIGHTCAST_DUST_LARGEST_FIRST: '0' })).toBe('configured');
    expect(choose({ NIGHTCAST_DUST_LARGEST_FIRST: '1' })).toBe('largest');
  });

  it('lets up to 8 coins be asked for, and raises a wallet patched while the most was 4', async () => {
    const { pathToFileURL, fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL('../../scripts/patch-dust-two-spends.mjs', import.meta.url));
    const m = (await import(pathToFileURL(script).href)) as {
      patchSource: (src: string) => string; MAX_SPENDS: number; OLD_CAP_LINE: string; CAP_LINE: string;
      BASE_CASE: string; SPREAD_END: string; HELPERS: string; NEW_BASE_CASE: string;
    };
    expect(m.MAX_SPENDS).toBe(8);
    expect(m.HELPERS).toContain(m.CAP_LINE);
    expect(m.HELPERS).not.toContain(m.OLD_CAP_LINE);
    const wanted = (value: string | undefined) =>
      (new Function('process', 'distributeFeeAcrossInputs', `${m.HELPERS}\nreturn __nightcastMinSpends();`) as (p: unknown, d: unknown) => number)(
        { env: value === undefined ? {} : { NIGHTCAST_DUST_MIN_SPENDS: value } },
        undefined,
      );
    expect([undefined, '1', '3', '6', '8', '12', 'many'].map(wanted)).toEqual([1, 1, 3, 6, 8, 8, 1]);

    // a dust wallet as the patch left it while the most was 4: only that line changes, once
    const wallet = [
      'const distributeFeeAcrossInputs = (inputs, fee) => inputs.reduce(({ result, remaining }, input) => {',
      '    return { result: [...result, { ...input, value: 0n }], remaining };',
      '}, { result: [], remaining: fee }).result;',
      'const go = () => {',
      m.BASE_CASE,
      '};',
      '',
    ].join('\n');
    const now = m.patchSource(wallet);
    const before = now.replace(m.CAP_LINE, m.OLD_CAP_LINE);
    expect(before).not.toBe(now);
    expect(m.patchSource(before)).toBe(now);
    expect(m.patchSource(now)).toBe('already');
  });
});

describe('dust fee-loop patch for other projects', () => {
  it('patches the dust wallet under a --root folder, once', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, mkdtempSync: mkd, readFileSync: read, writeFileSync } = await import('node:fs');
    const { join: j } = await import('node:path');
    const { tmpdir: tmp } = await import('node:os');
    const { fileURLToPath } = await import('node:url');
    const project = mkd(j(tmp(), 'consumer-'));
    const dist = j(project, 'node_modules', '@midnight-ntwrk', 'wallet-sdk-dust-wallet', 'dist', 'v1');
    mkdirSync(dist, { recursive: true });
    const file = j(dist, 'Transacting.js');
    writeFileSync(
      file,
      "const recipe = (currentFee) => fromEntry('dust', currentFee); // computeBalancingRecipe\n" +
        'const spread = (recipeInputs, currentFee) => distributeFeeAcrossInputs(recipeInputs, currentFee);\n',
    );
    const script = fileURLToPath(new URL('../../scripts/patch-dust-fee-loop.mjs', import.meta.url));
    execFileSync(process.execPath, [script, '--quiet', '--root', project, '--root', project]);
    const patched = read(file, 'utf8');
    expect(patched).toContain('/* nightcast: dust fee-loop fix */ /* nightcast: minimum dust fee */ (currentFee > 0n ? -currentFee : currentFee < 0n ? currentFee : -1n)');
    expect(patched).toContain('distributeFeeAcrossInputs(recipeInputs, currentFee > 0n ? currentFee : 1n)');
    execFileSync(process.execPath, [script, '--check', '--root', project]);
    expect(read(file, 'utf8')).toBe(patched);
  });

  it('leaves dust wallet 5.x (wallet SDK 2, fixed upstream) alone and passes --check', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, mkdtempSync: mkd, readFileSync: read, writeFileSync } = await import('node:fs');
    const { join: j } = await import('node:path');
    const { tmpdir: tmp } = await import('node:os');
    const { fileURLToPath } = await import('node:url');
    const project = mkd(j(tmp(), 'consumer-'));
    const pkg = j(project, 'node_modules', '@midnightntwrk', 'wallet-sdk-dust-wallet');
    mkdirSync(j(pkg, 'dist'), { recursive: true });
    writeFileSync(j(pkg, 'package.json'), JSON.stringify({ name: '@midnightntwrk/wallet-sdk-dust-wallet', version: '5.0.0' }));
    const file = j(pkg, 'dist', 'Transacting.js');
    const original = 'const recipe = (currentFee) => somethingElse(currentFee); // computeBalancingRecipe\n';
    writeFileSync(file, original);
    const script = fileURLToPath(new URL('../../scripts/patch-dust-fee-loop.mjs', import.meta.url));
    execFileSync(process.execPath, [script, '--check', '--root', project]);
    expect(read(file, 'utf8')).toBe(original);
  });
});

describe('agent support', () => {
  it('finds every message in an error, including one behind a symbol key (Effect\'s FiberFailure)', async () => {
    const { errorMessages } = await import('../wallet.js');
    const inner = new Error('disconnected from wss://node: 1006:: Abnormal Closure');
    const tagged = Object.assign(new Error('Transaction submission error'), { cause: { _tag: 'SubmissionError', message: 'Transaction submission error', cause: inner } });
    const failure = Object.assign(new Error('(FiberFailure) SubmissionError: Transaction submission error\n    at file:///x.js:1:1'), { [Symbol.for('effect/Runtime/FiberFailure/Cause')]: { _tag: 'Fail', error: tagged } });
    expect(errorMessages(failure)).toEqual(['(FiberFailure) SubmissionError: Transaction submission error', 'Transaction submission error', 'disconnected from wss://node: 1006:: Abnormal Closure']);
    expect(errorMessages('plain')).toEqual(['plain']);
  });

  it('sends a transaction steadily: a fresh connection per try, a time limit, and the chain or the node already having it counts', async () => {
    const { steadySubmissionService } = await import('../wallet.js');
    const tx = { identifiers: () => ['a', 'tx-1'] };
    const url = new URL('wss://node.example');
    const made: string[] = [];
    const service = (answer: () => Promise<unknown>) => ({ submitTransaction: answer, close: async () => void made.push('closed') });
    const hangs = () => new Promise<never>(() => undefined);
    const logs: string[] = [];

    // the first try hangs, the second gets through
    let n = 0;
    const s1 = steadySubmissionService(url, { settleMs: 0, tryMs: 20, log: (m) => logs.push(m), make: () => (made.push('made'), service(++n === 1 ? hangs : async () => ({ _tag: 'InBlock' }))) });
    expect(await s1.submitTransaction(tx, 'Finalized')).toEqual({ _tag: 'InBlock' });
    // and the next connection is made ahead of time, ready for the next transaction
    expect(made).toEqual(['made', 'closed', 'made', 'closed', 'made']);
    expect(logs[0]).toMatch(/no answer from the node within 0 s.*trying again on a fresh connection \(2 of 3\)/);

    // a new connection is given time to settle before it sends (#327: a send right after
    // it's made goes out on a closing socket); the one made ahead of time is ready sooner
    let clock = 1_000;
    const waits: number[] = [];
    const s0 = steadySubmissionService(url, {
      settleMs: 8_000,
      now: () => clock,
      sleep: async (ms) => void (waits.push(ms), (clock += ms)),
      make: () => service(async () => ({ _tag: 'InBlock' })),
    });
    await s0.submitTransaction(tx);
    clock += 3_000; // the next purchase comes along 3 s later
    await s0.submitTransaction(tx);
    expect(waits).toEqual([8_000, 5_000]);

    // the node says it already has it: sent
    const s2 = steadySubmissionService(url, { settleMs: 0, tryMs: 20, make: () => service(async () => Promise.reject(new Error('submission failed', { cause: new Error('1013: Transaction Already Imported') }))) });
    expect(await s2.submitTransaction(tx)).toEqual({ _tag: 'Submitted' });

    // the answer was lost but the chain has it
    const seen: string[] = [];
    const s3 = steadySubmissionService(url, { settleMs: 0, tryMs: 20, seen: async (id) => (seen.push(id), true), make: () => service(hangs) });
    expect(await s3.submitTransaction(tx)).toEqual({ _tag: 'InBlock' });
    expect(seen).toEqual(['tx-1']);

    // the node refuses it: no point sending it again, the refusal goes straight back
    let tries = 0;
    const refusal = new Error('Transaction submission error', { cause: new Error('1010: Invalid Transaction: Custom error: 170') });
    const s4 = steadySubmissionService(url, { settleMs: 0, tries: 3, tryMs: 20, seen: async () => false, make: () => service(async () => (tries++, Promise.reject(refusal))) });
    await expect(s4.submitTransaction(tx)).rejects.toBe(refusal);
    expect(tries).toBe(1);

    // never gets through on the connection: the last error, after every try
    tries = 0;
    const s5 = steadySubmissionService(url, { settleMs: 0, tries: 2, tryMs: 20, seen: async () => false, make: () => service(async () => (tries++, Promise.reject(new Error('disconnected from wss://node: 1006:: Abnormal Closure')))) });
    await expect(s5.submitTransaction(tx)).rejects.toThrow('1006:: Abnormal Closure');
    expect(tries).toBe(2);
  });

  it("gives a wallet's address from its seed without the network", async () => {
    const { walletAddressOf } = await import('../network.js');
    const seed = 'ab'.repeat(32);
    const a = walletAddressOf('preprod', seed);
    expect(a).toMatch(/^mn_addr_preprod1[0-9a-z]+$/);
    expect(walletAddressOf('preprod', seed)).toBe(a);
    expect(walletAddressOf('preview', seed)).toMatch(/^mn_addr_preview1/);
    expect(walletAddressOf('preprod', 'cd'.repeat(32))).not.toBe(a);
  });
});
