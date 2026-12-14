# Groups that split: design

Status: **design, not built.** Roadmap step 5 of [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md) ("a network that grows by itself"). Written 14 Dec 2026 from Jack's idea: operators join and sit in the committee until it is full at seven, then some of them split off into a new group with its own committee, and that group grows in turn. **The split and rejoin rules were decided the same day** (Jack, 14 Dec 2026, 14:22): a group of eight or more splits after two whole epochs, by Nightcast's own value, and a group that drops below four rejoins another.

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

## The rules, in short

| | Rule |
|---|---|
| **Split** | A group with **8 or more** active operators for **2 whole epochs** splits in two, each half 4 or more (8 gives 4 + 4: two 3 of 4 committees). If it drops to 7 during the wait, the wait starts again. |
| **Who goes where** | Drawn by the group's own value (Nightcast's VRF), from a frozen list, with one forced request. If that request goes void: every other place round the ring. |
| **Rejoin** | A group that drops **below 4** rejoins: at its next epoch its members move to the **smallest** other group. |
| **Last resort** | With only one group left, it runs down to **2 of 3** (as a retired network does), and below 3 nothing opens. |

So each group cycles: born at 4 or more, grows to 7, reaches 8, waits 2 epochs, splits, and each half grows again.

## The smallest group is four

