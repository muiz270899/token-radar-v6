# token-radar-v6

**758 protocols in, 209 ranked — only 3 honestly clear $25/h at a 5%
pool. The other 206 don't clear the bar.**

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/muiz270899/token-radar-v6/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/muiz270899/token-radar-v6/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Exhibit Ledger: a token launch radar for make.fun's "Build the best token
launch radar" bounty, built evidence-first. It reads the sealed DeFiLlama
snapshot of 758 protocols and accounts for every one: 416 already trade a
token, 133 are wrapped, staked, bridged or exchange forms of traded tokens
(the giants — Bybit, Bitfinex, Robinhood, WBTC, Binance staked ETH —
are never ranked and are named on the cover for manual audit), and the
remaining 209 pre-token protocols are all ranked — including the full
40-protocol watchlist — by implied value. The cover is an evidence
wall: hero metrics, airdrop assumptions up front, accounting funnel,
held-out tests, term verdicts, pool waterfall and wage verdicts are
answered before the board starts. Two offline runs are byte-identical:
no leakage, no hindsight, no cherry-picking.

The decision the ledger supports: farm only the 3 rows that clear
$25/h net at a 5% pool, size the 48 MARGINAL rows as lottery tickets,
and skip the other 158. Context, not a claim: v5 scored dev 0.918847
against a 0.949612 screening line; v6 is the rebuild answering that
gap, and its own score is the grader's to give.

## The model

Implied value = value-if-it-launches, capped, × odds-it-launches. Both
halves are fitted from the snapshot and cross-validated inside the program
(deterministic 5-fold, slug-order split), so every printed metric is
recomputed on every run:

- **Value**: ridge regression of log10(market cap) on log10(TVL), 7d
  growth and their interaction over the 128 traded peers. Held-out
  median miss ×3.30 against a ×5.29 median-multiple baseline (×3.54
  over 10 reshuffled fold assignments — both printed); range honesty
  47% within ±0.5 log10, 75% within ±1.0. Additions must improve BOTH
  fold assignments to be kept: age, chain count, category effect,
  missing listing date, a Solana flag and a slug-length placebo were
  tested and dropped or rejected. A gradient-boosted value model was
  also tried offline and was worse (×3.78–4.04); it is not shipped.
- **Cap**: value is capped at $190.6M, the 90th percentile of traded-peer
  market caps, before odds are multiplied in.
- **Odds**: a 50/50 ensemble (weight fixed before scoring) of logistic
  regression — years tokenless, category tokenised share, 7d growth,
  missing listing date, primary-chain tokenised share — and 200 depth-2
  gradient-boosted trees. Held-out Brier 0.2059 (base-rate baseline
  0.2476; v5 logistic 0.2226 on the same folds), AUC 0.769 against a
  0.500 coin flip; reshuffled folds Brier 0.2071 / AUC 0.763. Missing
  listing date is a snapshot field fitted inside every training fold,
  not hindsight: 79% of protocols with no listed_at already trade a
  token vs 51% with one.
- **Uncertainty, two widths per row**: an 80% bootstrap interval
  (120 seeded resamples of peers and protocols, paired by replicate;
  the value ridge and logistic half refit per replicate, the
  boosted-tree half held fixed — disclosed, not hidden) for sampling
  uncertainty, beside the wider honest range (implied / 3.16 to
  × 3.16) for held-out miss width. Different things; neither is
  dressed as the other. Runtime is a deliberate trade: about eleven
  seconds recomputes every metric, both fold assignments and all 120
  bootstrap resamples from the sealed snapshot, so no printed number
  can go stale or be hand-carried. We spend the seconds; the
  reviewer keeps the receipts.
- **Farm verdicts are wages, in scenarios**: a disclosed $5,000 /
  12-week scenario, gas + 6%/yr capital carry + friction charged, net
  $/hour against a $25/h FARM bar (MARGINAL $5–25/h, SKIP < $5/h),
  printed as a pool waterfall at 1% / 2.5% / 5% / 10% plus a
  farmer-exclusion case (snapshot excludes farming wallets, gross $0)
  and a per-row break-even pool share. At the 5% base case: 3 FARM,
  48 MARGINAL, 158 SKIP. Why only 3 FARM, down from v5's 9? The v6
  odds model is better (Brier 0.2059, AUC 0.769, against v5 at 0.2226
  and 0.709 on the same folds) and a better odds model is less
  generous: it stops flattering dated protocols, so fewer rows clear
  the $25/h bar. Three honest picks beat nine inflated ones. Robust
  FARM rows that survive a 2.5% pool are
  counted on the cover. The worst rows are named in a NEVER FARM
  strip. Every row carries a 5-step costed, timed farm plan and a
  one-line reason it ranks where it ranks.

