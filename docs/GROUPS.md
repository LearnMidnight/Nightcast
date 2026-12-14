# Groups that split: design

Status: **design, not built.** Roadmap step 5 of [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md) ("a network that grows by itself"). Written 14 Dec 2026 from Jack's idea: operators join and sit in the committee until it is full at seven, then some of them split off into a new group with its own committee, and that group grows in turn.

The aim: more operators should mean **more independent groups**, not a longer queue. Today, operators beyond the seventh wait in the ring and take turns. With splitting, they form groups of their own, so the network keeps growing without anyone adding to it, and apps choose which group they trust.

## What stays fixed

Every rule here has to fit the principles:
- **No keys.** A split happens by rules in the contract, sent by anyone, checked on chain. Nobody approves a group, and nobody can stop one forming.
- **Locked rules.** Every group runs the same code and the same sealed numbers (bonds, fees, timings) as the contract it belongs to.
- **Apps choose.** Nobody moves an app onto a group. An app (or its contract) chooses by bond and track record, by its own weighting.
- **An even split per answer.** Each group's fees go to that group's operators who answered, as today.
- **Experienced operators only.** Every operator in every group is backed by a stake pool on the deployment's pool list, one operator per pool.

## Today: one group

From [THRESHOLD.md](THRESHOLD.md):
- **Committee size** follows who is active: 1 of 1 (the house alone), then 3 of 4, 3 of 5, 4 of 6 and 4 of 7. Seven seats is the most.
- **The house retires** for good the first time a committee with no house seat serves (seven independents). After that, sizes come from the independents alone, down to 2 of 3 as a last resort. So by the time a group could split, the house is already gone.
- **The safety rule:** fewer than half of a committee's seats can neither work out a value early nor stop one. That rules out 2 seats and "3 of 3", where any one member could stop every value.
- **Seating:** independents take the next places round a ring in pool-list order, and the house fills the rest. Beyond seven, the rest **wait their turn**: each epoch the next seven round the ring sit.

## The smallest group is four

A new group must be able to seat a safe committee by itself, without the house. The smallest committee we'd start a group on is **3 of 4**: no member alone can work out a value, and any one can go silent without stopping it. (2 of 3 meets the safety rule too, and a retired network falls back to it, but two members working together could then cheat, and a new group shouldn't start that thin.) So:
- **a group forms only with at least 4 operators;**
- a group that falls below 4 active operators **stops opening epochs.** Its last committee keeps serving for up to four epoch lengths, as today, and then its requests void and refund.

## When a group splits

**Proposed rule:** a group can split when **seven are seated and at least four more have been waiting for a whole epoch.** Then anyone may send `split`. It is paid a small fixed bounty from the group's fees, like the finalise bounty, so a keeper does it.

**Who goes: chosen by Nightcast's own value** (Jack, 14 Dec: "why cant nightcast deside who splits using the vrf"). Ring order alone has a weakness: operators next to each other in the pool list always sit, wait and split together, so neighbouring pools that collude would leave together. A shuffle by the group's own value breaks that up. It is also Nightcast using its own product to run itself. Three safeguards keep it from being gamed:

