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
- **The safety rule:** fewer than half of a committee's seats can neither work out a value early nor stop one. That rules out 2 seats and "3 of 3", where any one member could stop every value.
- **Seating:** independents take the next places round a ring in pool-list order, and the house fills the rest. Beyond seven, the rest **wait their turn**: each epoch the next seven round the ring sit.

## The smallest group is four

A new group must be able to seat a safe committee by itself, without the house. The smallest safe committee is **3 of 4**: no member alone can work out a value, and any one can go silent without stopping it. So:
- **a group forms only with at least 4 operators;**
- a group that falls below 4 active operators **stops opening epochs.** Its last committee keeps serving for up to four epoch lengths, as today, and then its requests void and refund.

## When a group splits

**Proposed rule:** a group can split when **seven are seated and at least four more have been waiting for a whole epoch.** Then anyone may send `split`. It is paid a small fixed bounty from the group's fees, like the finalise bounty, so a keeper does it.

**Who goes:** the **waiting operators, in ring order**: at least four and at most seven of them. The group that stays keeps its seven. Fixing it by ring order means nobody chooses who goes together.

**Two alternatives** (open):
- **Split at a size:** at 11 operators, divide into 7 + 4. Simpler to state, but it moves seated operators, which disturbs a serving committee.
- **Voluntary founding:** any four or more waiting operators sign together to start a group. Operators pick who they work with, which is natural. But a few colluding pools could found a group they control. Apps would then have to rely on the track record to avoid it, and a new group starts with none.

Ring order is proposed because nobody chooses anything. A group that colludes still gains nothing from the split itself: it would need t of its seats, and a new group has no track record, so apps would wait before trusting it.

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
| Colluding pools end up together in one group | Ring order decides who splits, not the pools. A new group has no track record, so apps don't trust it at once. |
| A group shrinks below four | It stops opening epochs; its serving committee carries on up to four epoch lengths, then its requests void and refund. Its operators may join another group (a sit-out rule may apply). |
| Splitting leaves the old group short | Only the waiting operators go; the seven seated stay. |
| Too many tiny groups | A group forms only from four waiting operators, after a full epoch of waiting. |
| An app picks a bad group | That is the app's choice and is public. The track record shows it, and the app can move. |
| Fees spread thin | Each group earns from the requests sent to it; apps sending more requests to well-run groups is the incentive. |

## Open questions

1. Ring-order split, a split at a size, or voluntary founding?
2. Join the smallest group, or the operator's choice?
3. Shape B's circuit budget: does `split` fit in the deploy, or does it need its own update?
4. Bonds in shape A: an exception to the sit-out after leaving, for operators moving in a split?
5. The bond floor and suggested weightings: from Preview data ("numbers wait for data").
6. Does the house ever seat in new groups? Proposed: never.

## Next

1. Agree the open questions.
2. **Trial shape A on Preview:** a second network beside the first, with a simple scoring of both from `record.mjs`, and Starfall-style requests to each.
3. Write shape B into the "one contract" design, with in-memory checks first, as for every contract change.
4. A cryptographer's and an auditor's review before Mainnet.