A group must be able to seat a safe committee by itself, without the house. The smallest committee a group runs on is **3 of 4**: no member alone can work out a value, and any one can go silent without stopping it. (2 of 3 meets the safety rule too, but two members working together could then cheat, so a group doesn't run that thin while another group can take its members.) So:
- **a group forms only with at least 4 operators;**
- a group that falls below 4 active operators **rejoins** (decided): it opens no epoch of its own again, and at what would have been its next epoch its members move to the smallest other group, which seats them from its next epoch. Its last committee finishes the requests it already holds, as a replaced committee does today. If two groups are equally small, the older one takes them.
- **Only when there is no other group** does a group run below 4: 2 of 3 with three operators, as a retired network does, and nothing below that.

**One thing to expect:** a group of 3 rejoining a group of 7 makes 10, so two epochs later it splits again (into 5 + 5). That is fine: the two-epoch wait stops it flapping back and forth, and each split is drawn afresh.

## When a group splits

**The rule (decided):** a group can split once it has had **8 or more active operators for two whole epochs**: every epoch opening in that time saw 8 or more, and the count never fell to 7 in between (if it did, the two epochs count again from the next opening). Then anyone may send `split`. It is paid a small fixed bounty from the group's fees, like the finalise bounty, so a keeper does it.

**Why wait two epochs** (Jack's idea):
- Nobody can join just to force a split and then leave: they would have to stay, bonded, for two whole epochs.
- With 8 operators and 7 seats, one waits each epoch and the turn goes round, so **every operator has sat in a seat** before the split. Nobody untested is drawn into a small group.
- It matches the two epoch lengths an operator sits out after leaving.

**How it divides:** the whole group splits in two, the new group taking half (rounded down) and the old group keeping the rest: 8 gives 4 + 4, 9 gives 5 + 4 (the new group has 4), 12 gives 6 + 6. Every half is 4 or more, so each seats at least a 3 of 4. The old group's serving committee carries on to the end of its epoch; then each group opens its own next epoch.

**The trade-off, stated plainly:** each half is weaker than the committee it came from until it grows again. A 4 of 7 needs four operators working together to cheat; a 3 of 4 needs three. In return nobody waits for a seat, and there are two groups answering side by side.

**Who goes: chosen by Nightcast's own value** (Jack, 14 Dec: "why cant nightcast deside who splits using the vrf"). Ring order alone has a weakness: operators next to each other in the pool list always sit, wait and split together, so neighbouring pools that collude would leave together. A shuffle by the group's own value breaks that up. It is also Nightcast using its own product to run itself. Three safeguards keep it from being gamed:

1. **The list is frozen first.** `split` fixes the set: **every active operator in the group**, seated or waiting (with only one waiting at 8, drawing from the waiting alone couldn't make a group). Nobody joins, leaves, is revoked or stood down until the split is done, as seating already works.
2. **One forced request, no second try.** In the same transaction, the contract makes one request of the group's serving committee, with a fixed tag (`"split"`, the group and the split's number). So there is exactly one possible value, and nobody chose when it was asked. If the request goes void (members stay silent), the split **falls back to every other place round the ring** (places 1, 3, 5, … go, 2, 4, 6, … stay) instead of asking again, so withholding answers can never buy a re-roll, and even the fallback keeps neighbours in the pool list apart. The request's fee comes from the split bounty's pool, not from anyone's wallet.
3. **A shuffle by that value.** Once the value is in, anyone sends `finishSplit`. The frozen set is shuffled with the value (the same Fisher–Yates shuffle as the SDK's `shuffle`, so anyone can recheck it), and the first half (rounded down) form the new group; the rest stay.

**What is left after the safeguards:**
- A committee with a colluding majority (t of its seats) can work out the value before anyone else, but the set is frozen and the request forced, so knowing early gains it nothing.
- That committee already controls its own group's values, so the split hands it nothing new.
- Colluders **below** the threshold can no longer arrange to leave together, which ring order alone allowed.

**Two other ways** (kept as alternatives):
- **Split later, at 11:** 7 seated and 4 waiting for a whole epoch, divided 7 + 4 (the first draft of this design). Stronger groups, but operators wait longer for a seat. Set aside for the rule above.
- **Voluntary founding:** any four or more waiting operators sign together to start a group. Operators pick who they work with, which is natural. But a few colluding pools could found a group they control. Apps would then have to rely on the track record to avoid it, and a new group starts with none.

## A new group's life

1. **Born** with its founding operators and an empty track record. **No house seat:** the house belongs to the first group only (launch), so new groups are independents alone.
2. **First epoch:** it opens its own epoch, seats its committee (3 of 4 up to 4 of 7), and runs its own key ceremony. Its group key has nothing to do with any other group's.
3. **Serving:** it answers requests addressed to it, earns its own fees and builds its own record.
4. **Growing:** new operators join a group (below).
5. **Splitting again** at 8 or more for two whole epochs, by the same rule.
6. **Rejoining** another group if it drops below 4.

**Joining:** a newly registered operator joins **the group with the fewest operators that is still below seven.** If none is below seven, it joins the smallest group anyway and waits its turn there; that group now has 8, and after two whole epochs it splits. That fills new groups quickly and keeps groups even. Alternatively the operator chooses its group, which is simpler but lets operators crowd in or collude.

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
| A group shrinks below four | It rejoins: its members move to the smallest other group at its next epoch, and its last committee finishes the requests it holds. Only a network with one group left runs as 2 of 3. |
| Each half of a split is weaker | Stated plainly above: a 3 of 4 needs three to cheat, not four. Each half grows back towards 4 of 7, and apps see the size and record of each group. |
| Someone joins to force a split | The group must stay at 8 or more for two whole epochs, so a joiner has to stay bonded through them; leaving resets the wait. |
| Too many tiny groups | A split needs 8 for two whole epochs, and a group below 4 rejoins another. |
| Merge and split flap back and forth | Each split waits two whole epochs, and each is drawn afresh. |
| An app picks a bad group | That is the app's choice and is public. The track record shows it, and the app can move. |
| Fees spread thin | Each group earns from the requests sent to it; apps sending more requests to well-run groups is the incentive. |

## Open questions

Decided on 14 Dec 2026: split at 8 after two whole epochs; the whole group is drawn, halved; a group below 4 rejoins the smallest other group; 2 of 3 only with one group left.

1. Join the smallest group, or the operator's choice?
2. Fees and earnings in a rejoin: earnings stay with each operator (they are per operator already); requests the rejoining group still holds are finished by its last committee. Anything else to carry over?
3. The other ways (voluntary founding), if the value-based draw is rejected.
4. Shape B's circuit budget: do `split` and `finishSplit` fit in the deploy, or do they need their own update?
5. Bonds in shape A: an exception to the sit-out after leaving, for operators moving in a split? In shape A the draw has to be voluntary to follow, since one contract can't move operators into another.
6. The bond floor and suggested weightings: from Preview data ("numbers wait for data").
7. Does the house ever seat in new groups? Proposed: never.

## Next

1. Agree the open questions.
2. **Trial shape A on Preview:** a second network beside the first, with a simple scoring of both from `record.mjs`, and Starfall-style requests to each.
3. Write shape B into the "one contract" design, with in-memory checks first, as for every contract change.
4. A cryptographer's and an auditor's review before Mainnet.
