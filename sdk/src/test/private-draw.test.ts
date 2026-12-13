import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkPrivateDraw,
  drawDataFingerprint,
  newDrawSalt,
  privateDrawReceipt,
  privateRandomness,
  privateTag,
  saltCommitment,
} from '../private-draw.js';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const sha = (...parts: (string | Uint8Array)[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(typeof p === 'string' ? Buffer.from(p) : p);
  return hex(h.digest());
};

const salt = new Uint8Array(32).fill(7);
const value = new Uint8Array(32).fill(9);
const list = 'a1b2c3'.padEnd(64, '0');

describe('private draws', () => {
  it('are plain SHA-256 with domain strings, so anyone can recompute them without this SDK', () => {
    expect(hex(saltCommitment(salt))).toBe(sha('nightcast:private-draw:salt:v1', salt));
    expect(hex(drawDataFingerprint(list))).toBe(sha('nightcast:private-draw:data:v1', list));
    expect(hex(privateTag(list, salt))).toBe(sha('nightcast:private-draw:tag:v1', drawDataFingerprint(list), saltCommitment(salt)));
    expect(hex(privateRandomness(value, salt))).toBe(sha('nightcast:private-draw:value:v1', value, salt));
  });

  it('take salts and values as bytes or hex alike', () => {
    expect(hex(privateTag(list, hex(salt)))).toBe(hex(privateTag(list, salt)));
    expect(hex(privateRandomness('0x' + hex(value), salt))).toBe(hex(privateRandomness(value, salt)));
    expect(() => privateRandomness('abc', salt)).toThrow(/64 hex/);
    expect(() => privateTag(list, new Uint8Array(31))).toThrow(/32 bytes/);
  });

  it('give each salt its own result for the same public value, and new salts are random', () => {
    const a = newDrawSalt();
    const b = newDrawSalt();
    expect(hex(a)).not.toBe(hex(b));
    expect(hex(privateRandomness(value, a))).not.toBe(hex(privateRandomness(value, b)));
    expect(hex(privateRandomness(value, a))).not.toBe(hex(value));
  });

  it('bind the tag to both the draw\'s data and the salt', () => {
    expect(hex(privateTag(list, salt))).not.toBe(hex(privateTag(list + 'x', salt)));
    expect(hex(privateTag(list, salt))).not.toBe(hex(privateTag(list, newDrawSalt())));
    expect(hex(privateTag(new Uint8Array([1, 2, 3]), salt))).not.toBe(hex(privateTag('010203', salt)));
  });

  it('check: the holder of the receipt gets the randomness when the tag on chain matches', () => {
    const r = privateDrawReceipt(list, salt, { requestId: 'ab'.repeat(32), network: 'preview' });
    expect(r).toMatchObject({ data: list, dataIsHex: false, salt: hex(salt), requestId: 'ab'.repeat(32), network: 'preview' });
    const c = checkPrivateDraw(r, r.tag, value);
    expect(c.ok).toBe(true);
    if (c.ok) expect(hex(c.randomness)).toBe(hex(privateRandomness(value, salt)));
  });

  it('check: a receipt for byte data round-trips', () => {
    const data = new Uint8Array([0, 1, 2, 250]);
    const r = privateDrawReceipt(data, salt);
    expect(r.dataIsHex).toBe(true);
    expect(checkPrivateDraw(r, privateTag(data, salt), value).ok).toBe(true);
  });

  it('check: refuses another salt, other data or another tag (an organiser can\'t swap the salt after seeing the value)', () => {
    const r = privateDrawReceipt(list, salt);
    const swapped = { ...r, salt: hex(newDrawSalt()) };
    expect(checkPrivateDraw(swapped, r.tag, value)).toEqual({ ok: false, reason: expect.stringMatching(/not the one made/) });
    expect(checkPrivateDraw({ ...r, data: list + 'x' }, r.tag, value).ok).toBe(false);
    expect(checkPrivateDraw(r, hex(newDrawSalt()), value).ok).toBe(false);
    expect(checkPrivateDraw({ ...r, salt: 'nope' }, r.tag, value)).toEqual({ ok: false, reason: expect.stringMatching(/64 hex/) });
  });
});