1. **The list is frozen first.** `split` fixes the set that may go: every operator waiting at that moment, plus, if the group wants mixing, the seated ones too (an open question below). Nobody joins, leaves, is revoked or stood down until the split is done, as seating already works.
2. **One forced request, no second try.** In the same transaction, the contract makes one request of the group's serving committee, with a fixed tag (`"split"`, the group and the split's number). So there is exactly one possible value, and nobody chose when it was asked. If the request goes void (members stay silent), the split **falls back to ring order** instead of asking again, so withholding answers can never buy a re-roll. The request's fee comes from the split bounty's pool, not from anyone's wallet.
3. **A shuffle by that value.** Once the value is in, anyone sends `finishSplit`. The frozen set is shuffled with the value (the same Fisher–Yates shuffle as the SDK's `shuffle`, so anyone can recheck it), and the first four to seven form the new group; the rest stay.

**What is left after the safeguards:**
- A committee with a colluding majority (t of its seats) can work out the value before anyone else, but the set is frozen and the request forced, so knowing early gains it nothing.
- That committee already controls its own group's values, so the split hands it nothing new.
- Colluders **below** the threshold can no longer arrange to leave together, which ring order alone allowed.

**Two other ways** (kept as alternatives):
- **Split at a size:** at 11 operators, divide into 7 + 4. Simpler to state, but it moves seated operators, which disturbs a serving committee.
- **Voluntary founding:** any four or more waiting operators sign together to start a group. Operators pick who they work with, which is natural. But a few colluding pools could found a group they control. Apps would then have to rely on the track record to avoid it, and a new group starts with none.

## A new group's life

1. **Born** with its founding operators and an empty track record. **No house seat:** the house belongs to the first group only (launch), so new groups are independents alone.
2. **First epoch:** it opens its own epoch, seats its committee (3 of 4 up to 4 of 7), and runs its own key ceremony. Its group key has nothing to do with any other group's.
3. **Serving:** it answers requests addressed to it, earns its own fees and builds its own record.
4. **Growing:** new operators join a group (below).
5. **Splitting again** when it is full, by the same rule.

**Joining:** a newly registered operator joins **the group with the fewest operators that is still below seven.** If none is below seven, it waits in the newest group, and its waiting list is what the next split takes. That fills new groups quickly and keeps groups even. Alternatively the operator chooses its group, which is simpler but lets operators crowd in or collude.

## Two ways to build it

### A. One contract per group

A new group is a **new deployment of the same locked contract.** Operators that split leave the old one and register in the new one. This is the shape our Preview re-enactment network (`9c1ac284…`) already is.
- **Good:**
  - no new contract code, small contracts;
  - groups can't affect each other;
  - it can be tried now.
- **Hard:**
  - someone deploys each new group (anyone can, from the published build, checked with `./nightcast verify`);
  - operators re-bond, and today's two-epoch sit-out after leaving would need an exception for a split;
  - "the waiting four go" can't be enforced across contracts, so it becomes voluntary;
  - an app sealed to one contract (Starfall v3) must redeploy to use another group.

### B. One contract, many groups

The contract holds every group: a group number on each committee, epoch and request. `split` moves the waiting operators into a new group inside the same contract.
- **Good:**
  - the split rule is enforced on chain;
  - bonds and earnings stay where they are;
  - one pool list for all;
  - an app can be sealed to the **contract** and still choose a group for each request: `requestFor(group, tag, …)`.
- **Hard:**
  - a bigger contract: more circuits and state, and the deploy-size limits matter;
  - a bug touches every group (each deployment is still replaceable by redeploying);
  - it needs a new deployment and a full review.

**Proposed:** **B as the target**, built into roadmap step 4 ("one contract", the post-quantum threshold network with both modes), since that contract is being designed anyway. **A now, as a trial,** with today's contract: run several Preview networks side by side, as the re-enactment does, and learn how apps compare them before the on-chain rules are fixed.

## How an app chooses a group

From [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md), section 8: by **bond** and **track record**, with the app's own weighting.
- **What it can read**, all on chain (`ops/record.mjs` already reads it for one group):
  - each group's committee size;
  - its operators' bonds;
  - shares on time, late and missing;
  - missed answering times;
  - stand-downs;
  - how long the group has served.
- **A score**, for example: no group below the bond floor; then 70% on-time rate over the last 30 days and 30% age. The weighting is the app's, not Nightcast's, so it can change without touching any locked contract.
- **When it chooses:**
  - **Fixed at deployment:** the app's contract names one group. It's the simplest. A change of group means redeploying the app, which is the "apps choose to move" rule.
  - **Per request, by a rule in the app's contract:** the contract picks the best-scoring group from public data when it asks. Nobody can steer a value this way: every group's value is unknown when the choice is made, and it is fixed by the request.
  - **Per request, by the app's keeper:** flexible, but the keeper becomes a party that chooses. This is only acceptable when the app says so openly.

## What can go wrong

| Risk | Answer |
|---|---|
| Colluding pools end up together in one group | Who goes is drawn by the group's own value, from a frozen list, with one forced request and ring order as the fallback. Pools can't choose, and neighbours in the list aren't kept together. A new group has no track record, so apps don't trust it at once. |
| Members withhold answers to stop the draw | The split request goes void and the split falls back to ring order. There is no second request, so withholding buys nothing. |
| A group shrinks below four | It stops opening epochs; its serving committee carries on up to four epoch lengths, then its requests void and refund. Its operators may join another group (a sit-out rule may apply). |
| Splitting leaves the old group short | Only the waiting operators go; the seven seated stay. |
| Too many tiny groups | A group forms only from four waiting operators, after a full epoch of waiting. |
| An app picks a bad group | That is the app's choice and is public. The track record shows it, and the app can move. |
| Fees spread thin | Each group earns from the requests sent to it; apps sending more requests to well-run groups is the incentive. |

## Open questions

1. Who may be drawn: only the waiting operators, or the seated ones too (more mixing, but it disturbs the serving committee at its next epoch)? And how many go: always four, or as many as are waiting, up to seven?
2. The other ways (a split at a size, voluntary founding), if the value-based draw is rejected.
3. Join the smallest group, or the operator's choice?
4. Shape B's circuit budget: do `split` and `finishSplit` fit in the deploy, or do they need their own update?
5. Bonds in shape A: an exception to the sit-out after leaving, for operators moving in a split? In shape A the draw has to be voluntary to follow, since one contract can't move operators into another.
6. The bond floor and suggested weightings: from Preview data ("numbers wait for data").
7. Does the house ever seat in new groups? Proposed: never.

## Next

1. Agree the open questions.
2. **Trial shape A on Preview:** a second network beside the first, with a simple scoring of both from `record.mjs`, and Starfall-style requests to each.
3. Write shape B into the "one contract" design, with in-memory checks first, as for every contract change.
4. A cryptographer's and an auditor's review before Mainnet.
