// The threshold network for AI agents, each paying with its own wallet (docs/AGENT.md): the MCP side
// (JSON-RPC: initialize, ping, tools/list, tools/call) and the tools, over a backend that agent.mjs gives
// (the agent's wallet and the contract). Nothing here holds a key or talks to the chain, so the tools and
// the protocol are checked without one (agent.check.mjs). The protocol part follows deploy/src/mcp/rpc.ts.
//
// Each agent runs its own copy with its own wallet: there is no shared wallet to drain, and nobody else's
// fee is ever paid. The value it gets is the threshold network's, checked by the contract like any other.

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const HEX64 = /^(0x)?[0-9a-fA-F]{64}$/;

/** A request's tag: 64 hex characters as 32 bytes (a list fingerprint, a private draw's tag), or text of up to 32 bytes. */
export const tagBytes = (v) => {
  const s = String(v ?? '').trim();
  if (!s) throw new Error('a tag is needed: text of up to 32 bytes, or 64 hex characters (a list fingerprint, a private draw\'s tag)');
  if (HEX64.test(s)) return new Uint8Array(Buffer.from(s.replace(/^0x/, ''), 'hex'));
  const b = new TextEncoder().encode(s);
  if (b.length > 32) throw new Error(`a text tag is at most 32 bytes (this one is ${b.length}): give 64 hex characters for a fingerprint`);
  const out = new Uint8Array(32);
  out.set(b);
  return out;
};

const idOf = (v) => {
  const s = String(v ?? '').trim();
  if (!HEX64.test(s)) throw new Error('request_id is the 64 hex characters a request gave');
  return s.replace(/^0x/, '').toLowerCase();
};

const lines = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');

/**
 * The tools, over `b`:
 *   b.status() -> { contract, serving, committee: { t, n } | null, fee, feeText, openRequests, maxOpen }
 *   b.request(tagBytes) -> { id, number, epoch, deadline }                (pays the fee from the agent's own wallet)
 *   b.lookup(id) -> { status: 'waiting' | 'answered' | 'void', value?, epoch, deadline, answers, needed } | undefined
 *   b.wallet() -> { address, text }
 *   b.sleep(ms), b.now() (seconds)
 */
export const tools = (b) => [
  {
    name: 'threshold_status',
    title: 'Threshold network status',
    description: 'The Nightcast threshold network this server asks: which committee is serving (how many answers make a value), the fee per request, and how many requests are open. Reads only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async () => {
      const s = await b.status();
      return {
        text: lines({
          contract: s.contract,
          'serving epoch': s.serving || 'none yet',
          committee: s.committee ? `${s.committee.t} of ${s.committee.n} (any ${s.committee.t} answers make the value; fewer can neither know it early nor stop it)` : 'none serving yet',
          'fee per request': s.feeText,
          'open requests': `${s.openRequests} of at most ${s.maxOpen}`,
        }),
      };
    },
  },
  {
    name: 'threshold_wallet',
    title: 'Your wallet',
    description: 'The wallet this server pays fees from (yours alone): its address and what it holds.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async () => {
      const w = await b.wallet();
      return { text: lines({ address: w.address, holds: w.text }) };
    },
  },
  {
    name: 'threshold_request',
    title: 'Ask for a random value',
    description:
      'Asks the threshold network for a random value, paying the fee from your own wallet. The value is fixed the moment the request is made and is checked on chain; the committee usually answers within minutes. ' +
      'For a fair draw, make the tag a fingerprint of what is being drawn (64 hex characters) before asking; for a private draw, use the SDK\'s privateTag. With wait=true it waits (up to wait_minutes, default 15) and returns the value.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'What the value is for: text of up to 32 bytes, or 64 hex characters (a fingerprint).' },
        wait: { type: 'boolean', description: 'Wait for the value (default false).' },
        wait_minutes: { type: 'number', description: 'How long to wait at most (default 15, at most 120).' },
      },
      required: ['tag'],
      additionalProperties: false,
    },
    run: async (args) => {
      const tag = tagBytes(args.tag);
      const r = await b.request(tag);
      const head = { request_id: r.id, number: r.number, 'answered by committee of epoch': r.epoch, 'to be answered by': new Date(Number(r.deadline) * 1000).toISOString() };
      if (!args.wait) return { text: lines({ ...head, next: 'threshold_value with this request_id' }) };
      const until = b.now() + 60 * Math.min(Math.max(Number(args.wait_minutes ?? 15), 1), 120);
      for (;;) {
        const q = await b.lookup(r.id);
        if (q?.status === 'answered') return { text: lines({ ...head, status: 'answered', value: q.value }) };
        if (q?.status === 'void') return { text: lines({ ...head, status: 'void: the fee goes back to your wallet when the request is settled' }), isError: true };
        if (b.now() >= until) return { text: lines({ ...head, status: `still waiting (${q?.answers ?? 0} of ${q?.needed ?? '?'} answers in)`, next: 'threshold_value with this request_id' }) };
        await b.sleep(20_000);
      }
    },
  },
  {
    name: 'threshold_value',
    title: 'A request\'s value',
    description: 'Where a request stands: waiting (and how many answers are in), answered (with its value), or void. Reads only; anyone can check any request.',
    inputSchema: { type: 'object', properties: { request_id: { type: 'string', description: 'The 64 hex characters threshold_request gave.' } }, required: ['request_id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: async (args) => {
      const id = idOf(args.request_id);
      const q = await b.lookup(id);
      if (!q) return { text: `no request ${id} on this contract`, isError: true };
      return {
        text: lines({
          request_id: id,
          status: q.status === 'answered' ? 'answered' : q.status === 'void' ? 'void (the fee goes back to the refund address when settled)' : `waiting: ${q.answers} of ${q.needed} answers in`,
          value: q.value,
          'committee of epoch': q.epoch,
          'to be answered by': new Date(Number(q.deadline) * 1000).toISOString(),
        }),
      };
    },
  },
];

export const INSTRUCTIONS =
  'Random values from the Nightcast threshold network on Midnight. A committee of operators makes each value; any threshold of them gives the same one, ' +
  'and fewer can neither know it early nor stop it. Every value is checked on chain. Fees are paid from your own wallet. ' +
  'For a fair draw, fix what is being drawn first and use its fingerprint as the tag.';

/** One JSON-RPC message in, its answer out (undefined for a notification). */
export const handle = async (msg, list, info = { name: 'nightcast-threshold', title: 'Nightcast threshold network', version: '0.1.0' }) => {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return undefined;
  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      return reply({ protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: info, instructions: INSTRUCTIONS });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: list.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const tool = list.find((t) => t.name === name);
      if (!tool) return fail(-32602, `unknown tool ${name}`);
      const args = msg.params?.arguments;
      if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) return fail(-32602, 'arguments must be an object');
      try {
        const out = await tool.run(args ?? {});
        return reply({ content: [{ type: 'text', text: out.text }], isError: out.isError ?? false });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${msg.method}`);
  }
};
