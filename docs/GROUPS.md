# Groups: one threshold network, many groups

Status: **design, agreed and ready to build; nothing built yet.** This is the one place for how Nightcast's threshold network grows into several groups. It merges and replaces four earlier write-ups, which disagreed in places:

- the first GROUPS.md (#135) and Jack's split and rejoin rules (#138), 14 Dec 2026;
- [#103](https://github.com/LearnMidnight/Nightcast/issues/103), "parallel committees", 29 Nov 2026;
- [#124](https://github.com/LearnMidnight/Nightcast/issues/124), "apps choose a group by bond size and track record", 13 Dec 2026;
- the merging section of [OPERATOR-ENTRY.md](OPERATOR-ENTRY.md) (#137), from the 14 Dec call.

[What changed from the earlier write-ups](#what-changed-from-the-earlier-write-ups) lists every clash and how it is settled. Every rule below was decided by Jack: on 13 Dec (#124), on 14 Dec (the split and rejoin rules) and on 15 Dec (the rest, and the buffer's length).

## Why groups

- **More operators means more groups, not a longer queue.** Today an operator beyond the seventh waits in the ring for its turn. With groups, a full group divides and every operator serves.
- **Ceremonies stay cheap.** Every dealer deals a piece to every seat, so a ceremony's cost grows with the square of its size: 49 pieces for 7 seats, but 32 for two groups of 4 (#103).
- **More requests answered at once,** each group answering its own.
- **Nightcast runs itself.** Who goes where in a split is drawn by Nightcast's own value, and nobody approves a group.

## What stays fixed

- **No keys, no governance.** Splits and rejoins happen by rules in the contract, sent by anyone and checked on chain.
- **Locked rules.** Every group runs the same code and the same sealed numbers (bonds, fees, timings, penalties).
- **Apps choose** which group they trust, by bond and track record, by their own weighting (decided 13 Dec, #124).
- **An even split per answer.** A group's fees go to that group's operators who answered in time, as today.
- **Stake pools as today.** Every independent operator in every group is backed by a pool on the deployment's pool list, one operator per pool. (A second way in, probation and a bond, is designed in [OPERATOR-ENTRY.md](OPERATOR-ENTRY.md) and not decided.)
- **The safety rule.** In every group, fewer than half of a committee's seats can neither work out a value early nor stop one.

## The rules, in short

| | Rule | |
|---|---|---|
| **When splitting starts** | Only after the house has retired | decided 15 Dec |
| **The smallest group** | 4 operators, a 3 of 4 committee | decided 14 Dec |
| **Split** | 8 or more active operators for 2 whole epochs; the count falling to 7 restarts the wait | decided 14 Dec |
| **How it divides** | The whole group, in two halves: the new group takes half rounded down (8 gives 4 + 4, 9 gives 5 + 4) | decided 14 Dec |
| **Who goes** | Drawn by the group's own value: a frozen list, one forced request, a shuffle; every other ring place if that request goes void | decided 14 Dec |
| **Rejoin (merge)** | A group below 4 moves its members into the smallest other group at its next epoch | decided 14 Dec |
| **Buffer after a merge** | The group that takes them in can't split again until its 2-epoch wait, started afresh at the merge, and a further 2 epochs have passed | decided 14 and 15 Dec |
| **Last resort** | Only with one group left: 2 of 3, and nothing below 3 | decided 14 Dec |
| **Joining** | A new operator joins the smallest group still below 7; if none is, the smallest group | decided 15 Dec |
| **Who answers a request** | The group the app names in the request | decided 15 Dec, following #124 |

So each group cycles: born at 4 or more, grows to 7, reaches 8, waits 2 epochs, splits, and each half grows again. A group that shrinks below 4 folds back into another.

## Before the house retires: one group

Splitting starts **only once the house has retired** (decided 15 Dec). Before that there is one group, sized as [THRESHOLD.md](THRESHOLD.md) says: 1 of 1 with the house alone, then 3 of 4, 3 of 5, 4 of 6 and 4 of 7, the house filling the seats independents can't. The house retires for good the first time a committee with no house seat serves, which happens at 7 independents. So the first possible split, at 8 independents, always comes after the house has gone. This rule just makes that certain:

- **No house operator ever counts toward a split,** and no house seat ever exists in a group made by a split.
- After retirement the house's keys are ordinary keys ([THRESHOLD.md](THRESHOLD.md), "The house retires"), so they join groups like anyone else, with a pool of their own.

## Joining a group

A newly registered operator, once linked to its pool, joins **the group with the fewest active operators that is still below 7** (decided 15 Dec). If every group has 7 or more, it joins the smallest group and waits its turn there; that group now has 8 or more, and two whole epochs later it splits.

- **Why the contract picks, not the operator:** an operator choosing its group could crowd colluders into one. The smallest-group rule fills new groups quickly and keeps groups even.
- **Ties:** the older group (the lower group number).
- **Within a group,** operators sit round that group's own ring, in pool-list order, and beyond 7 they wait their turn, exactly as the single group does today.

## When a group splits

**The rule (decided, 14 Dec):** a group may split once it has had **8 or more active operators for two whole epochs**: every epoch opening in that time saw 8 or more, and the count never fell to 7 in between. If it did, the two epochs count again from the next opening. Then anyone may send `split`. A small fixed bounty from the group's fees pays whoever sends it, like the finalise bounty, so a keeper does it.

**Why wait two epochs** (Jack's idea):
- Nobody can join just to force a split and then leave: they would have to stay, bonded, for two whole epochs.
- With 8 operators and 7 seats, one waits each epoch and the turn goes round, so **every operator has sat in a seat** before the split. Nobody untested is drawn into a small group.
- It matches the two epoch lengths an operator sits out after leaving.

**How it divides:** the whole group splits in two. The new group takes half (rounded down) and the old group keeps the rest: 8 gives 4 + 4, 9 gives 5 + 4, 12 gives 6 + 6. Every half is 4 or more, so each seats at least a 3 of 4. The old group's serving committee carries on to the end of its epoch; then each group opens its own next epoch.

**The trade-off, stated plainly:** each half is weaker than the committee it came from until it grows again. A 4 of 7 needs four operators working together to cheat; a 3 of 4 needs three. In return nobody waits for a seat, and two groups answer side by side.

### Who goes: drawn by Nightcast's own value

Jack, 14 Dec: "why cant nightcast deside who splits using the vrf". Ring order alone would always send neighbouring pools together, so neighbours that collude would leave together. A shuffle by the group's own value breaks that up, and three safeguards keep it from being gamed:

1. **The list is frozen first.** `split` fixes the set: every active operator in the group, seated or waiting. Nobody joins, leaves, is revoked or stood down in that group until the split is done, as seating already works.
2. **One forced request, no second try.** In the same transaction, the contract makes one request of the group's serving committee, with a fixed tag (`"split"`, the group and the split's number). So there is exactly one possible value, and nobody chose when it was asked. If that request goes void, the split **falls back to every other place round the ring** (places 1, 3, 5, … go; 2, 4, 6, … stay), so withholding answers never buys a re-roll, and even the fallback keeps neighbours apart. The request's fee comes from the split bounty's pool.
3. **A shuffle by that value.** Once the value is in, anyone sends `finishSplit`. The frozen set is shuffled with it (the same Fisher–Yates shuffle as the SDK's `shuffle`, so anyone can recheck it), and the first half, rounded down, form the new group.

**What is left after the safeguards:** a committee with a colluding majority already controls its own group's values, so knowing the split's value early hands it nothing new. Colluders **below** the threshold can no longer arrange to leave together.

## When a group shrinks: rejoin and the buffer

**Rejoin (decided, 14 Dec):** a group whose active operators fall **below 4** opens no epoch of its own again. At what would have been its next epoch, its members move into the **smallest other group**, which seats them from its own next epoch. The older group takes them on a tie. This is the "merge instead of dying" Jack chose on the call ([OPERATOR-ENTRY.md](OPERATOR-ENTRY.md)): the small group's operators keep serving instead of stopping, and nothing is voided.

- **Its open requests:** its last committee finishes the requests it already holds, as a replaced committee does today. New requests to a group that has rejoined are refused, so an app sees at once that it must choose again.
- **Its key and record:** the group's key ends with its last committee. Its record stays readable on chain under its group number.
- **Bonds and earnings** belong to each operator, not to the group, so they move with it untouched.
- **Who sends it:** anyone, with `rejoin`, once the group is below 4 at an epoch boundary. A small bounty, as for `split`.

**The buffer after a merge (decided: the buffer on the 14 Dec call, 2 epochs on 15 Dec):** the group that takes members in can't split again straight away, so it doesn't flip between merging and splitting as one operator comes and goes. Its two-epoch split wait starts afresh at the merge, and a further **2 epochs**, sealed at deployment, are added on top. So a merged group waits at least 4 epochs before it can split again.

**One thing to expect:** a group of 3 rejoining a group of 7 makes 10. After the buffer it may split again (into 5 + 5), drawn afresh. That is the design working, not flapping.

**Last resort (decided):** only when **one group** is left does it run below 4: 2 of 3 with three operators, as a retired network does today, and nothing below 3, the serving committee carrying on until it has overstayed.

## Who answers a request

**The app names the group in the request** (decided 15 Dec, following #124): `request(group, tag, …)` and `requestFor(group, tag, …)`. The group is part of the public request, so anyone can see which group an app trusted for each draw.

This replaces #103's idea of assigning a group from the request's id, for two reasons:
1. **#124 decided that apps choose,** by bond and track record, by their own weighting.
2. **A rule from the request id can be steered anyway.** A requester can try tags until the rule lands on the group it wants (the same argument as [OPERATORS.md](OPERATORS.md), "Who picks the group"). So hiding the choice behind a rule only makes it less visible. Naming the group openly is the honest version.

Choosing a group never lets anyone steer a value: every group's value for a request is unknown when the request is made, and fixed by it.

**Which group an app names:**
- **Fixed at deployment** (to start): the app's contract names one group. Moving means redeploying the app, which is the "apps choose to move" rule.
- **Per request, by a rule in the app's contract:** later, once the SDK helper below exists. The contract picks the best-scoring group from public data when it asks.
- **Per request, by the app's keeper:** flexible, but then the keeper is a party that chooses. Only acceptable when the app says so openly.

## How an app compares groups

By **bond** and **track record**, with the app's own weighting (decided, #124 and [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md), section 8):

- **What it can read, all on chain,** per group: its committee size; its operators' bonds; shares on time, late and missing; missed answering times; stand-downs; how long the group has served. `ops/record.mjs` reads all of this today for one group.
- **A score, for example:** no group below the bond floor; then 70% on-time rate over the last 30 days and 30% age. The weighting is the app's, so it can change without touching any locked contract.
- **The bond floor** is the contract's minimum bond, sealed at deployment. Bonds are collateral and count toward being chosen; they never buy a bigger share of the fees.
- **Numbers wait for data.** The bond floor and suggested weightings are set from Preview results.

## Everything else, per group or per contract

| | Per group | Per contract |
|---|---|---|
| Committee, epochs, key ceremony | ✓ | |
| Ring and whose turn it is | ✓ | |
| Requests, the limit on open requests, fees | ✓ | |
| Track record | ✓ | |
| Operators, bonds, earnings, sit-outs | | ✓ (an operator belongs to one group at a time) |
| Pool list and pool links | | ✓ |
| Sealed numbers (bond, fee, timings, penalties) | | ✓ |
| House and its retirement | | ✓ (only ever in group 1) |

Groups keep their own epoch schedules, so their handovers are naturally staggered.

## The build: one contract, many groups

**Decided (15 Dec): build it into the threshold network contract now** (the house-retires version, [THRESHOLD.md](THRESHOLD.md)), rather than waiting for the post-quantum "one contract" (roadmap step 4). Everything keyed by epoch becomes keyed by **(group, epoch)**. That layout carries straight over to the post-quantum contract, and #103's advice holds: design it in before the audit, when it is cheap.

**State:**
- committees, seats, commitments, parcels, aggregates and finished dealers keyed by (group, epoch);
- per group: `current`, `previous`, `opened`, its ring and cursor, its open-request count, its split wait and buffer, its active count, and whether it has rejoined;
- each operator records its group; each request records its group;
- a group counter.

**Circuits:**
- **changed:** `register` and `linkPool` (the joining rule), `leave` and `standDown` (group counts), `openEpoch(group, …)` and `seat` (by the epoch's group), the dealing circuits and `finish` (by group), `request` and `requestFor` (a group argument), `answer`, `finalise` and `settle` (by the request's group), `recommend` (group 1);
- **new:** `split`, `finishSplit`, `rejoin`.

That is 23 circuits, up from 20. Deploying already happens in parts (10 circuits per transaction), so the deploy-size limit is a fit check, not a blocker.

**Off chain:** the operator's duties per group (`ops/duties.mjs`), status and record per group, keeper duties for `split`, `finishSplit` and `rejoin`, and the SDK helper to list and compare groups (#124).

**In-memory checks to write first** (`check/net-check.mjs`), as for every contract change:
- no split before the house retires, or below 8, or before two whole epochs; the count falling to 7 restarts the wait;
- a frozen list, one forced request, the shuffle rechecked off chain, and the every-other-place fallback when it goes void;
- 8 gives 4 + 4, 9 gives 5 + 4, 12 gives 6 + 6, and both halves seat and serve;
- requests go to the named group only, with values from that group's key; a request to a rejoined group is refused;
- a group below 4 rejoins the smallest other group; its open requests still finish; bonds and earnings move untouched;
- the buffer: no split again until the wait plus the buffer have passed;
- joining picks the smallest group below 7, ties to the older group;
- one group left runs down to 2 of 3, and nothing below 3;
- the books balance after every step, across all groups.

**Preview tests to add to the test plan:** a split at 8 drawn from the value; the void fallback; both groups answering side by side; an app's request to each group; a rejoin after a group falls to 3; the buffer holding; joining filling the smaller group. A split test needs 8 or more operators for two whole epochs, which is about 5 GB more memory on today's VM.

## What changed from the earlier write-ups

| Point | Earlier | Now | Why |
|---|---|---|---|
| Smallest group | 3 of 5 (#103) | 3 of 4 | Jack decided, 14 Dec |
| When to split | On demand and spare operators, with hysteresis, probably from 15 operators (#103) | 8 or more for 2 whole epochs | Jack decided, 14 Dec; it uses only what the chain shows, and needs no demand estimate |
| Who answers a request | A group picked from the request's id (#103) | The group the app names | #124 decided apps choose; an id rule can be steered by trying tags anyway |
| A shrinking group | Stops opening epochs (first GROUPS.md); merges back (OPERATOR-ENTRY.md) | Rejoins the smallest other group | Jack decided, 14 Dec; the same idea as the merge |
| Splitting again after a merge | The 2-epoch wait is enough (GROUPS.md); a buffer (call) | The wait restarts at the merge, plus 2 more epochs | Jack agreed to a buffer on the call and to 2 epochs on 15 Dec |
| The house in new groups | Open question (GROUPS.md) | Never: splitting starts only after the house retires | The first split comes after retirement anyway; this makes it a rule |
| Which shape | B as the target inside the post-quantum contract, A as a trial (GROUPS.md) | B, built into the threshold contract now | Jack wants the groups threshold VRF built; the (group, epoch) layout carries over |

**Set aside** (kept for the record):
- **One contract per group** (shape A): no new code, but operators re-bond to move, the draw can't be enforced across contracts, and an app sealed to one contract must redeploy to use another group.
- **Splitting at 11** (7 seated and 4 waiting, divided 7 + 4): stronger groups, but operators wait longer for a seat.
- **Voluntary founding:** four or more operators found a group together. Colluding pools could found a group they control.
- **Demand-based splitting** (#103): needs a demand measure nobody can game. It may return later as an extra condition.
- **Assignment by request id** (#103): see above.

## What can go wrong

| Risk | Answer |
|---|---|
| Colluding pools end up together in one group | Who goes is drawn by the group's own value, from a frozen list, with one forced request and every other ring place as the fallback. Joining is by rule, not by choice. A new group starts with no record, so apps don't trust it at once. |
| Members withhold answers to stop the draw | The split request goes void and the fallback applies. There is no second request, so withholding buys nothing. |
| Someone joins to force a split | The group must stay at 8 or more for two whole epochs, so a joiner has to stay bonded through them; leaving resets the wait. |
| Each half of a split is weaker | A 3 of 4 needs three to cheat, not four. Each half grows back towards 4 of 7, and apps see each group's size and record. |
| A group shrinks below four | It rejoins the smallest other group; its last committee finishes the requests it holds. |
| Merge and split flap back and forth | The split wait restarts at a merge, plus the buffer; each split is drawn afresh. |
| An app steers a draw by choosing a group | Every group's value is unknown when the request is made and fixed by it; the chosen group is public. |
| An app picks a bad group | That is the app's choice, and it is public. The track record shows it, and the app can move. |
| Fees spread thin | Each group earns from the requests sent to it, so well-run groups attract more. |
| A bug touches every group | One contract holds them all. It is locked and checked like today's, and replaceable by redeploying. |

## Open questions

1. **The bounties** for `split`, `finishSplit` and `rejoin`: suggested the same as the finalise bounty.
2. **Bond floor and weightings:** from Preview data.
3. **Paying two groups for one request** (two values combined) for extra assurance: later, if an app asks for it (#103).
4. **Probation** ([OPERATOR-ENTRY.md](OPERATOR-ENTRY.md)): admitted operators join by the same joining rule; nothing here depends on whether probation is adopted.

## Next

The contract change is built in three steps, each compiled and checked in CI (`threshold-net.yml`) before the next:

- **G1, groups-ready (16 Dec):** every operator, committee and request carries a group, `groups` counts them (1), and `request(group, …)` and `requestFor(group, …)` name the group, refusing any group but 1. Nothing else changes, so a network deployed from it behaves exactly as today's.
- **G2, state per group (16 Dec):** each group keeps its own serving, newest and previous epoch (`currentOf`, `openedOf`, `previousOf`), its own ring (links kept by `ringKey(group, place)`) and turn (`cursorOf`), its own independents count and its own open-request count (`pendingOf`). Epochs are numbered across all groups (`epochs`), and `openEpoch(group, now)` names the group. Still one group, so it behaves exactly as today's. Off chain, `ops/group-view.mjs` gives the tools group 1's view under the old names.
- **G3, split, joining and rejoin (16 Dec):** `split`, `finishSplit` and `rejoin` (23 circuits), and the joining rule in `register` and `linkPool`. These come together because none of them does anything until there is a second group. What was built differs from the design above in these details:
  - **Who goes:** the members with the smallest `splitRankOf(value, place)` (the first eight bytes of SHA-256 of a fixed domain, the value and the place) form the new group, instead of a Fisher–Yates shuffle. Both pick a uniformly random half that anyone can recheck; ranks need no loop over a shuffled list in the circuit. `finishSplit` is given the cut (the rank and place of the last member to go) and checks that exactly half go, so the cut can't change who goes.
  - **The fallback** when the split's request goes void: the 2nd, 4th, 6th … places round the ring go, so the new group is half rounded down, as in every other split.
  - **The split's request pays no fee,** and there is **no bounty** for `split`, `finishSplit` or `rejoin`: they are keeper duties, like `openEpoch` and `seat`, which carry none either. The committee must still answer in time: a void split request costs its silent seats the miss penalty, as any void request does.
  - **Limits in this version:** sixteen groups per contract, and sixteen in a group's ring (a full group takes nobody until it splits). Raising either is a contract change.
  - **A group is "between epochs"** for `split` and `rejoin` when its serving epoch has served its length and nothing newer is open (or its newest failed). `split` also needs the serving committee to still take requests.
  - **The buffer:** a group that has taken in another's members needs four whole epochs at eight or more (instead of two) before it splits; it goes back to two after that split.
  - `recommend` still counts group 1's committees only.
- **Operator tools (16 Dec):** the keeper's duties (`ops/duties.mjs`) cover every live group: each group's ceremony and next epoch; `split` in place of opening the next epoch once a group has waited its epochs; `finishSplit` with the cut worked out from the value (`splitCut` in `ops/group-view.mjs`, the same cut net-check has the contract accept) once the split's request is settled; and `rejoin`, with its places, for a group below four. An operator deals in its seat in any group's ceremony, joins the group the contract will pick (`pickGroupOf`, and `priorOf` in that group's ring), and `status` shows its group. `ops.mjs status` lists each group, and `request` and the agent take `--group`. The SDK helper to list and compare groups (#124) is still to come.

1. Write the in-memory checks above with each step, then the contract change.
2. A `PNET=groups` network on Preview, and the split tests added to the test plan.
3. A cryptographer's and an auditor's review before Mainnet, as for everything in the threshold network.
