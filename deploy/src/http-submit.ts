/**
 * Send transactions to a node over plain HTTP, one request each.
 *
 * The wallet SDK sends every transaction over the node's WebSocket. Some
 * providers refuse big messages there: on 28 Dec 2026 Demeter's Midnight node
 * closed the connection on the PQ oracle's answer (`1009:: message too big`;
 * 64 KiB), while the smaller requests went through. Each failed answer also
 * left a DUST coin booked, until the oracle's wallet had none to pay with.
 *
 * NIGHTCAST_SUBMIT_URL names one or more nodes (http or https, separated by
 * commas) that transactions are sent to instead. Everything else still uses
 * NIGHTCAST_NODE_URL / NIGHTCAST_NODE_WS. The addresses are tried in order: the
 * next one is used when one can't be reached or won't take the message. A
 * node that read the transaction and refused it has given an answer, and the
 * other addresses are not asked.
 *
 * HTTP has no status updates, so `landed` (the indexer) says when the
 * transaction is on the chain. steadySubmissionService (wallet.ts) does the
 * tries and the time limits around this.
 */
import { ApiPromise, HttpProvider } from '@polkadot/api';

type Env = Record<string, string | undefined>;

/** The addresses in NIGHTCAST_SUBMIT_URL; empty when it isn't set. Throws if one isn't http or https (without repeating it: it may hold a key). */
export const submitUrls = (env: Env = process.env): string[] => {
  const urls = (env.NIGHTCAST_SUBMIT_URL ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  urls.forEach((u, i) => {
    if (!/^https?:\/\/[^\s/]+/.test(u)) throw new Error(`NIGHTCAST_SUBMIT_URL: address ${i + 1} is not an http or https address`);
  });
  return urls;
};

type Sendable = { serialize(): Uint8Array; identifiers?(): string[] };
/** Turns a serialized Midnight transaction into the extrinsic a node takes (hex). */
export type Encoder = (tx: Uint8Array) => string;

export type HttpSubmitOptions = {
  urls: string[];
  /** Resolves once the transaction is on the chain. */
  landed: (txId: string) => Promise<unknown>;
  log?: (msg: string) => void;
  /** Time limit for each HTTP request (ms, default 30 s). */
  requestMs?: number;
  /** The encoder for a node's runtime (default: from the node's own metadata). */
  encoderFor?: (url: string) => Promise<Encoder>;
};

/** The node read the call and answered with an error; anything else that goes wrong is about reaching it. */
class NodeRefusal extends Error {}

export const rpc = async (url: string, method: string, params: unknown[], ms: number): Promise<unknown> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(ms),
  });
  const text = await res.text();
  let body: { result?: unknown; error?: { code?: number; message?: string; data?: unknown } } | undefined;
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    /* a proxy's own page, not the node's answer */
  }
  if (body?.error) {
    const { code, message, data } = body.error;
    // The same wording as polkadot-js ("1010: Invalid Transaction: Custom error: 170"), which wallet.ts reads.
    const said = [code, message, data === undefined ? undefined : typeof data === 'string' ? data : JSON.stringify(data)].filter((x) => x !== undefined).join(': ');
    // 1000-1999 is the transaction pool's answer about this transaction; other codes are about the call (too big, not allowed).
    if (code !== undefined && code >= 1000 && code < 2000) throw new NodeRefusal(said);
    throw new Error(said);
  }
  if (!res.ok || !body || body.result === undefined) throw new Error(`HTTP ${res.status}`);
  return body.result;
};

/**
 * polkadot-js's HttpProvider, with every call made by `rpc` above (the process's own fetch, no headers of its own).
 * On 31 Dec 2026 the plain HttpProvider failed every call inside the LunaSpin request service ("fetch failed",
 * at once, for both addresses) while `rpc` reached the same nodes, so the encoder could never be built and no
 * transaction was sent.
 */
class RpcProvider extends HttpProvider {
  constructor(
    private readonly url: string,
    private readonly ms: number,
  ) {
    super(url);
  }
  override async send<T = unknown>(method: string, params: unknown[]): Promise<T> {
    return (await rpc(this.url, method, params, this.ms)) as T;
  }
}

export const encoderFromMetadata = async (url: string, ms = 30_000): Promise<Encoder> => {
  const api = await ApiPromise.create({ provider: new RpcProvider(url, ms), noInitWarn: true, throwOnConnect: true });
  const send = api.tx.midnight?.sendMnTransaction;
  // The registry stays usable; this only stops the api's timers.
  await api.disconnect();
  if (!send) throw new Error('the node has no midnight.sendMnTransaction call');
  return (tx) => send(`0x${Buffer.from(tx).toString('hex')}`).toHex();
};

/**
 * A submission service for steadySubmissionService's `make`. Resolves when `landed` does; the caller sets the
 * time limit. Encoders are kept per address and runtime version, so an upgrade of the network is picked up.
 */
export const httpSubmitter = (o: HttpSubmitOptions) => {
  if (o.urls.length === 0) throw new Error('no address to send transactions to');
  const ms = o.requestMs ?? 30_000;
  const encoders = new Map<string, Promise<Encoder>>();
  const encoder = async (url: string): Promise<Encoder> => {
    const version = (await rpc(url, 'state_getRuntimeVersion', [], ms)) as { specVersion?: number };
    const key = `${version.specVersion}@${url}`;
    let e = encoders.get(key);
    if (!e) {
      e = o.encoderFor ? o.encoderFor(url) : encoderFromMetadata(url, ms);
      encoders.set(key, e);
      e.catch(() => encoders.delete(key));
    }
    return e;
  };

  const submitTransaction = async (tx: unknown): Promise<unknown> => {
    const t = tx as Sendable;
    const bytes = t.serialize();
    const failed: string[] = [];
    for (const [i, url] of o.urls.entries()) {
      const where = o.urls.length > 1 ? `address ${i + 1} of ${o.urls.length}` : 'the node';
      try {
        const extrinsic = (await encoder(url))(bytes);
        await rpc(url, 'author_submitExtrinsic', [extrinsic], ms);
      } catch (err) {
        if (err instanceof NodeRefusal) throw err;
        // An error from fetch can name the address, and an address can hold a key.
        const said = (err instanceof Error ? err.message : String(err)).split(url).join('(address)').split(new URL(url).host).join('(address)');
        failed.push(`${where}: ${said}`);
        if (i + 1 < o.urls.length) o.log?.(`${where} didn't take the transaction (${said}); trying the next one`);
        continue;
      }
      const id = t.identifiers?.().at(-1);
      if (!id) return { _tag: 'Submitted' };
      await o.landed(id);
      return { _tag: 'InBlock' };
    }
    throw new Error(`no node took the transaction over HTTP (${failed.join('; ')})`);
  };
  return { submitTransaction, close: async () => undefined };
};