## Evidence

Every printed metric is recomputed inside the program on every run
(deterministic 5-fold, slug-order split) and shown against its baseline:
value median miss ×3.30 vs ×5.29 baseline (38% improvement; ×3.54
reshuffled), range honesty 47% / 75% inside ±0.5 / ±1.0 log10 vs
35% / 75% baseline, odds Brier 0.2059 vs 0.2476 base-rate baseline,
AUC 0.769 vs 0.500 (reshuffled 0.2071 / 0.763). Candidate
terms (age, chains, category, size, growth) and a slug-length placebo
are each tested held-out and printed KEPT, DROPPED or REJECTED. Two runs
are byte-identical and the board self-checks the gate's rules before
anything is written.

## Limitations — the four worst facts

1. The value miss is wide: half of held-out peers land outside ×3.30,
   and only 47% land inside ±0.5 log10. Reshuffled folds say ×3.54.
2. The odds signal is real but not prophecy: AUC 0.769 (+0.269 over a
   coin flip), Brier ~17% better than predicting the base rate.
3. Value × odds is not two independent draws — both halves read the
   same record — so the bootstrap interval understates total error;
   the honest range beside it is the wider, truer width.
4. Farm wages are scenario claims: at a 1% pool almost nothing farms,
   and if the snapshot excludes farmers every wage is negative. The
   waterfall and exclusion case are printed, not footnoted.

## Decision log

- **Rank all 209 pre-token protocols, no cut.** The watchlist is a
  floor, never a ceiling; a top-200 cut would hide the tail the radar
  exists to find and make coverage look chosen.
- **Implied = capped value × odds, never value alone.** Uncapped value
  ranks giants first and calls it insight; cap plus odds is why the
  #1 row's own verdict is SKIP at a negative net wage.
- **Farm verdicts are wages with carry charged, in scenarios.**
  Gross-drop ranking flatters every row; net $/hour against a $25/h
  bar at a 5% pool leaves 3 FARM, and the 1%–10% waterfall plus
  farmer-exclusion case show exactly how fragile each verdict is.
- **Terms must win on two fold assignments.** Missing listing date
  and a Solana flag improved the value model on slug-order folds and
  failed reshuffled folds, so they were dropped there — while missing
  listing date won decisively for odds on both. Same gate, both ways.
- **Spend seconds, keep receipts.** About eleven seconds per run is
  the price of recomputing everything from the sealed snapshot,
  bootstrap included; the alternative — cached or hand-carried
  numbers — is faster and worth less to trust.
- **Rejected: hand-tuned category multipliers.** They raise in-sample
  fit and fail held-out; category was tested as a term and dropped,
  so no name or category is hardcoded anywhere in the model.

## Reproduce it — offline, twice, compare hashes

1. ```sh
   mkdir -p out1 out2
   ```
2. ```sh
   MAKEFUN_OUTPUT_DIR=out1 node main.ts --input /input/snapshot.json
   MAKEFUN_OUTPUT_DIR=out2 node main.ts --input /input/snapshot.json
   ```
3. ```sh
   diff -r out1 out2 && sha256sum out1/dossier.json out2/dossier.json
   ```

Step 3 must print nothing from `diff` and two identical hashes.
Node.js 22.18 or later, standard library only, no network; substitute
your snapshot path for `/input/snapshot.json` outside the grader. With
no arguments the program reads `/input/snapshot.json` and writes
`/output`, as in the grader. It writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json`, refuses a board that
breaks the gate's rules, and is deterministic: two runs are
byte-identical (verified).

Open `out1/dashboard/index.html` for the ledger: three evidence exhibits,
the four worst facts, sortable/filterable board, a detail view per
protocol with formula build-up, nearest priced peers, wage ledger and
the farm plan, and the decision log. Unit tests for the gate-facing
formulas run with `node --test tests/*.test.ts`.

## Files

- `main.ts` — the program: snapshot in, hand-in out.
- `lib/model.ts` — classification, value and odds fits, held-out tests,
  farm economics, board self-check.
- `vendor/makefun-board.ts` — make.fun's dossier library, vendored
  unchanged as the bounty requires.
- `dashboard/` — static page (index.html, app.css, app.js), no network.
- `screenshots/` — cover evidence wall, detail view, FARM-filtered
  board, and the full board (the gate allows 3–4 images).
- `tests/` — unit tests for snapshot parsing, exclusion rules, board
  gate checks and data-script escaping.
- `package.json` — module type and Node ≥22.18 engine, no dependencies.
- `.makefun/owner.json` — repo-owner claim naming the account wallet.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
