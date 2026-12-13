# Shielded payments for Nightcast: scope and plan

Status: design note only. No contract on `main` changes with this note, nothing is deployed, and the post-quantum branch (`pq-hash-vrf`, draft PR #118) is untouched.

**Short answer.** Yes, Nightcast can take request fees in a shielded token, as an option beside today's unshielded NIGHT path. What that buys is narrower than "private payments": it hides *which wallet paid*, not *how much* (the fee is a fixed public parameter) and not *what the random value was* (it is public once finalised). Private draws need one more, cheaper piece (a salted result, section 6) that works with either payment path. Bonds should stay unshielded, and prizes belong in the consuming app's contract, not in Nightcast.

## 1. How money moves today

Every contract in this repository uses unshielded NIGHT (`nativeToken()`) and nothing else. No `receiveShielded`, `sendShielded` or shielded coin type appears anywhere. DUST is only the transaction fee the sender's wallet pays to the chain; no contract touches it.

| Contract | Takes in (`receiveUnshielded`) | Pays out (`sendUnshielded`) |
|---|---|---|
| v1, `contract/src/nightcast.compact` (Preprod since 9 Nov) | `request`: `requestFee`. `depositBond`: bond slots. | `fulfil`: fee (and collateral after a key change) to the oracle's payout. `expire`: fee + collateral to the requester's `refundTo`. `withdrawBond`, key handover: free bond to the oracle's payout. |
| 3-operator network, `network/src/network.compact` | `register`, `depositBond`: bond slots. `request`: 3 × `operatorFee`. | `answer`: fee to each operator's payout. `withdrawBond`. `expire`: unanswered fees + collateral to `refundTo`. |
| Threshold network, `network/threshold/src/threshold-net.compact` (on Preview/Preprod) | `register`, `topUp`: bond slots. `takeRequest` (from `request` and `requestFor`): `requestFee`. | `finalise`: bounty to `bountyTo`. `settle`: tip to `tipTo`, and a void request's fee to `refundTo`. `claim`: an operator's `earned` to its payout. `withdraw`: bond. Fines stay in the contract (`forfeited`). |

What is public today on a request: the payer's unshielded address (its NIGHT UTXO goes into the transaction), `refundTo`, the tag, the requester (on the threshold network only a commitment of the caller's secret, so already private), the time, and later the value.

`consumer-probe-game.compact` shows the app side: a game holds tNIGHT from ticket sales and pays the fee to Nightcast with `sendUnshielded` in the same transaction as its draw.

## 2. What Compact gives for shielded coins

From the Compact standard library and Midnight's token-transfer examples (to be re-checked on the toolchain the threshold network uses, 0.36.x):

- `receiveShielded(disclose(coin: ShieldedCoinInfo))`: the contract claims a coin the caller's wallet sends it in the same transaction.
- `sendShielded(input: QualifiedShieldedCoinInfo, recipient: Either<ZswapCoinPublicKey, ContractAddress>, value)` returns a `ShieldedSendResult` with `sent` and optional `change`; change must be written back to the ledger to stay spendable. `sendImmediateShielded` spends a coin received in the same transaction.
- `mergeCoin` / `mergeCoinImmediate` join coins of one token type; a contract holds coins in `QualifiedShieldedCoinInfo` ledger fields (or Maps/Sets of them) via `writeCoin` / `insertCoin`.
- `mintShieldedToken` creates shielded tokens; each contract-minted token has its own type (`tokenType`).

Limits that shape the design:

1. **There is no shielded NIGHT.** NIGHT is unshielded; shielded tokens are minted by contracts. A shielded fee needs a token operators will accept (section 4).
2. **Contract-held coins are not hidden from chain readers.** Ledger fields are public, and the examples `disclose` the coin on receive and the value and recipient on send. So the contract's pot, and each fee coin's value, are visible. What stays hidden is the link to the payer's wallet: the coin comes from a Zswap input that names no address.
3. **`sendShielded` does not make the coin readable to an arbitrary recipient** (no ciphertext is created for them), so pushing coins to someone else's key is fragile. Every payout should be *pulled*: the receiver calls a circuit and the coin goes to its own key.
4. Contract-to-contract shielded payment in one transaction (an app paying the fee from its own pot, like `askPaid` in the consumer probe) needs to be proven on Preview before relying on it.

## 3. The plan: an optional shielded path on the threshold network

Do it on the threshold network first, because that is where decentralisation is going and what is being tested on Preview now. Leave v1 as it is. Keep the unshielded path exactly as it is; the shielded path sits beside it.

**Deploy-time parameters (sealed):** `shieldedFeeType: Bytes<32>` (the accepted token type, zero = off) and `shieldedRequestFee: Uint<128>`. One accepted type keeps the accounting simple.

**Ledger:** `feePot: QualifiedShieldedCoinInfo` (merged coin holding all shielded fees), `earnedShielded: Map<Bytes<32>, Uint<128>>` beside `earned`, and a per-request `currency` flag (`Request` gains one field) so `settle` knows which ledger to credit and refund from.

