// An MCP server (stdio) for an AI agent to ask the Nightcast threshold network for random values,
// paying each fee from the agent's OWN wallet (docs/AGENT.md). Each agent runs its own copy: there is no
// shared wallet to drain, and the server can never spend anyone else's money.
//
//   node network/threshold/ops/agent.mjs --network preview --wallet <the agent's wallet file>
//        [--dir <folder for its log>] [--proof-server-port 6305] [--group <n>: the group it asks, 1 if not given]
// The contract is the deployment record's (NIGHTCAST_TNET_RECORD, or deployments/<network>.json).
// Tools and protocol: agent-core.mjs. Messages go to stderr; stdout carries only MCP's JSON-RPC.

// Everything but the protocol goes to stderr, before any library is loaded.
process.env.NIGHTCAST_LOG_FD = '2';
const writeOut = process.stdout.write.bind(process.stdout);
process.stdout.write = (...a) => process.stderr.write(...a);

const { webcrypto } = await import('node:crypto');
const { homedir } = await import('node:os');
const { join } = await import('node:path');
const { createInterface } = await import('node:readline');
const { parseArgs } = await import('node:util');
const { T, hex, readRecord, say, tn } = await import('./common.mjs');
const { shareKeyOf } = await import('./threshold.mjs');
const { openRuntime } = await import('./runtime.mjs');
const { requestArgs } = await import('./group-view.mjs');
const { handle, tools } = await import('./agent-core.mjs');

const { values } = parseArgs({
  options: {
    network: { type: 'string', default: 'preview' }, wallet: { type: 'string' }, dir: { type: 'string' },
    'proof-server-port': { type: 'string', default: '6305' }, group: { type: 'string', default: '1' },
  },
});
if (!values.wallet) throw new Error('--wallet <file>: the agent\'s own wallet, which pays its fees');
const record = readRecord(values.network);
const dir = values.dir ?? join(homedir(), '.nightcast-agent');

let ready;
const rtReady = new Promise((r) => (ready = r));
let stop;
const stopped = new Promise((r) => (stop = r));
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
/** One transaction at a time from this wallet. */
let queue = Promise.resolve();
const one = (f) => { const p = queue.then(f, f); queue = p.catch(() => undefined); return p; };

const rt = async () => {
  const r = await Promise.race([rtReady, new Promise((res) => setTimeout(() => res(undefined), 5000))]);
  if (!r) throw new Error('the wallet is still catching up with the chain (the first time takes about 15 minutes): try again shortly');
  return r;
};

const backend = {
  status: async () => {
    const { read } = await rt();
    const l = await read();
    const c = l.current > 0n && l.committees.member(l.current) ? l.committees.lookup(l.current) : undefined;
    return {
      contract: record.contractAddress, serving: Number(l.current), committee: c ? { t: Number(c.t), n: Number(c.n) } : null,
      fee: l.requestFee, feeText: tn(l.requestFee), openRequests: Number(l.pending.read()), maxOpen: Number(l.maxPending),
    };
  },
  wallet: async () => {
    const { me, coinsNow, coinsText } = await rt();
    return { address: me, text: coinsText(await coinsNow()) };
  },
  request: (tag) => one(async () => {
    const { read, handle: h, call, shown, stamp, lead, meBytes, l0 } = await rt();
    const before = await read();
    if (before.current === 0n) throw new Error('no committee is serving yet: nothing would answer');
    const hr = await h(`agent-requester-${Date.now()}`, { requesterSecret: webcrypto.getRandomValues(new Uint8Array(32)), answerSecs: l0.answerSecs });
    await call(`request (fee ${tn(before.requestFee)})`, 'request', async () => hr.callTx.request(...requestArgs(before, values.group, tag, stamp(lead), { bytes: meBytes })));
    await shown((x) => x.nextRequest > before.nextRequest, 'the request');
    const l = await read();
    // Ours: the newest request with our tag and our refund address.
    let rid, q;
    for (const [id, x] of l.requests) {
      if (hex(x.tag) !== hex(tag) || hex(x.refundTo.bytes) !== hex(meBytes) || x.number < before.nextRequest) continue;
      if (!q || x.number > q.number) { rid = id; q = x; }
    }
    if (!q) throw new Error('the request landed but could not be found on the contract');
    return { id: hex(rid), number: Number(q.number), epoch: Number(q.epoch), deadline: Number(q.deadline) };
  }),
  lookup: async (id) => {
    const { read } = await rt();
    const l = await read();
    const key = fromHex(id);
    if (!l.requests.member(key)) return undefined;
    const q = l.requests.lookup(key);
    const c = l.committees.lookup(q.epoch);
    let answers = 0;
    for (let i = 1; i <= Number(c.n); i++) if (l.shares.member(shareKeyOf(q.number, i))) answers++;
    const status = q.status === T.Status.fulfilled ? 'answered' : q.voided ? 'void' : 'waiting';
    return { status, value: status === 'answered' ? hex(q.output) : undefined, epoch: Number(q.epoch), deadline: Number(q.deadline), answers, needed: Number(c.t) };
  },
  now: () => Math.floor(Date.now() / 1000),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
const list = tools(backend);

// The protocol on stdin/stdout, one JSON message per line; answered from the start, the tools wait for the wallet.
const input = createInterface({ input: process.stdin });
input.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { writeOut(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }) + '\n'); return; }
  const out = await handle(msg, list);
  if (out) writeOut(JSON.stringify(out) + '\n');
});
input.on('close', () => stop());

say(`opening the agent's wallet for the threshold network ${record.contractAddress} on ${values.network}`);
await openRuntime({
  network: values.network, proofServerPort: Number(values['proof-server-port']), walletFile: values.wallet, address: record.contractAddress,
  log: join(dir, 'calls.jsonl'), saveDir: dir, handlePrefix: 'agent',
}, async (r) => {
  ready(r);
  say(`ready: requests are paid from ${r.me}`);
  // A sign of life every two minutes, so an idle server isn't taken for a stalled one.
  const beat = setInterval(() => r.read().catch(() => undefined), 120_000);
  await stopped;
  clearInterval(beat);
});
process.exit(0);
