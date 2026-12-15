# Joining as an operator: probation and a bond

Status: **design, not built. Nothing here is decided except where it says so.** Written 14 Dec 2026 from a call with Jack. It changes the "experienced operators only" rule in [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md) (section 2), so that bullet now points here, and it builds on [GROUPS.md](GROUPS.md) and [THRESHOLD.md](THRESHOLD.md).

## The problem

Today an independent operator has to be backed by a Cardano stake pool that has been registered for at least six months ([THRESHOLD.md](THRESHOLD.md), "Who can be an operator"). That rule is keyless and hard to fake, but it shuts out people who would make good operators and don't run a stake pool. Jack is one of them: he can run a Nightcast operator well, and he has no six-month pool.

Jack, 14 Dec: "if I was to want to join, it would be either run a operator on like a testing ground for a certain amount of time, and then be able to join". On the call he chose that route, a probation period paired with a modest bond: "Yeah, I like that idea."

So the question this note answers: **how does someone without a stake pool prove they can be trusted with a seat, with only the contract checking, and no person approving anyone?**

## The idea in one paragraph

A newcomer registers, locks a bond, and runs as a **shadow operator** for a set number of epochs. A shadow operator does the work an operator does, on the real contract, but its answers are never used for any value and it is never seated. The contract counts its answers itself. Once it has answered on time for long enough, with every answer proved correct, anyone can send `admit` and it joins the network like any other independent operator. No six months of pool history are needed.

## What stays fixed

Every part has to fit the principles:

