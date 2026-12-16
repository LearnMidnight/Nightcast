# The Nightcast threshold network

*Status: running on Preprod for measurement since 24 Nov 2026. Experimental and unaudited. Testnets only.*

Nightcast v1 has one oracle. Its answers can't be chosen (the network checks a VRF proof), but whoever holds the key can work out every answer before anyone else, and can refuse to answer. The threshold network removes that single key holder.

A **committee** of *n* operators shares one key that nobody holds. Any *t* of them produce the same random value for a request, and fewer than *t* can't work it out. **Fewer than half of a committee can neither work out a value early nor stop one.** The contract seats each committee itself, runs the key ceremony, checks every share and pays the operators. It has no admin key, and nothing in it can be changed after deployment.

The contract is [`network/threshold/src/threshold-net.compact`](../network/threshold/src/threshold-net.compact) (Compact 0.36.1, 23 circuits). The contract on Preprod was deployed before `requestFor` and `valueFor`, and before groups ([GROUPS.md](GROUPS.md)); of the circuits it lacks, the first two `requestFor` and `valueFor`, were added: see [On Preprod](#on-preprod).

## Contents

- [On Preprod](#on-preprod)
- [How one random value is made](#how-one-random-value-is-made)
- [Epochs and the key ceremony](#epochs-and-the-key-ceremony)
- [Committee sizes](#committee-sizes)
- [Who can be an operator](#who-can-be-an-operator)
- [Fees, bonds and penalties](#fees-bonds-and-penalties)
- [Rules for consumers](#rules-for-consumers)
- [Threat model](#threat-model)
- [Measurements](#measurements)
- [Circuits](#circuits)
- [Reviews, and what is still open](#reviews-and-what-is-still-open)

## On Preprod

| | |
|---|---|
| Contract | `46d0489c7df03401e7b737f8e8bfa4e9535c55a8994dcf26f217da4e999b1ead` |
| Deployed | 24 Nov 2026, locked (its maintenance authority was replaced by an empty committee after the last verifier key was added) |
| Purpose | Measuring real proofs, fees and transaction limits. Short epochs, small numbers, and **test pool keys** that we generated, not real stake pools. It will be replaced. |
| Epoch 1 | 3 of 5: one independent operator and four house operators. Seated, dealt by all five, serving since 25 Nov 2026 08:35 UTC. |
| First value | Request `5b2e35b1…ae770`, answered by all five, finalised from positions 1, 2 and 3: `b353bce170e69d9cb1ecfe1247748508485a3f22adcf751057d831c1fb42e5b5`. The test also computes the value off chain from the dealers' polynomials (which only a test holds together); the two match. |
| Epoch 2 | After epoch 1's 10-hour length, `openEpoch` reviewed it (nobody stood down) and opened epoch 2: 3 of 5 again, a new ceremony by all five, serving since 25 Nov 2026 20:13 UTC. |
| First fines | Request `63004469…364e1` was answered by only two of five before its deadline. `settle` voided it: the fee went back to the requester, and each of the three silent seats lost one slot of bond and had a miss recorded. The two that answered kept their full bond. A third member then answered late and the request was finalised from three shares: `18496162a0ca2c0de484cdccc772d27ac160c8a2c8d09be61b7d68390d8ae9ba`, the same value the test works out off chain. |
| Epoch 3 and a successor | Bond topped up (anyone may) and withdrawn (an operator that had left took all of its bond; a serving one took everything above the minimum). Four of five seats of epoch 2 named a successor address, then epoch 3 opened, and four of five named it again, so the contract recorded it as the recommended successor (a test address at which no contract lives; nothing moves). |
| Stand-down and a smaller committee | A void request took one house operator's bond below the minimum, and `standDown` (anyone may send it) stood it down. Epoch 4 was then sized from one independent and three house operators: 3 of 4, seated, dealt and serving from 27 Nov 2026 00:27 UTC. The operator topped up and registered again (house operators don't sit out). |
| Calls proved | All 18 with real proofs, by 27 Nov 2026. |
| Not in this deployment | `requestFor` and `valueFor`, added on 3 Dec 2026. A locked contract can't be changed, so they wait for the next deployment. They are compiled and checked in memory; neither has run on chain. |
| First payment | After the deadline, `settle` shared the 0.5 tNIGHT fee: 0.1 to whoever finalised, 0.08 to each of the five members that answered in time, which each collected with `claim`. No bond touched, nothing forfeited. |

## How one random value is made

```mermaid
sequenceDiagram
    participant R as Requester
    participant C as Threshold contract
    participant O as Committee members
    R->>C: request(tag) + fee
    Note over C: id from the contract's counter<br/>H = 8 · hashToCurve(id), stored
    O->>C: answer: Γᵢ = skᵢ · H, proved against share key pkᵢ
    Note over O,C: each of n members, independently
    R->>C: finalise(id, any t positions)
    Note over C: Γ* = Σ cᵢ · Γᵢ = 720 · sk · H<br/>value = SHA-256(domain ‖ Γ*)
    R->>C: settle (after the deadline)
    Note over C: fee shared by every seat<br/>that answered in time
```

1. **Request.** A consumer calls `request(group, tag, now, refundTo)` and pays the fee. `group` names the group whose committee answers; until groups split there is one, group 1, and any other number is refused ([GROUPS.md](GROUPS.md)). Contracts built before 16 Dec 2026 have no `group` argument. The id comes from the contract's own counter, so a requester can't try ids until it likes one. The contract maps the id to a curve point *H* once and stores it.
2. **Answer.** Each member *i* posts Γᵢ = skᵢ·H. The circuit proves the share was made with the same secret as that member's share key on chain, so a wrong or copied share is refused. Answers don't wait for each other.
3. **Finalise.** Once *t* answers are in, anyone calls `finalise` with any *t* positions. The contract combines them with Lagrange coefficients and hashes the result into the value: `SHA-256("nightcast:threshold:v1" ‖ Γ*)`. Whoever sends it earns a bounty from the fee.
4. **Settle.** After the deadline anyone calls `settle`. If at least *t* members answered in time, they share the fee. Otherwise the request is void: the fee goes back, and the members that missed lose a slice of bond.

Any *t* shares combine to the same point, so the value doesn't depend on who answers or in what order:

$$\sum_{i \in S} c_i\,\Gamma_i = 720 \cdot sk \cdot H, \qquad c_i = 720 \prod_{j \in S,\ j \neq i} \frac{j}{j - i}$$

*S* is any set of *t* positions and *sk* is the key nobody holds. 720 = 6! makes every coefficient a whole number for positions 1 to 7, so one rule serves every committee size.

A void request keeps its *H* and can still be answered and finalised later. Staying silent never buys a different value.

## Epochs and the key ceremony

Time is cut into epochs. Each epoch has one committee with a fresh key, made by a distributed key generation in which **every dealer proves its deal as it posts it**. A bad deal can't be posted, so there is no complaint phase, and nobody can be removed by a made-up complaint.

1. **Open** (`openEpoch`): allowed once the serving committee has served its epoch length, or the last ceremony failed. The contract reviews the outgoing committees first, and stands down any operator that missed too often or whose bond is too low. Then it sizes the next committee from who is active.
2. **Seat** (`seat`): independent operators take the next places round a ring, starting after the one seated last; house operators fill the rest in turn. The sender chooses nothing, and nothing is random. A random pick could be steered by a colluding majority; a ring in a fixed order can't.
3. **Deal** (`dealCommit`, `dealShare`): each seat commits to a degree *t−1* polynomial (`dealCommit`) and posts one encrypted share for every seat (`dealShare`). The circuit proves each commitment and each share is correct. A share is encrypted to the receiving seat's key with a pad from SHA-256 of a Diffie-Hellman point.
4. **Finish** (`finish`): when every seat has dealt, or at the deadline with at least *t* finished, the contract adds up the finished dealers' commitments into the group key and the share keys, and the committee starts serving. With fewer than *t*, the ceremony has failed and the serving committee carries on.

Rules that came out of the reviews:

- Seating and dealing each have a fixed length. Nobody chooses a deadline.
- Nobody joins the ring, leaves, is revoked or is stood down while a committee is being seated, so a committee that was sized can always be filled by the operators it was sized for.
- A seat that hasn't finished dealing by the deadline loses part of its bond. If the ceremony failed although at least one dealer finished, the seats that didn't are stood down too, so they can't fail the next one.
- A request belongs to the committee serving when it was made, and that committee can still answer it after it is replaced. A committee that has served four epoch lengths takes no new requests.
- The first epoch can be 1 of 1, a single house seat: exactly today's single oracle.

## Committee sizes

The sizes are 1 of 1, 3 of 4, 3 of 5, 4 of 6 and 4 of 7, chosen by the contract from who is active. One rule sets every size: fewer than half of a committee's seats can neither work out a value nor stop one. A second rule sits beside it: the number of independent pools it takes to work out a value never drops because the house is away.

Rows are active independent operators, columns active house operators. "None" means no new committee opens and the serving one carries on.

| Independents | 0 house | 1 house | 2 house | 3 house | 4 house |
|---|---|---|---|---|---|
| 0 | none | 1 of 1 | 1 of 1 | 1 of 1 | 1 of 1 |
| 1 | none | 1 of 1 | 1 of 1 | 3 of 4 | 3 of 5 |
| 2 | none | 1 of 1 | 3 of 4 | 3 of 5 | 3 of 5 |
| 3 | none | 3 of 4 | 3 of 5 | 3 of 5 | 3 of 5 |
| 4 | none | none | 4 of 6 | 4 of 7 | 4 of 7 |
| 5 | none | 4 of 6 | 4 of 7 | 4 of 7 | 4 of 7 |
| 6 | 4 of 6 | 4 of 7 | 4 of 7 | 4 of 7 | 4 of 7 |
| 7 or more | 4 of 7 | 4 of 7 | 4 of 7 | 4 of 7 | 4 of 7 |

- **House operators** are the project's own. Their four keys are fixed in the contract at deployment, so everyone can see which seats are the house's. The house only fills seats that independents can't.
- **Stated plainly:** with fewer than three independents, the house can reach the threshold alone, so it could know values early. That is today's trust, the same as v1. From three independents every value needs at least one of them, and from seven the house has no seat at all.
- The network keeps running with one house operator away in every case, and with two away in most. It needs six independent pools to run with no house at all.

## The house retires

The house is for starting out, not for keeping. The first time a committee with **no house seat** starts serving, the contract retires the house **for good** (`houseRetired`, set in `finish` and never cleared). That happens at seven independents, when the house naturally has no seat, or at six if the house happens to be away and a 4 of 6 runs without it. Either way the network has just shown it runs without the house before the house goes.

After that:

- **Nobody can bring the house back**, the project included: there is no switch, no admin key, and no circuit that clears the flag.
- **The house's four keys are ordinary keys.** A house key that registers again is an ordinary operator: it sits out like anyone else after leaving, and it only counts (joins the ring) with a stake pool of its own, one operator per pool. So the four house keys can never come back as four seats. A house operator still registered when the house retires holds no seat; it can leave and take its bond back as usual.
- **Committees are sized from the independents alone**, as small as the rule above allows:

| Independents | 0 to 2 | 3 | 4 | 5 | 6 | 7 or more |
|---|---|---|---|---|---|---|
| Committee | none | 2 of 3 | 3 of 4 | 3 of 5 | 4 of 6 | 4 of 7 |

- **The trade-off, stated plainly:** below seven independents a retired network is weaker than one with the house. With three independents, two of them working together could work out a value early (with the house's seat they'd need three). One seat alone still can neither work one out nor stop one.
- **With fewer than three independents** nothing opens; the serving committee carries on, and after four epoch lengths it takes no more requests until more pools join. Requests made then are refused, not lost.

Before the house retires, nothing changes: the table above applies, the house fills the seats independents can't, and its operators register again at once.

**Beyond seven independents** the network grows into groups rather than a longer queue: a group of 8 or more splits in two, and a group below 4 rejoins another. That is designed, not built, in [GROUPS.md](GROUPS.md); splitting starts only after the house has retired.

### Watching it happen on Preview

A network of its own (`PNET=retire`), deployed from the merged contract, beside the running ones. `compile` builds the contract into `check/out-net-retire`, never over `check/out-net`, which the main Preview network and the re-enactment are served by; every command with `PNET=retire` then uses that build. Times are the shortest the contract allows (5-hour epochs). Keep the heavy steps (compile, deploy, joins) out of 19:30–21:30 Brisbane and away from Starfall's draw times.

```
P=/root/Nightcast-preview/network/threshold/vm/pnet.sh
cd /root/Nightcast-preview && git status --short && git pull     # the newer contract source and pnet.sh
PNET=retire bash $P bg compile        # 15 to 30 minutes; PNET=retire bash $P log until "checks passed" and "uses its own compiled contract"
PNET=retire bash $P init              # keys: the house's and pools' copied, 7 independents of its own
PNET=retire bash $P deploy            # about 20 minutes
PNET=retire bash $P launch            # house-1 alone: epoch 1 is 1 of 1
```

Then, one step per epoch (5 hours), each `join` run one after another:

| Step | Command | The next epoch |
|---|---|---|
| 1 | `PNET=retire bash $P join op-1 pool-1` … `join op-6 pool-6` | 4 of 7, one house seat (house retired: no) |
| 2 | `PNET=retire bash $P join op-7 pool-7` | 4 of 7, no house seat: when it serves, **the house retires** |
| 3 | `PNET=retire TEAM_OK=1 bash $P do leave:op-7` | 4 of 6, no house seat (house-1 is still registered, and can't stand in) |

`PNET=retire bash $P status` says `house retired for good` from step 2 on, and `record` shows the track record as before.

## Who can be an operator

An independent operator is one that a listed Cardano stake pool has signed for, and the contract checks that signature itself. The point is that operators are really different people: one person holding many seats breaks the threshold.

**The pool list.** The contract can't read Cardano, and without a list anyone could make keys and call them pools. So the contract is deployed with a commitment to a list of pool keys (a SHA-256 chain over batches of eight), and anyone loads the batches afterwards with `loadPools`. Only the committed batches are accepted, anyone can rebuild the list from Cardano and compare, and a pool's place in the list is its operator's place in the ring.

**Who is on it.** A pool qualifies if it produces blocks on Cardano, has minted blocks, has been registered for at least six months, and runs a Midnight block producer. Midnight's block production isn't open to stake pools yet (on Preprod, 24 Nov 2026: 13 permissioned producers, no registered stake pools), so the list is made in two steps: the first real deployment uses the Cardano half of the rule, and the one after it adds the Midnight requirement.

**Linking** (`linkPool`). The pool's Ed25519 cold key signs a 32-byte message naming this contract, the operator, the pool's running count, link or revoke, and an expiry. The operator brings the signature itself, so no pool can claim an operator that didn't ask. Anyone may bring a revocation, which stands the operator down. A pool backs one operator at a time, and after its operator leaves it waits two epoch lengths before backing another. Checking the Ed25519 signature inside a proof is the largest circuit by far (a 302 MB prover key), but it runs once per link.

## Fees, bonds and penalties

The project takes nothing from the network and holds none of its money.

- **Fees.** The requester pays one fixed fee. Whoever finalises in time earns a fixed bounty from it. The rest is shared equally by every seat that answered before the deadline, whichever answers were combined, so answering fast can't shut others out. Operators collect with `claim`.
- **Bond.** Counted in slots of a fixed size, with a minimum to register. Anyone can add to an operator's bond (`topUp`). A seat whose committee is in a ceremony or serving can't withdraw; its bond is released once the committee is replaced.
- **Penalties** stay in the contract and are paid to nobody, so nobody gains from another's failure.

| Fault | Provable? | What happens |
|---|---|---|
| Dealing a bad share | It can't be posted | Nothing to penalise |
| Not finishing dealing by the deadline | Yes | Ceremony penalty; stood down if the ceremony failed and another dealer finished |
| Not answering a request that goes void | Yes | Miss penalty for that request |
| Missing in more answering windows than allowed | Yes | Stood down when the next epoch opens, then sits out two epoch lengths |
| Bond below the minimum | Yes | Anyone can stand it down (`standDown`) |
| Its pool revokes it | Yes | Stood down |
| Telling others its share, or colluding | No | Nothing the contract can see. This is what the threshold and the pool link are for. |

A miss is counted once per answering window, however many requests that window held, so a burst of requests can't stand a seat down. Every number (epoch length, windows, fee, bond, penalties) is set at deployment and can't be changed, and the constructor refuses unsafe combinations, such as a miss penalty worth less than the fee.

## Track record

Every operator's history is on chain, so anyone can read it without trusting the operator or us: `node network/threshold/ops/record.mjs --network <network> [--json <file>]` (`pnet.sh record` on Preview). For each operator it shows:
- its bond, and what it has earned and not yet claimed;
- every seat it has held, and whether it finished dealing;
- for each request its committees were asked, whether its share landed on time, late, or not at all;
- the answering times it was counted a miss in, and how often it was stood down.

It is the first piece of choosing groups by bond and track record ([DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md), section 8). The ledger keeps only the total of fines taken (`forfeited`) and not fees already claimed, so neither is shown per operator. The counting is in `ops/record-core.mjs`, checked by `ops/record.check.mjs`.

## Rules for consumers

- **Commit before you ask.** A value is public as soon as *t* answers are on chain, before anyone finalises. Ticket sales, bets and anything else the value decides must close before the request is made.
- **Name the group.** Every request names its group, and the request records it, so anyone can see which group an app trusted. Today that is always group 1.
- **A contract can ask for itself.** `requestFor(group, tag, now, bucket, refundTo)` is `request` for another contract to call inside a transaction of its own: a game asks as it closes a draw, and reads the finished value with `valueFor` in a later call. The requester recorded is the calling contract, so nobody else can make its request ids, and a wallet is refused (a wallet uses `request`). The fee is taken in that call; if the request goes void, it goes back to the wallet address the caller named.
- **Never ask twice for the same draw.** A void request keeps its value and can be finalised later. A second request would be a second roll, which is exactly what a silent operator would want.

## Threat model

Everything rests on one assumption: fewer than half the seats of a committee work together.

| Attack | What it gets | What stops or limits it |
|---|---|---|
| *t* or more members collude | They know each value before it's published. They can't choose it. | The pool link, bonds, seats in list order. Collusion can't be proven, so it can't be penalised; consumers commit before they ask. |
| Half a committee or more stays silent | Requests go void; values come late or not at all | Miss penalties, then stand-downs with a sit-out. A void request keeps its value, so silence buys no second roll. |
| Seats that never deal | A failed ceremony | A fine each time; stood down if the ceremony fails, and the next committee is sized without them |
| One person behind many pools | A cheap route to *t* | The pool list rule (six months on Cardano, minted blocks, a Midnight block producer). The weakest point: a large operator can run several qualifying pools. |
| Joining just before an epoch opens | The choice of epoch, never more seats | Places follow the list, not the moment of joining; nobody joins during seating |
| The requester tries many tags | Nothing | Ids come from the contract's counter, and values need the key |
| A chain access point lies or stalls | Stale or false readings; it can't forge a transaction | Read from two or three and compare |
| Midnight's block producers censor or reorder | Delays, which can turn into misses | Outside this design |
| A bug in the circuits or the ceremony | Anything | Eight review passes, 242 in-memory checks, the Preprod run, and a human cryptographer before Mainnet |

## Measurements

Real proofs on Preprod, 24 and 25 Nov 2026 (proof server 9.0.2 on an 8-vCPU VM, peak memory 4.0 to 4.8 GiB; `linkPool` 4.9 GiB).

| Call | Proof | Whole call | Transaction | Fee |
|---|---|---|---|---|
| `linkPool` | 80 to 103 s | | | |
| `openEpoch` (first) | 7.2 s | 31 s | 14.5 KB | |
| `seat` | 1.6 to 2.5 s | 25 to 31 s | 18.8 to 21.9 KB | |
| `dealCommit` | 2.8 to 3.6 s | 27 to 30 s | 17.8 KB | 0.63 DUST |
| `dealShare` | 15 to 32 s | 40 to 59 s | 16.6 to 20.6 KB | 0.50 to 0.64 DUST |
| `finish` | 7.4 s | 36 s | 14.4 KB | 0.47 DUST |
| `request` | 20.8 s | 54 s | 17.1 KB | 0.74 DUST |
| `answer` | 3.3 to 6.1 s | 29 to 34 s | 15.1 KB | 0.50 DUST |
| `finalise` | 21.3 s | 47 s | 17.5 KB | 0.73 DUST |
| `settle` (five paid) | 4 s | 27 s | 16.1 KB | 0.53 DUST |
| `settle` (void, three fined) | 6.4 s | 33 s | 17.4 KB | 0.86 DUST |
| `recommend` | 5.7 to 7.5 s | 28 to 34 s | 16.1 to 16.6 KB | 0.48 DUST |
| `openEpoch` (reviewing two committees) | 15.6 to 16.5 s | 39 s | 11.7 KB (1 spend) to 17.8 KB (3) | 0.60 to 0.78 DUST |
| `standDown` | 1.2 s | 23 s | 14.8 KB | 0.53 DUST |
| `openEpoch` (reviewing a committee) | 11.9 s | 42 s | 29.1 KB | 1.10 DUST (7 spends, before the coin-order fix below) |
| `claim` | 5.1 to 7.8 s | 29 to 36 s | 16.4 to 28.4 KB | 0.72 to 1.12 DUST |

A 3 of 5 ceremony is 37 calls and took about 25 minutes of calls from one wallet. One request with five answers and a finalise took 5 minutes; settling it and five claims took 3 more. No call has met Preprod's limit of 1,024 nodes a transaction; the largest so far are a void `settle` (317 steps) and an `openEpoch` that reviews a committee (278).

`requestFor` and `valueFor` have not been proved on chain. Compiled with keys on 6 Dec 2026 (all 20 circuits in 244 s on the same VM), `requestFor`'s proving key is 24.7 MB, the size of `request`'s, and `valueFor`'s is 0.3 MB.

**Where a call's work is checked.** A call's on-chain work is checked either before its fee is taken, where it counts towards the time-to-dismiss allowance below, or after, where it doesn't. The client decides which. Every heavy call so far has gone after, and several would be over the allowance if they hadn't: an `openEpoch` that reviews two committees is priced at about 77 to 82 ms against an allowance of 23 to 36 ms. Its 482 steps went after the fee even when paid with a single DUST spend.

**Fee payment.** Ledger 9 allows a transaction 2 µs of checking per byte (at least 15 ms). Our transactions are paid with three DUST spends: `openEpoch` with one spend was refused (19.6 ms against 16.8 ms allowed at 8,415 bytes), even with the client versions that were meant to fix this ([midnight-ledger#838](https://github.com/midnightntwrk/midnight-ledger/issues/838)). Each extra spend adds about 3 KB, which raises the allowance by more than the spend costs. The wallet also has to be told to pay from its largest DUST coins first (`NIGHTCAST_DUST_LARGEST_FIRST=1`): by default it takes the smallest first, and an operator's wallet fills with small coins from the small payments it receives, so its fees doubled until this was set.

## Circuits

| Group | Circuits |
|---|---|
| Registry | `register`, `topUp`, `leave`, `withdraw`, `standDown`, `claim` |
| Pool list | `loadPools`, `linkPool` |
| Epochs | `openEpoch`, `seat`, `dealCommit`, `dealShare`, `finish` |
| Requests | `request`, `answer`, `finalise`, `settle` |
| For other contracts | `requestFor`, `valueFor`: a request, and its finished value, for another contract to call. Neither uses a witness, which a circuit called across contracts may not. Not in the Preprod deployment. |
| Groups | `split`, `finishSplit`, `rejoin`: a group of eight or more splits in two, drawn by its own value; a group below four rejoins another ([GROUPS.md](GROUPS.md)). Not in the Preprod deployment. |
| Successor | `recommend`: records an address that two-thirds of a committee name in two served epochs in a row. It moves nothing; operators and consumers move by their own choice. |

Files:

| Path | What it is |
|---|---|
| [`network/threshold/src/threshold-net.compact`](../network/threshold/src/threshold-net.compact) | The contract |
| [`network/threshold/check/net-check.mjs`](../network/threshold/check/net-check.mjs) | 242 in-memory checks of every rule above, on the compiled contract (`bash network/threshold/check/run-net.sh`) |
| [`network/threshold/ops/`](../network/threshold/ops) | Deploy (`deploy.mjs`), keys (`keys.mjs`), and every call with timing and transaction reports (`ops.mjs`) |
| [`network/threshold/vm/tnet.sh`](../network/threshold/vm/tnet.sh) | The Preprod test, as run |
| `network/threshold/src/*-probe.compact` | Small contracts that checked the building blocks first: hash to curve, Ed25519 in a circuit, a proved deal |

## Reviews, and what is still open

The design was reviewed once and the contract eight times by independent AI review passes, each with no knowledge of the work being reviewed. The first four found 1 Critical and 6 High issues, all fixed; the last four found none. **No human cryptographer has checked it yet**, and nothing here is safe to rely on until one has.

Notes for that review:

- Midnight's `hashToCurve` can have more than one valid output for an input, so *H* is worked out once, by `request`, stored, and multiplied by 8 to clear any small-order part.
- Everything kept in the ledger is hashed with `persistentHash` (SHA-256); Midnight says `transientHash` may change between upgrades.
- A dealt share is hidden with a pad made from two SHA-256 outputs of the Diffie-Hellman point (255 bits measured; a share is up to 252).

Still to do, in order:

1. A seat stood down for missing too often (three missed answering windows in one epoch, then the next review).
2. A contract stage for what Preprod shows (in-flight proofs made out of date by other dealers finishing, or by `finalise`), and the small items the last reviews listed.
3. The `@nightcast/operator` package (npm and Docker), and a keeper that sends the transactions that move an epoch along.
4. The real pool list and the first independent stake pool operator on Preprod.
5. A human cryptographer's review ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)), a condition for Mainnet.
6. Lunardraw's Starfall and LunaSpin move to the network.
