/**
 * MCP over HTTP (the "Streamable HTTP" transport, answering with plain JSON),
 * so agents and AI apps anywhere can use a hosted Nightcast server.
 *
 *   POST /mcp     one JSON-RPC message; the answer as application/json
 *                 (202 for a notification)
 *   GET  /health  { ok, network, contract, canRequest }
 *
 * Stateless: no sessions, no server-sent events. It binds to localhost by
 * default; put it behind a TLS proxy (Caddy) to serve it publicly, with
 * `proxyHops` so limits apply per real client: the address is the one your
 * own proxy added to X-Forwarded-For.
 *
 * Guards: a 64 kB body limit, a per-client call rate, a cap on calls in
 * flight, and an Origin check (a browser page on another site can't use it:
 * MCP's guard against DNS rebinding). Limits protect the server's time only:
 * a hosted server pays for nothing (caller-pays, docs/CALLER-PAYS.md).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { handle, type Rpc, type ServerInfo, type Tool } from './rpc.js';

export type HttpOptions = {
  host?: string;
  port: number;
  /**
   * How many proxies you run in front of this server (0: none, the default). With 1 or more, a client is the
   * address those proxies recorded in X-Forwarded-For, counted from the right.
   */
  proxyHops?: number;
  /** Browser origins allowed to call (requests without an Origin header, like agents', are always allowed). */
  origins?: string[];
  /** Tool calls per client per minute (default 60). */
  callsPerMinute?: number;
  /** Calls being answered at once, all clients (default 20). */
  inFlight?: number;
  health?: () => Record<string, unknown>;
};

const MAX_BODY = 64 * 1024;
/** Clients whose recent calls are remembered. */
const MAX_CLIENTS = 10_000;

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      // Far too big: drop the connection. Just too big: read it to the end, then say so.
      if (size > 16 * MAX_BODY) req.destroy();
      else if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => (size > MAX_BODY ? reject(Object.assign(new Error('body too large'), { status: 413 })) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });

const send = (res: ServerResponse, status: number, body?: object, headers: Record<string, string> = {}) => {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(text);
};

/**
 * The client an HTTP request comes from, for limits. Without proxies it is the connection's address. Behind
 * `proxyHops` proxies you run, it is the entry the outermost of them added to X-Forwarded-For: each proxy
 * appends the address it was connected from, so the last `proxyHops` entries were written by your proxies
 * and the one at that position is the client they saw. Entries further left come from the client itself.
 * IPv6 addresses count per /64, the block one subscriber is usually given.
 */
export const clientOf = (req: IncomingMessage, proxyHops: number): string => {
  let address = req.socket.remoteAddress ?? 'unknown';
  if (proxyHops > 0) {
    const raw = req.headers['x-forwarded-for'];
    const entries = (Array.isArray(raw) ? raw.join(',') : (raw ?? ''))
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean);
    const seen = entries[entries.length - proxyHops];
    if (seen) address = seen;
  }
  return clientKey(address);
};

/** An address as a limit key: IPv4 as it is (also when written as IPv6-mapped), IPv6 by its first 64 bits. */
export const clientKey = (address: string): string => {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(':')) return a;
  const [head, tail = ''] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  if (!a.includes('::') && left.length !== 8) return a;
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => (Number.parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
};

export const serveHttp = (tools: Tool[], info: ServerInfo, instructions: string, o: HttpOptions): Promise<Server> => {
  const perMinute = o.callsPerMinute ?? 60;
  const maxInFlight = o.inFlight ?? 20;
  // Recent calls per client, least recently seen first; bounded, so a flood of new clients can't grow it.
  const calls = new Map<string, number[]>();
  let inFlight = 0;

  const server = createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, ...(o.health?.() ?? {}) });
    if (path !== '/mcp') return send(res, 404, { error: 'not found' });
    // A page on another site must not reach this through the visitor's browser.
    const origin = req.headers.origin;
    if (origin && !(o.origins ?? []).includes(origin)) return send(res, 403, { error: 'origin not allowed' });
    if (req.method === 'GET') return send(res, 405, { error: 'this server answers POST only (no event stream)' }, { allow: 'POST' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' });

    const client = clientOf(req, o.proxyHops ?? 0);
    const now = Date.now();
    const recent = (calls.get(client) ?? []).filter((t) => t > now - 60_000);
    calls.delete(client);
    if (recent.length >= perMinute) {
      calls.set(client, recent);
      return send(res, 429, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'too many calls: slow down' } }, { 'retry-after': '30' });
    }
    recent.push(now);
    calls.set(client, recent);
    // Over the bound: drop the clients seen longest ago (their windows are the oldest), never everyone at once.
    while (calls.size > MAX_CLIENTS) calls.delete(calls.keys().next().value!);
    if (inFlight >= maxInFlight) return send(res, 503, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'busy: try again shortly' } }, { 'retry-after': '10' });

    let msg: Rpc;
    try {
      const body = await readBody(req);
      msg = JSON.parse(body) as Rpc;
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400;
      return send(res, status, { jsonrpc: '2.0', id: null, error: { code: -32700, message: status === 413 ? 'request too large' : 'parse error' } });
    }
    if (Array.isArray(msg) || typeof msg !== 'object' || msg === null || msg.jsonrpc !== '2.0') {
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'one JSON-RPC 2.0 message per request' } });
    }
    inFlight += 1;
    try {
      const answer = await handle(msg, tools, info, instructions, { client });
      if (!answer) return send(res, 202);
      return send(res, 200, answer);
    } catch (err) {
      return send(res, 500, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: err instanceof Error ? err.message : String(err) } });
    } finally {
      inFlight -= 1;
    }
  });
  server.requestTimeout = 120_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host ?? '127.0.0.1', () => resolve(server));
  });
};

/** An HTTP server only this machine can reach: a loopback address and no proxy in front. */
export const privateHttp = (mode: { host: string; proxyHops: number }): boolean =>
  mode.proxyHops === 0 && /^(127\.\d+\.\d+\.\d+|localhost|::1|\[::1\])$/i.test(mode.host);