- **No keys, no governance.** Admission is a rule in the contract. Anyone can send `admit` for a candidate who has met it, and nobody can admit someone who hasn't, or block someone who has.
- **Locked numbers.** The probation length, the bond, the unbonding delay and the penalties are sealed at deployment, like every other number. Changing them means a new deployment.
- **Fines go to nobody.** As today, penalties stay in the contract, so nobody gains from someone else's failure.
- **A community network.** The house steps back once independents can run without it ([#136](https://github.com/LearnMidnight/Nightcast/pull/136), open). Jack, 14 Dec, on a dev fee to his own wallet: he no longer wants one, "I just feel like it should be just a fully community thing." Nightcast already takes nothing from the network ([THRESHOLD.md](THRESHOLD.md), "Fees, bonds and penalties"), and this design keeps it that way.

## How it would work

### 1. Register as a candidate

The newcomer sends `registerCandidate`: it proves it holds its operator key (as `register` does today), names a payout address and locks the bond. It goes on a candidate list. It isn't in the ring, isn't seated and earns nothing yet.

The bond is locked **at the start**, not at admission, so running many candidates at once ties up money from day one.

### 2. Probation: run as a shadow operator

For every answering window during probation, the candidate sends one **shadow answer**: its VRF share for a fixed, public input (the contract, the tag `"probation"`, its key and the window's number). The contract checks the share's proof against the candidate's registered key, the same check every real share gets, and records that the window was answered on time.

Why this shows the candidate is ready:
- **Uptime:** a shadow answer is only counted inside its window, so the record shows whether the operator stays up, window after window.
- **Running the software correctly:** an answer that doesn't prove isn't accepted, so the operator has to run the real stack, its own node included.
- **Harmless:** the input is fixed and public, and the candidate's key is not part of any group's key, so a shadow answer reveals nothing about any draw and can't affect one.

Shadow answers are unpaid and the candidate pays their network fees. That small, steady cost is part of what makes probation hard to fake at scale. (Suggestion, open.)

**A note on "a testing ground".** Jack described probation as running on a testing ground. A contract on one network can't see what happened on another, so for the contract to check probation itself, it has to happen **on the same network as the contract**, in shadow mode as above. Running on Preview first is still a good way for an operator to practise, but it doesn't count toward admission on a different network.

### 3. Admission

Once a candidate has answered on time in at least the required share of windows, over at least the required number of epochs, anyone may send `admit`. The candidate then becomes an independent operator: it enters the ring and joins a group by the joining rule in [GROUPS.md](GROUPS.md) (the smallest group still below seven, as proposed there), and is seated by the usual rules.

Missing windows during probation doesn't lose bond. It only means the candidate takes longer to qualify. (Suggestion: probation is for learning, so only provable faults after admission are fined.)

Seating already freezes the ring while a committee is being seated ([THRESHOLD.md](THRESHOLD.md), "Epochs and the key ceremony"), and splitting freezes it while a split is drawn ([GROUPS.md](GROUPS.md)). `admit` waits for the same moments, so a newcomer can't land in the middle of either.

### 4. The bond while operating

- **Locked once, stays while operating.** The bond stays in the contract for as long as the operator is active. Anyone can top it up, as today.
- **Unbonding delay on exit.** When an operator leaves, its bond is released only after a delay. The delay must be at least as long as a fault can still be proven against it: a committee can keep answering for up to four epoch lengths after it was made ([THRESHOLD.md](THRESHOLD.md)), so the delay can't be shorter than that. The exact length is open.
- **Rejoining.** Jack, on the call: operators can come back and rejoin. Suggestion: an operator that left in good standing rejoins without a new probation, since its record is already on chain; one that was stood down for faults goes through probation again. Open.

### 5. What gets slashed

Only faults the contract can prove, as today. Nothing here adds a fine for something nobody can see.

| Fault | What happens |
|---|---|
| Not answering a request that goes void | Miss penalty for that request (as today) |
| Not finishing dealing in a key ceremony | Ceremony penalty (as today) |
| Missing too many answering windows | Stood down at the next epoch, then sits out (as today) |
| Bond falls below the minimum | Anyone can stand it down (as today) |
| Missing shadow windows during probation | No fine; admission just comes later (suggestion) |
| Colluding, or telling others its share | Not provable, so not fined. The threshold and the checks below are what limit it. |

## Why a bond is enough here, and where it isn't

This is the reasoning from the call. It's a suggestion to check, not a decision.

**Operators can't pick a value.** With a proper VRF, a request has exactly one possible value, and every share is proved on chain. An operator can't post a different value. The one thing operators can do is **withhold**: stay silent so a request goes void. A void request keeps its value, so silence buys no second roll from Nightcast itself.

**So the bond mainly has to make withholding cost more than it could gain.** A rule of thumb: the combined bonds of enough operators to stop a group should be more than the biggest payout they could affect in one round. One way to keep that true is to tie it to a consumer's **maximum bet**: a consumer such as LunaSpin caps what one round can pay, and the bond is sized against that cap. No numbers are agreed.

**Where a bond alone is weaker than a stake pool.** The pool rule answers a question a bond doesn't: are these operators really different people? Probation and a bond make it slow and costly for one person to run many operators, but they don't make it impossible. Someone who passes probation with three or four operators could hold enough seats in a four-seat group to:
- work out that group's values before they're published (they still can't change them), and
- stall the group by staying silent, paying fines each time.

What limits that:
- **Cost and time.** Each operator needs its own bond and its own full probation.
- **Who goes in a split is drawn by Nightcast's own value** ([GROUPS.md](GROUPS.md)), so a set of operators can't arrange to end up in one group.
- **Apps choose groups** by bond and track record ([DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md), section 8). A group full of newly admitted operators has little record.
- **Consumers commit before they ask**, so knowing a value a little early gains nothing, and they **don't redraw a void request**. A consumer that redraws after a void hands withholders a second roll; LunaSpin already counts re-draws.

Whether stake-pool backing stays as an extra signal apps can weigh (for example, "pool-backed" shown beside each operator's record) is an open question below.

## Groups that shrink: merging back

Also from the call, and agreed there:

- **A group needs three of four to sign.** Jack: "three from four". Below that a group can't run on its own ([GROUPS.md](GROUPS.md), "The smallest group").
- **Merge instead of dying.** Jack: if a split of two groups of four loses an operator, the two can be combined back into one group, instead of the smaller one stopping and voiding its requests.
- **A buffer before splitting again.** Suggested on the call, and Jack agreed ("Yeah, okay, that sounds good"): after a merge, a group waits before it can split again, so it doesn't flip between merging and splitting as one operator comes and goes. A buffer in epochs, sealed at deployment. The length is open.

How a merge works on chain is now written into [GROUPS.md](GROUPS.md), "When a group shrinks: rejoin and the buffer": a group below four rejoins the smallest other group at its next epoch (anyone sends `rejoin`), its last committee finishes the requests it holds, and the group that takes it in waits out its split wait again plus a sealed buffer before it can split. The buffer's length is still open there.

## Open questions for Jack

1. **Probation length:** how many epochs, and what share of windows must be answered on time?
2. **Bond size:** the amount, and whether it's tied to a maximum bet as above.
3. **Maximum bet:** does Nightcast set a cap per request, or does each consumer set its own and choose groups whose bonds cover it?
4. **Unbonding delay:** how long, given it can't be shorter than four epoch lengths.
5. **The stake pool rule:** does probation replace it, or sit beside it as a second way in? If beside it, do pool-backed operators skip probation, and do apps see who is pool-backed?
6. **Rejoining:** no new probation for an operator that left in good standing?
7. **A practice ceremony:** should a candidate also take part in one practice key ceremony with other candidates before admission? Shadow answers show uptime and correct shares, but not dealing.
8. **Merge rules:** settled in [GROUPS.md](GROUPS.md) (rejoin the smallest other group); only the buffer's length is still open, and it is listed there.

## Next

1. Agree the open questions.
2. Write `registerCandidate`, the shadow answer and `admit` into the "one contract" design (roadmap step 4), with in-memory checks first, as for every contract change.
3. Try probation on Preview with a candidate operator, and measure what a shadow answer costs per window.
4. A cryptographer's and an auditor's review before Mainnet.