**Circuits:**

| Circuit | Change |
|---|---|
| `requestShielded(tag, now, coin, refundKey)` | New. Same as `request`, but `receiveShielded(disclose(coin))` with a check on type and value instead of `receiveUnshielded`, merged into `feePot`, change returned. `refundTo` becomes `refundKey`: a commitment of a requester secret, not an address. |
| `requestForShielded` | New, for calling contracts, only once item 4 above is proven on Preview. |
| `finalise`, `settle` | The bounty, tip and refund of a shielded request are booked as claimable amounts instead of sent (limit 3). Unshielded requests unchanged. |
| `claimShielded()` | New. Operator takes `earnedShielded` from `feePot` to its own coin key; change written back. |
| `claimRefund(id)` | New. The requester proves the secret behind `refundKey` and takes a void request's shielded fee. Also how the finalise bounty and settle tip are paid for shielded requests (the caller proves they sent it, or the bounty stays in `earnedShielded` under the caller's key commitment). |
| `register`, `topUp`, `withdraw`, fines | Unchanged: bonds stay in NIGHT. |

The SDK and `deploy/` already run a `ShieldedWallet` beside the unshielded and DUST parts, so the client work is coin selection for the request and calling the claim circuits.

**No admin key.** Like the rest of the threshold network ("no admin key, and nothing in it can be changed after deployment", THRESHOLD.md), the shielded path adds only sealed deploy-time parameters and is deployed locked. A different token or fee means a new deployment. Nothing in it needs an owner: every payout is pulled by whoever is owed it, proved by a secret.

**Keepers.** Keepers are paid only through the finalise bounty and the settle tip (OPERATE.md). For shielded requests those become claimable credits under the keeper's claim key, collected with the same `claimShielded`, so the network still pays its operators and keepers from fees alone.

**Limits from the existing docs that the new circuits must respect:** at most 1,024 nodes in a transaction on Preprod (a void `settle` is at 317), deploy transactions held to 0.55 of a block, so each added circuit means another maintenance update before locking (THRESHOLD.md, deploy.mjs). `threshold-net` is at 20 circuits on the Preview build.

## 4. Which shielded token

Nightcast can't choose for operators; they must want to be paid in it. Options:

- **An existing shielded token** with real users (for example a shielded stablecoin, if one is live on the target network). Simplest for Nightcast; depends on someone else.
- **A shielded wrapper of NIGHT**: a small separate contract that locks NIGHT and mints a shielded token 1:1, redeemable. Payer privacy then comes from the wrapper's pool of holders, so it is only as private as that pool is large. This is a product of its own and should be a separate decision.
- **An app's own token** (for example a Lunardraw token). Fine for one app, poor for a shared oracle.

Recommendation: build the contract against a configurable token type and test with a token minted by a test contract on Preview; decide the production token later.

## 5. What it makes sense for

| Use | Verdict | Why |
|---|---|---|
| Request fees | Yes, as an option | Hides which wallet asked for randomness (e.g. which player or organiser). Amount is fixed and public either way. |
| Operator bonds | No | Operators are public by design (stake pools linked by signature), fines need public accounting, and a hidden bond hides nothing useful. |
| Operator earnings | Follows from fees | Shielded fees are claimed in shielded coins; amounts per operator stay public in `earnedShielded`. |
| Prizes (Lunardraw, raffles) | Yes, but in the app's contract | Nightcast never holds prizes. A game can hold a shielded prize pot and let the winner *pull* it by proving their ticket secret. That is a pattern to document and probe, not a Nightcast change. |

## 6. Private and public draws

A shielded fee hides the payer, not the result: `valueFor(id)` is public once finalised. For a draw whose outcome only participants can read:

- The app commits to `salt` in the request tag (`tag = H(drawData, H(salt))`).
- The winner is derived as `H(value, salt)` over the entrant list.
- Anyone holding the salt can check the draw against the public Nightcast value; nobody else learns the winner. A public draw simply publishes the salt.

This needs no change to any Nightcast contract, and works with unshielded or shielded fees. It is in the SDK: `sdk/src/private-draw.ts`, described in [PRIVATE-DRAWS.md](PRIVATE-DRAWS.md). Combined with a shielded fee and a pulled shielded prize, a draw can hide who organised it, who won and what they won, while staying verifiable to those taking part.

## 7. Fit with the post-quantum branch

The payment path is independent of the VRF construction, so it ports to `nightcast-pq.compact` and to a future PQ threshold contract unchanged. One caveat for the "post-quantum" label: Zswap's shielded coins (commitments, nullifiers, the proofs that spend them) rest on Midnight's current curve-based cryptography, so shielded payments inherit Midnight's privacy assumptions, not a post-quantum one, until Midnight's own stack changes. The PQ work makes the *randomness* ready for Nightstream; payments follow whatever Midnight ships.

BATCH.md already has per-entry salts in the v1 SDK (`PUBLIC_SALT` for public numbers), so the salted private draw extends a pattern that exists rather than adding a new one.

