// Checks for agent-core.mjs, over a made-up backend: node network/threshold/ops/agent.check.mjs
import assert from 'node:assert/strict';
import { handle, tagBytes, tools } from './agent-core.mjs';

const hx = (b) => Buffer.from(b).toString('hex');
let clock = 1_000_000, paid = 0;
const store = new Map();
const backend = {
  status: async () => ({ contract: 'c'.repeat(64), serving: 3, committee: { t: 3, n: 5 }, fee: 500000n, feeText: '0.5 tNIGHT', openRequests: 1, maxOpen: 3 }),
  wallet: async () => ({ address: 'mn_addr_preview1agent', text: '200 tNIGHT' }),
  request: async (tag) => {
    paid++;
    const id = hx(tag).slice(0, 62) + String(paid).padStart(2, '0');
    store.set(id, { status: 'waiting', epoch: 3, deadline: clock + 6000, answers: 0, needed: 3, tag: hx(tag) });
    return { id, number: paid - 1, epoch: 3, deadline: clock + 6000 };
  },
  lookup: async (id) => store.get(id),
  now: () => clock,
  sleep: async () => {
    clock += 20;
    for (const q of store.values()) {
      if (q.status !== 'waiting') continue;
      q.answers++;
      if (q.answers >= q.needed) Object.assign(q, { status: 'answered', value: 'ab'.repeat(32) });
    }
  },
};
const list = tools(backend);
const call = async (name, args) => (await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, list)).result;

// The protocol
const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, list);
assert.equal(init.result.protocolVersion, '2025-03-26');
assert.match(init.result.instructions, /own wallet/);
assert.equal((await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, list)), undefined);
const names = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, list)).result.tools.map((t) => t.name);
assert.deepEqual(names, ['threshold_status', 'threshold_wallet', 'threshold_request', 'threshold_value']);
assert.equal((await handle({ jsonrpc: '2.0', id: 3, method: 'nope' }, list)).error.code, -32601);
assert.equal((await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } }, list)).error.code, -32602);
assert.equal((await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'threshold_status', arguments: [1] } }, list)).error.code, -32602);

// Tags: text up to 32 bytes, or 64 hex as bytes
assert.equal(hx(tagBytes('ab'.repeat(32))), 'ab'.repeat(32));
assert.equal(hx(tagBytes('0x' + 'CD'.repeat(32))), 'cd'.repeat(32));
assert.equal(Buffer.from(tagBytes('hello')).subarray(0, 5).toString(), 'hello');
assert.equal(tagBytes('hello').length, 32);
assert.throws(() => tagBytes('x'.repeat(33)), /at most 32 bytes/);
assert.throws(() => tagBytes(''), /a tag is needed/);

// The tools
assert.match((await call('threshold_status', {})).content[0].text, /3 of 5/);
assert.match((await call('threshold_wallet', {})).content[0].text, /mn_addr_preview1agent/);
const asked = await call('threshold_request', { tag: 'raffle-1' });
assert.equal(asked.isError, false);
const id = /request_id: ([0-9a-f]{64})/.exec(asked.content[0].text)[1];
assert.match(asked.content[0].text, /next: threshold_value/);
assert.match((await call('threshold_value', { request_id: id })).content[0].text, /waiting: 0 of 3/);
assert.equal((await call('threshold_value', { request_id: 'zz' })).isError, true);
assert.equal((await call('threshold_value', { request_id: 'ef'.repeat(32) })).isError, true);
// Waiting: the made-up committee answers one by one, and the value comes back
const waited = await call('threshold_request', { tag: 'aa'.repeat(32), wait: true, wait_minutes: 5 });
assert.match(waited.content[0].text, /status: answered\nvalue: (ab){32}/);
assert.equal(paid, 2, 'each request is paid once, from the agent\'s own wallet');
// A wait that runs out says so and points to threshold_value
backend.sleep = async () => { clock += 20; };
const short = await call('threshold_request', { tag: 'slow', wait: true, wait_minutes: 1 });
assert.match(short.content[0].text, /still waiting \(0 of 3 answers in\)/);
// A bad tag is an error the agent can read, and nothing is paid
const before = paid;
const bad = await call('threshold_request', { tag: 'y'.repeat(40) });
assert.equal(bad.isError, true);
assert.equal(paid, before);
console.log('all agent checks passed');
