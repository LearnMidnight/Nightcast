import { describe, expect, it } from 'vitest';
import { newestBlock, nodeStateEnabled, readNodeState, submitAfterNodeHas, untilNodeHas, withNodeContractState, type Rpc } from '../node-state.js';

// The start of a real ledger 9 contract state as Demeter's node served it on 2 Jan 2027 ("midnight:contract-state[v8]:…").
const STATE_HEX = '6d69646e696768743a636f6e74726163742d73746174655b76385d3ae904000404040008010404049003043f';
const HASH = `0x${'ab'.repeat(32)}`;

const node = (o: { height?: number; state?: unknown; fail?: string; calls?: string[] } = {}): Rpc =>
  async (_url, method, params) => {
    o.calls?.push(method);
    if (o.fail) throw new Error(o.fail);
    if (method === 'chain_getBlockHash') return HASH;
    if (method === 'chain_getHeader') return { number: `0x${(o.height ?? 100).toString(16)}` };
    if (method === 'midnight_contractState') {
      expect(params[1]).toBe(HASH); // read at the block whose height was taken
      return o.state === undefined ? STATE_HEX : o.state;
    }
    throw new Error(`unexpected ${method}`);
  };

const indexer = (calls: string[] = []) => ({
  queryContractState: async (_a: string, config?: unknown) => {
    calls.push(`contract${config ? ':pinned' : ''}`);
    return { protocolVersion: 9, contractState: 'INDEXED', ledgerParameters: { era: 'v9' } };
  },
  queryZSwapAndContractState: async (_a: string, config?: unknown) => {
    calls.push(`zswap${config ? ':pinned' : ''}`);
    return { protocolVersion: 9, contractState: 'INDEXED', zswapChainState: 'ZSWAP', ledgerParameters: { era: 'v9' } };
  },
  watchForTxData: async (id: string) => `watched ${id}`,
});

describe('the contract from the node', () => {
  it('is off unless NIGHTCAST_NODE_STATE=1', () => {
    expect(nodeStateEnabled({})).toBe(false);
    expect(nodeStateEnabled({ NIGHTCAST_NODE_STATE: '0' })).toBe(false);
    expect(nodeStateEnabled({ NIGHTCAST_NODE_STATE: '1' })).toBe(true);
  });

  it('reads the newest block, then the state at that block', async () => {
    expect(await newestBlock('n', 1000, node({ height: 4088490 }))).toEqual({ height: 4088490, hash: HASH });
    const r = await readNodeState('n', 'c', 1000, node({ height: 7 }));
    expect(r?.height).toBe(7);
    expect(Buffer.from(r!.raw).toString('hex')).toBe(STATE_HEX);
    expect(await readNodeState('n', 'c', 1000, node({ state: null }))).toBeNull();
    await expect(readNodeState('n', 'c', 1000, node({ state: 'zz' }))).rejects.toThrow('not hex');
  });

  it("puts the node's state into unpinned reads and keeps the indexer's parameters and Zswap state", async () => {
    const p = withNodeContractState(indexer(), { url: 'n', call: node({ height: 42 }) });
    const a = (await p.queryContractState('c')) as { contractState: { era?: string }; ledgerParameters: unknown };
    expect(a.contractState).not.toBe('INDEXED');
    expect(a.contractState.era).toBe('v9');
    expect(a.ledgerParameters).toEqual({ era: 'v9' });
    const z = (await p.queryZSwapAndContractState('c')) as { contractState: unknown; zswapChainState: unknown };
    expect(z.contractState).not.toBe('INDEXED');
    expect(z.zswapChainState).toBe('ZSWAP');
    expect(p.newestHeight()).toBe(42);
  });

  it('leaves pinned reads and every other method to the indexer', async () => {
    const calls: string[] = [];
    const nodeCalls: string[] = [];
    const p = withNodeContractState(indexer(calls), { url: 'n', call: node({ calls: nodeCalls }) });
    const r = (await p.queryContractState('c', { type: 'blockHeight', blockHeight: 5 })) as { contractState: unknown };
    expect(r.contractState).toBe('INDEXED');
    expect(await p.watchForTxData('t')).toBe('watched t');
    expect(calls).toEqual(['contract:pinned']);
    expect(nodeCalls).toEqual([]);
  });

  it("uses the indexer's state when the node fails or has none, and says so once a minute", async () => {
    const said: string[] = [];
    let t = 0;
    const p = withNodeContractState(indexer(), { url: 'n', call: node({ fail: 'fetch failed' }), log: (m) => said.push(m), now: () => t });
    expect(((await p.queryContractState('c')) as { contractState: unknown }).contractState).toBe('INDEXED');
    expect(((await p.queryContractState('c')) as { contractState: unknown }).contractState).toBe('INDEXED');
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('fetch failed');
    t = 61_000;
    await p.queryContractState('c');
    expect(said).toHaveLength(2);
    const q = withNodeContractState(indexer(), { url: 'n', call: node({ state: null }) });
    expect(((await q.queryZSwapAndContractState('c')) as { contractState: unknown }).contractState).toBe('INDEXED');
    expect(q.newestHeight()).toBe(0);
  });

  it("doesn't mix a state of one ledger with the indexer's parameters of another", async () => {
    const said: string[] = [];
    const inner = { ...indexer(), queryContractState: async (_a: string, _c?: unknown) => ({ contractState: 'INDEXED', ledgerParameters: { era: 'v8' } }) };
    const p = withNodeContractState(inner, { url: 'n', call: node(), log: (m) => said.push(m) });
    expect(((await p.queryContractState('c')) as { contractState: unknown }).contractState).toBe('INDEXED');
    expect(said[0]).toContain('ledger v9');
  });

  it('gives back nothing when the indexer has no contract', async () => {
    const inner = { ...indexer(), queryContractState: async (_a: string, _c?: unknown) => null };
    const p = withNodeContractState(inner, { url: 'n', call: node() });
    expect(await p.queryContractState('c')).toBeNull();
  });
});

describe('waiting for the node transactions go to', () => {
  const heights = (...hs: number[]): Rpc => {
    let i = 0;
    return async () => ({ number: `0x${hs[Math.min(i++, hs.length - 1)].toString(16)}` });
  };

  it('waits until that node has the block', async () => {
    let waited = 0;
    const ok = await untilNodeHas('s', 10, { call: heights(8, 9, 10), sleep: async () => void waited++, now: () => 0 });
    expect(ok).toBe(true);
    expect(waited).toBe(2);
  });

  it('gives up after the time limit', async () => {
    let t = 0;
    const ok = await untilNodeHas('s', 10, { call: heights(8), maxMs: 3000, sleep: async (ms) => void (t += ms), now: () => t });
    expect(ok).toBe(false);
  });

  it('sends at once when nothing was read from the node', async () => {
    expect(await untilNodeHas('s', 0, { call: async () => { throw new Error('not asked'); } })).toBe(true);
  });

  it('holds each submission until then, and passes everything else through', async () => {
    const order: string[] = [];
    const midnight = { submitTx: async (tx: never) => (order.push(`sent ${String(tx)}`), 'id'), balanceTx: async () => 'balanced' };
    const p = submitAfterNodeHas(midnight, 's', () => 42, (m) => order.push(m), async (_u, h) => (order.push(`wait ${h}`), false));
    expect(await p.submitTx('tx' as never)).toBe('id');
    expect(await p.balanceTx()).toBe('balanced');
    expect(order[0]).toBe('wait 42');
    expect(order[1]).toContain("hasn't reached block 42");
    expect(order[2]).toBe('sent tx');
  });
});