Suggested order: (1) salted private draws in the SDK, (2) a shielded payment probe contract on Preview (section 9), (3) the shielded path on `threshold-net`, (4) carry both into the PQ threshold contract when it exists.

## 8. Effort (rough) and risks

| Step | Effort |
|---|---|
| Probe on Preview: receive, merge, pulled send with change, contract-to-contract pay | 1 to 2 days |
| `threshold-net` shielded path + in-memory checks in `net-check.mjs` | about 1 week |
| SDK / CLI: shielded coin selection, claim calls, docs | 2 to 3 days |
| Salted private draws (SDK + raffle example) | 1 to 2 days |

Risks:

- **Contract size and proof time.** `threshold-net` already has 18 circuits and a 122 MB build; four more circuits add to deploy cost. A separate "shielded fee desk" contract that calls `requestFor` is the fallback if size becomes a problem, but it depends on limit 4.
- **Toolchain drift.** The shielded APIs have changed between Compact versions; pin them in the probe and re-check on each upgrade.
- **Privacy is easy to overstate.** Timing, the tag and the public pot can still link requests. Document exactly what is hidden (section 2, limit 2).
- **Token risk.** A wrapper or third-party token adds a dependency and its own trust.
- Testnets only, unaudited, as with the rest of Nightcast.

## 9. The probe

`network/threshold/src/shielded-probe.compact` tests questions 1 to 3 in section 2 in isolation, with no admin key:

- `mintTest(amount)` mints the probe's own shielded test token to the caller (test only, so a tester on Preview has something to pay with).
- `pay(coin, payee)` takes exactly the fee in that token with `receiveShielded`, merges it into one pot coin and credits a claim key.
- `claim(amount)` proves the secret behind a claim key and pulls the amount to the caller's own coin key with `sendShielded`, writing change back.

Run in memory with `bash network/threshold/check/run-shielded.sh` (Compact 0.36.x, `npm ci` at the top, then `npm install` in `network/`). The in-memory runtime records shielded effects but doesn't run Zswap, so it checks the rules and the bookkeeping. The Preview run has to show the coins really move and measure proof sizes, times and fees. One thing to watch there: `claim` sends to `ownPublicKey()`, which puts the claimer's coin public key in the transcript.

Status, 13 Dec 2026: compiles on Compact 0.36.1 (`SKIP_ZK=1 bash network/threshold/check/run-shielded.sh`) and passes 11 in-memory checks. The checks also confirm what each call records: `pay` receives one coin and spends nothing; a second `pay` spends the pot and the new fee and makes one merged coin; `claim` spends the pot once and makes two coins (the payout and the change), or one when it empties the pot. Proving keys and circuit sizes are not measured yet (the build that ran couldn't fetch Midnight's parameters file); the full `run-shielded.sh` with keys measures them. Nothing has run on Preview yet; the script below is ready for that run.

### Running it on Preview

`network/threshold/ops/shielded-probe.mjs` runs the probe on Preview from a wallet you give it: it deploys a fresh probe, mints its test token to the wallet, pays the fee twice and claims it back in two parts, and checks the pot, what is owed and the wallet's test-token balance after each step. It spends only Preview DUST for six transactions; the test token is the probe's own. It doesn't touch the threshold contract (it only reads it, as every ops script does when it opens the wallet). The probe is deployed with midnight-js's default maintenance key, unlike Nightcast's locked deploys, since it is a throwaway.

On the Preview server, with the operators' wallet free (or with a separate Preview wallet that holds tNIGHT and DUST):

```
cd <your Nightcast checkout>
git fetch origin shielded-payments-design && git checkout shielded-payments-design
npm ci && npm run build            # if the packages aren't built in this checkout yet
(cd network && npm install)
bash network/threshold/check/run-shielded.sh    # compiles with proving keys and runs the in-memory checks
NIGHTCAST_TNET_RECORD=<the Preview record, e.g. $DATA/preview-stage14.json> NIGHTCAST_DUST_LARGEST_FIRST=1 \
  node network/threshold/ops/shielded-probe.mjs --network preview \
  --wallet <the Preview wallet file> --dir <a new folder> --proof-server-port <your proof server's port>
```

Take the same wallet lock the operator scripts use (`vm/pnet.sh` uses a flock on `$DATA/.wallet.lock`) if you run it with the operators' wallet, and set `NIGHTCAST_PROOF_LOCK` as they do so proofs take turns. If it stops, run the same command again: it goes on from `<dir>/shielded-probe.json`. The findings land in `<dir>/shielded-probe-results.json`: whether fees merged into one coin, whether a part claim kept the change, whether the last claim emptied the pot, whether the wallet got its payouts, and each step's transaction and time. If it waits on "the minted test token in the wallet" and gives up, that is a finding too: the wallet doesn't pick up coins a contract sends to its key, and the payout design in section 3 needs another way to deliver them.

## Sources

- https://docs.midnight.network/develop/reference/compact/compact-std-library/
- https://docs.midnight.network/examples/contracts/token-transfers
- https://docs.midnight.network/tokens/shielded-token
