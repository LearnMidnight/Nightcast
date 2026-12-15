# Nightcast design principles

The goal: make Nightcast one of the best verifiable random functions anywhere. A value nobody can choose, nobody can know early, and nobody can stop, that anyone can check on chain, and a network that keeps running without anyone in charge.

These principles decide trade-offs. When a change conflicts with one, the principle wins or the principle is changed here first, in the open.

## 1. No keys over the contract

- **No admin, governance or maintenance keys.** Every Nightcast contract is deployed locked: its maintenance authority is an empty committee from its first block, so no key can ever change a circuit, a parameter or the authority itself ([SPEC §4.5](SPEC.md#45-contract-maintenance-authority-important)).
- **Fixed at deployment.** Fees, bonds, penalties, timings and accepted tokens are sealed in the constructor. Nothing is tuned afterwards.
- **To fix it, redeploy it.** A bug, a better parameter or a new feature means a new deployment. Operators and consumers move to it by their own choice; the old contract keeps doing exactly what it always did. `recommend` can record a successor that the committees name, but it moves nobody.
- **Anyone can check it.** `./nightcast verify` confirms on chain that the authority can sign nothing and that the verifier keys match the published build.

**Decided: no maintenance keys at all, ever.** Every parameter and every circuit is hard-coded at deployment. A bug, a better parameter, a new feature or a change to Midnight's proof system is handled the same way: a new deployment, and operators and consumers move to it.

**Known risk, accepted.** Midnight's guidance on updatability recommends keeping a maintenance authority for contracts whose state can't practically migrate, and warns that a change to the proof system can leave a deployed circuit unable to prove or verify. Nightcast accepts that risk rather than keep any key over its contracts. To make redeploying cheap, it keeps long-lived state small (bonds and unclaimed earnings their owners can withdraw at any time) and ships every deployment ready to be replaced. If a proof-system change stops a deployment, it stops; its replacement is deployed locked like the rest.

**Upgrades as new versions.** Nightcast will be upgraded, but never in place:

- **Each version is locked.** Once deployed, a version does exactly what its code says, for as long as it runs. Nobody can change its rules or tilt its draws.
- **An upgrade is a new deployment.** A new version is a new contract with its own address, built from published code and checkable with `./nightcast verify`.
- **Apps choose to move.** Consumers and operators migrate when they decide to. Nobody can move them, and nobody can switch a draw onto different code without the app choosing it.
- **Old versions run until drained.** A version that has been replaced keeps answering, paying and refunding by its own rules until its open requests are done and its bonds and earnings are claimed.

## 2. It runs itself

- **No operator of last resort.** Every step that keeps the network moving (opening an epoch, seating a committee, finishing a ceremony, finalising and settling requests) can be sent by anyone, and the contract checks it.
- **Paid from fees.** Operators are paid from request fees for answering; keepers who push the network forward are paid from the same fees (the finalise bounty and the settle tip). No treasury, no grants, no off-chain payroll.
- **An even split per signer.** Every draw request carries a fixed fee, paid into Nightcast by whoever asks (a wallet or the consuming contract). After a small fixed slice for the keeper who moves the request on, the rest is split evenly among the operators who actually answered that round. It is not weighted by bond, so a large holder can't take over the income, and a growing network spreads it across more operators and groups. Operators' income grows with usage. The threshold network already works this way: the finalise bounty, then equal shares for every seat that answered in time ([THRESHOLD.md](THRESHOLD.md)).
- **Operators run their own nodes.** Each operator reads the chain from its own Midnight node (and the Cardano node Midnight relies on), not from a third-party API. Running a node is part of being an operator, and fees cover it. A shared API's request limits were the biggest problem on Preprod, and an operator with its own node has none, and no outside service that can slow or stop it. Today's operator guide still uses a Blockfrost project ([OPERATE.md](OPERATE.md)); moving operators to their own nodes is the direction.
- **Easy to run.** Becoming an operator should take one command: download, add your keys, run. One Docker Compose file or one install script brings up the operator with everything it needs, its own nodes included. Today's guide already runs the operator with Docker Compose ([OPERATE.md](OPERATE.md)); the nodes still have to be folded in.
- **Experienced operators only.** To join, an operator must have run a Cardano node for at least six months. Decided: the six months count from the operator's stake pool registration on Cardano, so nobody approves anyone by hand and it stays keyless. Open question: how a Midnight contract sees that registration date, or is given a proof of it. **Proposed 14 Dec 2026, not decided:** a second way in for people without a stake pool, by proving it on chain: run as a shadow operator for a set number of epochs with a bond locked, then be admitted by the contract's own rule ([OPERATOR-ENTRY.md](OPERATOR-ENTRY.md)). Whether it replaces the pool rule or sits beside it is open.
- **Bonds make failure cost something.** An operator that misses its duties loses part of its bond, by rules fixed at deployment. Fines go to nobody, so nobody gains from someone else's failure.
- **Payouts are pulled.** Whoever is owed money claims it with their own key or secret. The contract never depends on pushing a payment to someone.
- **It runs without its founder.** Nothing depends on any one person being around. Open keepers paid from fees keep the day-to-day running with or without the team. For the next version, the code stays open, fully documented and buildable by anyone, so the community can deploy it themselves and apps can choose to move.

## 3. Nobody can choose, know early, or stop a value

- **The input is fixed before anyone can act.** A request's input comes from public data and the contract's own counter, never from a value an operator picks.
- **Every answer is proved in the contract.** Each share or output is checked on chain against a registered key. An answer that doesn't check isn't accepted.
- **No single holder.** The threshold network replaces v1's single oracle: any *t* of *n* operators make the one value, and fewer than half a committee can neither work it out early nor stop it. Nobody ever holds the group key.
- **Withholding never buys a different value.** A late or missing answer can delay a value or void a request, but a request has exactly one possible value.

## 4. Private or public, by the draw's choice

- **Public draws** publish everything needed to check them.
- **Private draws** keep the result readable only to those holding the draw's salt, while staying checkable against the public Nightcast value ([PRIVATE-DRAWS.md](PRIVATE-DRAWS.md), in the SDK).
- **Payments can be public or shielded.** Fees in unshielded NIGHT stay; an optional shielded path hides which wallet paid. Bonds stay public, because operators are public.
- **Say exactly what is hidden.** Every privacy feature documents what stays public (amounts, timing, the value itself where it is public).

## 5. Ready for what comes after

- **Post-quantum by construction.** The VRF itself should rest only on hash functions, so that when Midnight's proof system becomes post-quantum (Nightstream), Nightcast needs no new construction. It stays on the Midnight network.
- **Small, measured circuits.** Every circuit's size, proof time and fee is measured and published, and each change says what it costs.

## 6. Built for real consumers

- **Lunardraw's draws, Starfall and LunaSpin** are the first consumers, and Nightcast should serve them without special cases: the same requests, fees and guarantees as anyone else.
- **Contracts can ask directly.** A consuming contract can request a value and pay for it in the same transaction, and read the result in a later call.
- **Consumers keep the guarantees.** A consumer that embeds or calls Nightcast should be deployed locked and verified the same way, so the chain of trust has no key in it.

## 7. Honest about its state

- **Experimental until audited.** Testnets only until an independent security audit and a cryptographer's review of the threshold design.
- **Measure on chain, then claim.** A feature counts as working when it has run with real proofs on a public network, and the docs say which network and when.

## 8. A network that grows by itself

- **Groups multiply.** A threshold group works like a cell that divides: when a group is full, operators can split off and form a new threshold group of their own, so the network keeps growing without anyone adding to it.
- **Each group stands on its own.** A new group has its own committee, keys, bonds and fees, under the same locked rules as every other group.
- **Apps choose which group to trust.** Decided: by both bond size and track record.
  - **Bond size is a floor.** A minimum bond, fixed at deployment, to join a group. Bonds are collateral and count toward being chosen; they never buy a bigger share of the fees.
  - **Track record builds up on chain.** From what every group's history already shows, such as missed or late answers.
  - **Each app sets its own weighting.** How much an app weighs bond against history is the app's choice, not hard-coded in Nightcast, so the contracts stay locked while apps can change their minds.
  - **Numbers wait for data.** The bond floor and suggested weightings will be set from real results on Preview.
- **Specified, not yet built.** [GROUPS.md](GROUPS.md) is the one design for groups: a group of 8 or more splits in two after two whole epochs, drawn by its own value; a group below 4 rejoins another; an app names the group it trusts in each request; and splitting starts only after the house has retired. It merges the earlier notes (#103, #124, the first GROUPS.md and the merge section of [OPERATOR-ENTRY.md](OPERATOR-ENTRY.md)). [THRESHOLD.md](THRESHOLD.md) describes one network today.

## Roadmap to one Nightcast

The aim is one post-quantum Nightcast with both shielded and unshielded modes, so a draw can be private or public:

1. **Threshold network on Preview and Preprod.** Being tested now ([THRESHOLD.md](THRESHOLD.md)).
2. **Post-quantum VRF prototype.** A hash-only construction, ready for a post-quantum proof system ([#118](https://github.com/LearnMidnight/Nightcast/pull/118), draft).
3. **Shielded payments and private draws.** An optional shielded fee path beside NIGHT, salted private draws in the SDK, and a probe contract to test it on Preview ([#119](https://github.com/LearnMidnight/Nightcast/pull/119), draft).
4. **One contract.** A post-quantum threshold network that offers both modes, deployed locked, with Starfall and LunaSpin moved onto it.
5. **Groups that split.** Full threshold groups splitting into new ones, and consumers choosing groups by bond size and track record (section 8). Proposed in [GROUPS.md](GROUPS.md): build it into the threshold network contract now, keyed by (group, epoch), so it carries over to the one contract in step 4.
6. **Audit, then Mainnet** ([#15](https://github.com/LearnMidnight/Nightcast/issues/15), [#16](https://github.com/LearnMidnight/Nightcast/issues/16)).
