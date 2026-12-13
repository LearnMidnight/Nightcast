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

## 2. It runs itself

- **No operator of last resort.** Every step that keeps the network moving (opening an epoch, seating a committee, finishing a ceremony, finalising and settling requests) can be sent by anyone, and the contract checks it.
- **Paid from fees.** Operators are paid from request fees for answering; keepers who push the network forward are paid from the same fees (the finalise bounty and the settle tip). No treasury, no grants, no off-chain payroll.
- **Bonds make failure cost something.** An operator that misses its duties loses part of its bond, by rules fixed at deployment. Fines go to nobody, so nobody gains from someone else's failure.
- **Payouts are pulled.** Whoever is owed money claims it with their own key or secret. The contract never depends on pushing a payment to someone.

## 3. Nobody can choose, know early, or stop a value

- **The input is fixed before anyone can act.** A request's input comes from public data and the contract's own counter, never from a value an operator picks.
- **Every answer is proved in the contract.** Each share or output is checked on chain against a registered key. An answer that doesn't check isn't accepted.
- **No single holder.** The threshold network replaces v1's single oracle: any *t* of *n* operators make the one value, and fewer than half a committee can neither work it out early nor stop it. Nobody ever holds the group key.
- **Withholding never buys a different value.** A late or missing answer can delay a value or void a request, but a request has exactly one possible value.

## 4. Private or public, by the draw's choice

- **Public draws** publish everything needed to check them.
- **Private draws** keep the result readable only to those holding the draw's salt, while staying checkable against the public Nightcast value.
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

## Roadmap to one Nightcast

The aim is one post-quantum Nightcast with both shielded and unshielded modes, so a draw can be private or public:

1. **Threshold network on Preview and Preprod.** Being tested now ([THRESHOLD.md](THRESHOLD.md)).
2. **Post-quantum VRF prototype.** A hash-only construction, ready for a post-quantum proof system ([#118](https://github.com/LearnMidnight/Nightcast/pull/118), draft).
3. **Shielded payments and private draws.** An optional shielded fee path beside NIGHT, salted private draws in the SDK, and a probe contract to test it on Preview ([#119](https://github.com/LearnMidnight/Nightcast/pull/119), draft).
4. **One contract.** A post-quantum threshold network that offers both modes, deployed locked, with Starfall and LunaSpin moved onto it.
5. **Audit, then Mainnet** ([#15](https://github.com/LearnMidnight/Nightcast/issues/15), [#16](https://github.com/LearnMidnight/Nightcast/issues/16)).
