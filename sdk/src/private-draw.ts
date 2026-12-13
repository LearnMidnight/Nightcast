/**
 * Private draws (docs/PRIVATE-DRAWS.md, from docs/SHIELDED.md section 6): a draw whose result only
 * the people holding its salt can read, while staying checkable against the public Nightcast value.
 *
 * 1. The organiser makes a secret salt and puts a commitment to it in the request's tag, with the
 *    draw's data (its entrant list's fingerprint, say): {@link privateTag}. So the salt is fixed
 *    before the value exists, and can't be chosen after seeing it.
 * 2. The value comes out public, as every Nightcast value does.
 * 3. The draw's randomness is SHA-256 of the value and the salt ({@link privateRandomness}): give
 *    it to `pick`, `pickMany`, `shuffle` and the rest in place of the value. Without the salt, the
 *    public value says nothing about the result.
 * 4. Anyone given the salt (the entrants, say) checks the draw with {@link checkPrivateDraw}: the
 *    tag on chain must be the one made from the draw's data and that salt, and the randomness then
 *    follows from the public value. A public draw simply publishes its salt.
 *
 * Nothing here changes a Nightcast contract, and it works with any of them (v1, the threshold
 * network, a consuming contract's own tag) and with public or shielded fees. Only SHA-256 is used.
 *
 * What stays public: that a request was made, when, by which wallet or contract (unless the fee is
 * shielded), its tag (which reveals nothing without the salt) and the value. What the salt hides:
 * the result, and the draw's data if only its fingerprint goes into the tag.
 */
import { createHash, timingSafeEqual, webcrypto } from 'node:crypto';

const DOMAIN = {
  salt: 'nightcast:private-draw:salt:v1',
  data: 'nightcast:private-draw:data:v1',
  tag: 'nightcast:private-draw:tag:v1',
  value: 'nightcast:private-draw:value:v1',
} as const;

const sha256 = (...parts: (Uint8Array | string)[]): Uint8Array => {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? Buffer.from(p, 'utf8') : p);
  return new Uint8Array(h.digest());
};

/** Bytes from 32 bytes or 64 hex characters (an optional 0x prefix is fine). */
const bytes32 = (v: Uint8Array | string, what = 'value'): Uint8Array => {
  if (typeof v !== 'string') {
    if (v.length !== 32) throw new RangeError(`${what} is 32 bytes, not ${v.length}`);
    return v;
  }
  const h = v.startsWith('0x') ? v.slice(2) : v;
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new RangeError(`${what} is 64 hex characters`);
  return new Uint8Array(Buffer.from(h, 'hex'));
};

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

/** A new secret salt for a private draw: 32 random bytes. Keep it, and give it only to those who may read the result. */
export const newDrawSalt = (): Uint8Array => webcrypto.getRandomValues(new Uint8Array(32));

/** The commitment to a salt that goes (inside the tag) on chain: SHA-256(domain, salt). */
export const saltCommitment = (salt: Uint8Array | string): Uint8Array => sha256(DOMAIN.salt, bytes32(salt, 'a salt'));

/**
 * A fingerprint of the draw's data: SHA-256(domain, data). Give the data as bytes or text (for an
 * entrant list, its `listCommitment`); only this fingerprint goes into the tag.
 */
export const drawDataFingerprint = (data: Uint8Array | string): Uint8Array => sha256(DOMAIN.data, data);

/**
 * The request's tag for a private draw: SHA-256(domain, fingerprint of the draw's data, the salt's
 * commitment). 32 bytes: use it as the request's tag (or seed). It commits the draw to its data
 * and its salt before the value exists, and reveals neither.
 */
export const privateTag = (data: Uint8Array | string, salt: Uint8Array | string): Uint8Array =>
  sha256(DOMAIN.tag, drawDataFingerprint(data), saltCommitment(salt));

/**
 * The private draw's randomness: SHA-256(domain, value, salt). Use it wherever the value would go
 * (`pick(randomness, entrants)` and so on). Without the salt, the public value gives no hint of it.
 */
export const privateRandomness = (value: Uint8Array | string, salt: Uint8Array | string): Uint8Array =>
  sha256(DOMAIN.value, bytes32(value, 'a Nightcast value'), bytes32(salt, 'a salt'));

/** What an organiser gives those who may check a private draw (keep it out of public view: it holds the salt). */
export type PrivateDrawReceipt = {
  /** The draw's data as given to {@link privateTag} (text), or its hex (bytes). */
  data: string;
  dataIsHex: boolean;
  salt: string;
  tag: string;
  /** The request it was drawn from (on the network named), when known. */
  requestId?: string;
  network?: string;
};

/** A receipt for those who may check the draw. */
export const privateDrawReceipt = (data: Uint8Array | string, salt: Uint8Array | string, extra: { requestId?: string; network?: string } = {}): PrivateDrawReceipt => ({
  data: typeof data === 'string' ? data : hex(data),
  dataIsHex: typeof data !== 'string',
  salt: hex(bytes32(salt, 'a salt')),
  tag: hex(privateTag(data, salt)),
  ...extra,
});

export type PrivateDrawCheck =
  | { ok: true; randomness: Uint8Array }
  | { ok: false; reason: string };

/**
 * Checks a private draw: the tag on chain (`tagOnChain`) must be the one made from the receipt's
 * data and salt, and then the randomness follows from the public value. Use the randomness with the
 * same helper, list and `from` as the organiser to see the same result.
 */
export const checkPrivateDraw = (receipt: Pick<PrivateDrawReceipt, 'data' | 'dataIsHex' | 'salt'>, tagOnChain: Uint8Array | string, value: Uint8Array | string): PrivateDrawCheck => {
  let data: Uint8Array | string, salt: Uint8Array, onChain: Uint8Array;
  try {
    data = receipt.dataIsHex ? new Uint8Array(Buffer.from(receipt.data, 'hex')) : receipt.data;
    salt = bytes32(receipt.salt, 'the salt');
    onChain = bytes32(tagOnChain, 'the tag on chain');
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
  const expected = privateTag(data, salt);
  if (!timingSafeEqual(expected, onChain)) return { ok: false, reason: 'the tag on chain is not the one made from this draw\'s data and salt' };
  try {
    return { ok: true, randomness: privateRandomness(value, salt) };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
};
