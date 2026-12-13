# Private draws

A private draw's result can be read only by the people holding its **salt**, yet anyone with the salt can check it against the public Nightcast value. No contract changes: it works with Nightcast v1, the threshold network and a consuming contract's own requests, and with public or shielded fees. Design: [SHIELDED.md](SHIELDED.md), section 6. Code: `sdk/src/private-draw.ts`.

## How it works

1. **Before asking**, the organiser makes a secret salt and puts a commitment to it, together with the draw's data, in the request's tag:
   `tag = SHA-256("nightcast:private-draw:tag:v1", SHA-256("…:data:v1", data), SHA-256("…:salt:v1", salt))`.
   The salt is now fixed before the value exists, so it can't be picked afterwards to steer the result.
2. **The value** comes out public, as always.
3. **The draw's randomness** is `SHA-256("nightcast:private-draw:value:v1", value, salt)`. It goes into the usual helpers (`pick`, `pickMany`, `shuffle`, …) in place of the value. Without the salt, the public value says nothing about the result.
4. **Checking**: anyone given the salt confirms that the tag on chain is the one made from the draw's data and that salt, then recomputes the randomness from the public value. A public draw just publishes its salt.

Every step is plain SHA-256 with a domain string, so it can be checked without this SDK.

## In code

```ts
import { listCommitment, newDrawSalt, pickMany, privateTag, privateRandomness, privateDrawReceipt, checkPrivateDraw } from '@nightcast/sdk';

// Organiser, before the request
const entrants = ['Ava', 'Ben', 'Chloe', 'Dev', 'Ella'];
const salt = newDrawSalt();                                  // keep it; give it only to the entrants
const tag = privateTag(listCommitment(entrants), salt);      // the request's tag (32 bytes)

// … make the request with `tag`; the value comes out public …

const winners = pickMany(privateRandomness(value, salt), entrants, 2);
const receipt = privateDrawReceipt(listCommitment(entrants), salt, { requestId, network: 'preview' }); // for the entrants

// An entrant, holding the receipt and the entrant list
const check = checkPrivateDraw(receipt, tagOnChain, valueOnChain);
if (check.ok) pickMany(check.randomness, entrants, 2);       // the same winners
```

## What is hidden, and what isn't

| Public | Hidden without the salt |
|---|---|
| That a request was made, and when | The result (who or what was picked) |
| Who paid: the wallet or contract (unless the fee is shielded, [SHIELDED.md](SHIELDED.md)) | The draw's data, if only its fingerprint is used (an entrant list's `listCommitment`, say) |
| The request's tag (it reveals nothing without the salt) | |
| The Nightcast value | |

The salt is only as private as the people holding it. Anyone it is shared with can read the result, and could pass it on.

## Ideas it fits

- LunaSpin's private lists and Secret Santa: entrants check the draw without the list or the winner being public.
- A raffle where only ticket holders learn the winners.
- With a shielded fee and a prize the winner pulls with a shielded coin: a draw that hides who organised it, who won and what they won, while staying checkable by those taking part.
