import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { encoderFromMetadata, httpSubmitter, submitUrls } from '../http-submit.js';
import { steadySubmissionService } from '../wallet.js';

type Call = { method: string; params: unknown[] };
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A node's HTTP side: `submit` decides what sending a transaction answers. */
const node = async (submit: (extrinsic: string) => { status?: number; body: unknown }) => {
  const calls: Call[] = [];
  const server = createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const call = JSON.parse(b) as Call;
      calls.push(call);
      const r = call.method === 'state_getRuntimeVersion' ? { body: { result: { specVersion: 2001300 } } } : submit(call.params[0] as string);
      res.statusCode = 'status' in r && r.status ? r.status : 200;
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret-key`, calls, sent: () => calls.filter((c) => c.method === 'author_submitExtrinsic') };
};
const tx = { serialize: () => new Uint8Array([1, 2, 3]), identifiers: () => ['first', 'last'] };
const encoderFor = async () => (b: Uint8Array) => `0xee${Buffer.from(b).toString('hex')}`;
const taken = () => ({ body: { result: '0xhash' } });

describe('NIGHTCAST_SUBMIT_URL', () => {
  it('is empty when not set, and takes several addresses', () => {
    expect(submitUrls({})).toEqual([]);
    expect(submitUrls({ NIGHTCAST_SUBMIT_URL: ' http://127.0.0.1:8092 , https://node.example/x ' })).toEqual(['http://127.0.0.1:8092', 'https://node.example/x']);
  });
  it('refuses another kind of address without repeating it', () => {
    expect(() => submitUrls({ NIGHTCAST_SUBMIT_URL: 'http://ok.example,wss://key.example' })).toThrow(/address 2 is not an http or https address$/);
  });
});

describe('sending a transaction over HTTP', () => {
  it('sends the extrinsic once and waits until the chain shows the transaction', async () => {
    const n = await node(taken);
    const waited: string[] = [];
    const s = httpSubmitter({ urls: [n.url], encoderFor, landed: async (id) => waited.push(id) });
    expect(await s.submitTransaction(tx)).toEqual({ _tag: 'InBlock' });
    expect(n.sent().map((c) => c.params)).toEqual([['0xee010203']]);
    expect(waited).toEqual(['last']);
  });

  it('goes to the next address when one will not take the message or cannot be reached, and logs no address', async () => {
    const small = await node(() => ({ status: 413, body: '<html>413 Request Entity Too Large</html>' }));
    const strict = await node(() => ({ body: { error: { code: -32008, message: 'Request is too big' } } }));
    const good = await node(taken);
    const logs: string[] = [];
    const s = httpSubmitter({ urls: ['http://127.0.0.1:9/secret-key', small.url, strict.url, good.url], encoderFor, landed: async () => true, log: (m) => logs.push(m) });
    expect(await s.submitTransaction(tx)).toEqual({ _tag: 'InBlock' });
    expect(good.sent()).toHaveLength(1);
    expect(logs).toHaveLength(3);
    expect(logs[1]).toContain('HTTP 413');
    expect(logs[2]).toContain('too big');
    expect(logs.join()).not.toContain('secret-key');
  });

  it("does not ask the next address when a node refused the transaction, and keeps the node's words", async () => {
    const refuses = await node(() => ({ body: { error: { code: 1010, message: 'Invalid Transaction', data: 'Custom error: 170' } } }));
    const other = await node(taken);
    const s = httpSubmitter({ urls: [refuses.url, other.url], encoderFor, landed: async () => true });
    await expect(s.submitTransaction(tx)).rejects.toThrow('1010: Invalid Transaction: Custom error: 170');
    expect(other.calls).toHaveLength(0);
  });

  it('fails when no address takes it', async () => {
    const small = await node(() => ({ status: 413, body: 'too large' }));
    const s = httpSubmitter({ urls: [small.url], encoderFor, landed: async () => true });
    await expect(s.submitTransaction(tx)).rejects.toThrow('no node took the transaction over HTTP (the node: HTTP 413)');
  });

  it('inside steadySubmissionService: sends again when the chain never shows it, and "already imported" counts as sent', async () => {
    let n = 0;
    const pool = await node(() => (++n === 1 ? taken() : { body: { error: { code: 1013, message: 'Transaction Already Imported' } } }));
    const submitter = httpSubmitter({ urls: [pool.url], encoderFor, landed: () => new Promise(() => undefined) });
    const s = steadySubmissionService(new URL('ws://unused'), { settleMs: 0, tryMs: 200, seen: async () => false, make: () => submitter });
    expect(await s.submitTransaction(tx)).toEqual({ _tag: 'Submitted' });
    expect(pool.sent()).toHaveLength(2);
  });

  it('builds the encoder once per runtime version', async () => {
    const n = await node(taken);
    let built = 0;
    const s = httpSubmitter({ urls: [n.url], encoderFor: async () => (built++, (await encoderFor())), landed: async () => true });
    await s.submitTransaction(tx);
    await s.submitTransaction(tx);
    expect(built).toBe(1);
  });
});

describe('building the encoder from a node over HTTP', () => {
  it("asks the node through Nightcast's own HTTP call (no polkadot-js fetch) and reads its metadata", async () => {
    const { default: metadata } = await import('@polkadot/types-support/metadata/static-substrate');
    const answers: Record<string, unknown> = {
      chain_getBlockHash: `0x${'11'.repeat(32)}`,
      state_getRuntimeVersion: { specName: 'node', implName: 'node', authoringVersion: 1, specVersion: 1, implVersion: 1, apis: [], transactionVersion: 1, stateVersion: 1 },
      system_chain: 'Test',
      system_properties: {},
      rpc_methods: { methods: [] },
      state_getMetadata: metadata,
    };
    const calls: string[] = [];
    const server = createServer((req, res) => {
      let b = '';
      req.on('data', (d) => (b += d));
      req.on('end', () => {
        const call = JSON.parse(b) as Call & { id: number };
        calls.push(call.method);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(call.method in answers ? { jsonrpc: '2.0', id: call.id, result: answers[call.method] } : { jsonrpc: '2.0', id: call.id, error: { code: -32601, message: 'Method not found' } }));
      });
    });
    servers.push(server);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/secret-key`;
    // A fetch that fails the way it did on the VM for polkadot-js's own provider, but only for a request carrying its own Content-Length.
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
      if (init?.headers && Object.keys(init.headers).some((h) => h.toLowerCase() === 'content-length')) throw new TypeError('fetch failed');
      return original(input as string, init as RequestInit);
    }) as typeof fetch;
    try {
      // The static Substrate metadata has no Midnight pallet: getting this far means the api started on our calls.
      await expect(encoderFromMetadata(url, 5_000)).rejects.toThrow('the node has no midnight.sendMnTransaction call');
    } finally {
      globalThis.fetch = original;
    }
    expect(calls).toContain('state_getMetadata');
  });
});
