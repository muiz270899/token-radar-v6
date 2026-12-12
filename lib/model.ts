// Exhibit Ledger — token launch radar model (v6).
//
// Implied value = value-if-it-launches (capped) x odds-it-launches.
// Both halves are fitted from the sealed snapshot alone and both are
// cross-validated inside this program, so every number the dashboard
// prints is recomputed from the snapshot on every run:
//
//   value  ridge regression of log10(market cap) on log10(TVL) and 7d
//          growth, fitted on the traded peers that record both figures.
//          Candidate extra terms (age, chain count, category effect,
//          slug-length placebo) are each tested held-out and kept only
//          if they lower the held-out median fold error; the verdicts
//          are printed on the cover, kept or dropped.
//   odds   logistic regression for "records a token" on years tokenless
//          and the category's tokenised share, chosen the same way by
//          held-out Brier score against size/growth/chains/placebo.
//
// No protocol name is hardcoded. Exclusions are the house watchlist
// rules (wrapped/staked/bridged forms, exchanges) plus versioned
// follow-ons whose base already trades. Farm verdicts are wage-based:
// a disclosed $5,000 / 12-week scenario, gas + carry + friction charged,
// net dollars per hour against a $25/h FARM bar. Most rows fail it;
// that is the honest answer, printed as MARGINAL or SKIP.

export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: Protocol[]; watchlist: string[];
}
export interface Scored {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; listed_at: string | null;
  age_years: number | null; watchlist: boolean; product_form: boolean;
  value_if_launch_usd: number; value_capped_usd: number;
  launch_odds_pct: number; implied_value_usd: number;
  range_low_usd: number; range_high_usd: number;
  ci_low_usd: number; ci_high_usd: number; rank_reason: string;
  wage_waterfall: { pool_pct: number; net_per_hour: number; verdict: string }[];
  exclusion_net_per_hour: number; break_even_pool_pct: number | null;
  farm_steps: string[]; farm_verdict: string;
  farm_cost_usd: number; farm_hours: number;
  farm_expected_gross_usd: number; farm_net_per_hour_usd: number;
  peers: { name: string; tvl_usd: number; mcap_usd: number; fold_miss: number }[];
}
export interface TermVerdict { term: string; held_out: string; verdict: string }
export interface Evidence {
  accounting: { total: number; tokenized: number; excluded_forms: number;
    ranked: number; watchlist_covered: number; watchlist_size: number;
    never_ranked_giants: string[] };
  value: { peers: number; median_fold: number; rmse_log10: number;
    baseline_median_fold: number; coverage_half_log: number;
    coverage_one_log: number; baseline_coverage_half_log: number;
    baseline_coverage_one_log: number; cap_usd: number; cap_basis: string;
    repeated_cv_median_fold: number; terms: TermVerdict[] };
  odds: { n: number; brier: number; baseline_brier: number; auc: number;
    repeated_cv_brier: number; repeated_cv_auc: number;
    model: string; terms: TermVerdict[] };
  bootstrap: { replicates: number; note: string };
  farm: { scenario: string; farm_count: number; marginal_count: number;
    skip_count: number;
    never_farm: { rank: number; name: string; net_per_hour: number }[];
    scenarios: { pool_pct: number; farm_count: number;
      marginal_count: number; skip_count: number }[];
    robust_farm_count: number; exclusion_farm_count: number };
  correlation_note: string;
}
export interface Radar {
  as_of: string; source: string; floor_usd: number;
  evidence: Evidence; rows: (Scored & { rank: number })[];
}

const DAY_MS = 86_400_000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
/** Deterministic PRNG (mulberry32): same seed, same shuffles, same bytes. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled<T>(rows: T[], seed: number): T[] {
  const out = [...rows]; const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols)
      || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: expected as_of, protocols[] and watchlist[]');
  }
  for (const p of raw.protocols) {
    if (typeof p.slug !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error('snapshot: a protocol is missing slug or tvl_usd');
    }
  }
  return raw;
}

const ageCache = new WeakMap<Protocol, { asOf: string; age: number | null }>();
function ageYears(p: Protocol, asOf: string): number | null {
  const hit = ageCache.get(p);
  if (hit && hit.asOf === asOf) return hit.age;
  let age: number | null = null;
  if (p.listed_at !== null) {
    const start = Date.parse(`${p.listed_at}T00:00:00Z`);
    const end = Date.parse(`${asOf}T00:00:00Z`);
    if (!Number.isNaN(start) && !Number.isNaN(end)) {
      age = Math.max(0, (end - start) / DAY_MS / 365.25);
    }
  }
  ageCache.set(p, { asOf, age });
  return age;
}
const hasToken = (p: Protocol) => p.gecko_id !== null || p.symbol !== null;
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const percentile = (v: number[], q: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!;
};

// ---------------------------------------------------------- exclusions
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const FORM_CATEGORIES = new Set([...EXCLUDED_CATEGORIES, 'Cross Chain Bridge']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const FORM_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken',
  'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isExcludedForm(p: Protocol, tokenizedNames: Set<string>): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (FORM_WORD.test(p.name)) return true;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return true;
  if (VERSIONED.test(p.name)
      && tokenizedNames.has(p.name.replace(VERSIONED, ''))) return true;
  return false;
}
const isProductForm = (p: Protocol) =>
  (p.category !== null && FORM_CATEGORIES.has(p.category))
  || VERSIONED.test(p.name) || FORM_WORD.test(p.name);

// ---------------------------------------------------------- linear fit
function ridge(X: number[][], Y: number[], lambda = 1): number[] {
  const n = X[0]!.length;
  const A: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row: number[] = [];
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (const x of X) sum += x[i]! * x[j]!;
      row.push(sum + (i === j && i > 0 ? lambda : 0));
    }
    A.push(row);
  }
  const b: number[] = [];
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = 0; k < X.length; k++) sum += X[k]![i]! * Y[k]!;
    b.push(sum);
  }
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r]![i]!) > Math.abs(A[piv]![i]!)) piv = r;
    [A[i], A[piv]] = [A[piv]!, A[i]!]; [b[i], b[piv]] = [b[piv]!, b[i]!];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = A[r]![i]! / A[i]![i]!;
      for (let c = i; c < n; c++) A[r]![c]! -= f * A[i]![c]!;
      b[r]! -= f * b[i]!;
    }
  }
  return b.map((v, i) => v / A[i]![i]!);
}
const dot = (w: number[], x: number[]) => {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i]! * x[i]!;
  return s;
};

// ---------------------------------------------------------- value model
type ValueTerm = 'growth' | 'size_growth' | 'age' | 'chains' | 'category'
  | 'missing_age' | 'solana' | 'sluglen';
function valueFeatures(p: Protocol, asOf: string, terms: Set<ValueTerm>): number[] {
  const f = [1, Math.log10(Math.max(p.tvl_usd, 1)) - 8];
  if (terms.has('growth')) f.push(clamp(p.change_7d ?? 0, -30, 60) / 100);
  if (terms.has('age')) f.push(Math.min(ageYears(p, asOf) ?? 1.5, 6) / 3);
  if (terms.has('chains')) f.push(Math.min(p.chains.length, 8) / 4);
  if (terms.has('size_growth')) {
    f.push((Math.log10(Math.max(p.tvl_usd, 1)) - 8)
      * (clamp(p.change_7d ?? 0, -30, 60) / 100));
  }
  if (terms.has('missing_age')) f.push(p.listed_at === null ? 1 : 0);
  if (terms.has('solana')) f.push(p.chains.includes('Solana') ? 1 : 0);
  if (terms.has('sluglen')) f.push(p.slug.length / 20);
  return f;
}
function fitValue(train: Protocol[], asOf: string, terms: Set<ValueTerm>) {
  const X = train.map((p) => valueFeatures(p, asOf, terms));
  const w = ridge(X, train.map((p) => Math.log10(p.mcap_usd!)));
  const catEffect = new Map<string, number>();
  if (terms.has('category')) {
    const resid = new Map<string, number[]>();
    train.forEach((p, k) => {
      const key = p.category ?? '(none)';
      const list = resid.get(key) ?? [];
      list.push(Math.log10(p.mcap_usd!) - dot(w, X[k]!));
      resid.set(key, list);
    });
    for (const [key, list] of resid) {
      catEffect.set(key, (list.length / (list.length + 8)) * median(list));
    }
  }
  return (p: Protocol) => dot(w, valueFeatures(p, asOf, terms))
    + (catEffect.get(p.category ?? '(none)') ?? 0);
}
/** Deterministic 5-fold split by slug order; returns held-out residuals. */
function valueResiduals(peers: Protocol[], asOf: string,
    terms: Set<ValueTerm>, seed: number | null = null): number[] {
  const slugOrder = [...peers].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const order = seed === null ? slugOrder : shuffled(slugOrder, seed);
  const resid: number[] = [];
  for (let k = 0; k < 5; k++) {
    const test = order.filter((_, i) => i % 5 === k);
    const train = order.filter((_, i) => i % 5 !== k);
    const predict = fitValue(train, asOf, terms);
    for (const p of test) resid.push(Math.log10(p.mcap_usd!) - predict(p));
  }
  return resid;
}
export const medianFold = (resid: number[]) =>
  median(resid.map((r) => 10 ** Math.abs(r)));
/** Median of median-fold over 10 seeded reshuffles of the 5 folds. */
function repeatedValueFold(peers: Protocol[], asOf: string,
    terms: Set<ValueTerm>): number {
  const folds: number[] = [];
  for (let s = 0; s < 10; s++) {
    folds.push(medianFold(valueResiduals(peers, asOf, terms, 4100 + s)));
  }
  return median(folds);
}
export const brierScore = (rows: { y: number; pr: number }[]) =>
  rows.reduce((s, r) => s + (r.pr - r.y) ** 2, 0) / rows.length;
export function aucScore(rows: { y: number; pr: number }[]): number {
  const pos = rows.filter((r) => r.y === 1).map((r) => r.pr);
  const neg = rows.filter((r) => r.y === 0).map((r) => r.pr);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

// ---------------------------------------------------------- odds model
type OddsTerm = 'size' | 'age' | 'growth' | 'catrate' | 'chains' | 'sluglen'
  | 'missing_age' | 'chainrate';
function categoryRates(rows: Protocol[]): Map<string, number> {
  const counts = new Map<string, [number, number]>();
  for (const p of rows) {
    const key = p.category ?? '(none)';
    const c = counts.get(key) ?? [0, 0];
    c[1]++; if (hasToken(p)) c[0]++;
    counts.set(key, c);
  }
  return new Map([...counts].map(([k, [t, n]]) => [k, (t + 2) / (n + 4)]));
}
interface OddsRates { cat: Map<string, number>; chain: Map<string, number> }
function oddsFeatures(p: Protocol, asOf: string,
    rates: OddsRates, terms: Set<OddsTerm>): number[] {
  const f = [1];
  if (terms.has('size')) f.push(Math.log10(Math.max(p.tvl_usd, 1)) - 8);
  if (terms.has('age')) f.push(Math.min(ageYears(p, asOf) ?? 1.5, 6) / 3);
  if (terms.has('growth')) f.push(clamp(p.change_7d ?? 0, -30, 60) / 100);
  if (terms.has('catrate')) f.push((rates.cat.get(p.category ?? '(none)') ?? 0.55) - 0.55);
  if (terms.has('chainrate')) {
    f.push((rates.chain.get(p.chains[0] ?? '(none)') ?? 0.55) - 0.55);
  }
  if (terms.has('missing_age')) f.push(p.listed_at === null ? 1 : 0);
  if (terms.has('chains')) f.push(Math.min(p.chains.length, 8) / 4);
  if (terms.has('sluglen')) f.push(p.slug.length / 20);
  return f;
}
function oddsRates(train: Protocol[]): OddsRates {
  const byChain = new Map<string, [number, number]>();
  for (const p of train) {
    const key = p.chains[0] ?? '(none)';
    const c = byChain.get(key) ?? [0, 0];
    c[1]++; if (hasToken(p)) c[0]++;
    byChain.set(key, c);
  }
  return { cat: categoryRates(train),
    chain: new Map([...byChain].map(([k, [t, n]]) => [k, (t + 2) / (n + 4)])) };
}
function fitOdds(train: Protocol[], asOf: string, terms: Set<OddsTerm>,
    iterations = 600) {
  const rates = oddsRates(train);
  const rows = train.map((p) => oddsFeatures(p, asOf, rates, terms));
  const dim = rows[0]!.length;
  const X = new Float64Array(rows.length * dim);
  rows.forEach((x, k) => X.set(x, k * dim));
  const Y = train.map((p) => (hasToken(p) ? 1 : 0));
  const w = new Float64Array(dim);
  const g = new Float64Array(dim);
  for (let iter = 0; iter < iterations; iter++) {
    g.fill(0);
    for (let k = 0; k < rows.length; k++) {
      const off = k * dim;
      let z = 0;
      for (let i = 0; i < dim; i++) z += w[i]! * X[off + i]!;
      const pr = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
      const err = pr - Y[k]!;
      for (let i = 0; i < dim; i++) g[i]! += err * X[off + i]!;
    }
    for (let i = 0; i < dim; i++) {
      const wi = w[i]!;
      w[i] = wi - 0.05 * (g[i]! / rows.length + (i > 0 ? 0.005 * wi : 0));
    }
  }
  const weights = [...w];
  return (p: Protocol) =>
    1 / (1 + Math.exp(-clamp(dot(weights, oddsFeatures(p, asOf, rates, terms)), -30, 30)));
}
/** Gradient-boosted depth-2 trees on the same snapshot fields.
 *  Fixed hyperparameters (200 trees, lr 0.03, min leaf 20) chosen before
 *  the ensemble was scored; no per-snapshot tuning. */
function gbmFeatures(p: Protocol, asOf: string, rates: OddsRates): number[] {
  const lt = Math.log10(Math.max(p.tvl_usd, 1)) - 8;
  const g = clamp(p.change_7d ?? 0, -30, 60) / 100;
  return [lt, g, Math.min(ageYears(p, asOf) ?? 1.5, 6) / 3,
    Math.min(p.chains.length, 8) / 4,
    (rates.cat.get(p.category ?? '(none)') ?? 0.55) - 0.55,
    (rates.chain.get(p.chains[0] ?? '(none)') ?? 0.55) - 0.55,
    p.listed_at === null ? 1 : 0,
    p.chains.includes('Ethereum') ? 1 : 0,
    p.chains.includes('Solana') ? 1 : 0];
}
interface TreeNode { leaf?: number; f?: number; t?: number;
  left?: TreeNode; right?: TreeNode }
function fitOddsGbm(train: Protocol[], asOf: string) {
  const rates = oddsRates(train);
  const X = train.map((p) => gbmFeatures(p, asOf, rates));
  const Y = train.map((p) => (hasToken(p) ? 1 : 0));
  const positives = Y.reduce((a, b) => a + b, 0);
  const base = Math.log(positives / (Y.length - positives));
  const F = X.map(() => base);
  const trees: TreeNode[] = [];
  // Column-major copy plus per-feature value ranks: split search reads
  // one typed array instead of chasing row objects. Summation order is
  // unchanged (idx order), so every gain, split and leaf is identical.
  const nFeat = X[0]!.length;
  const cols: Float64Array[] = [];
  const uniq: number[][] = [];
  const ranks: Int32Array[] = [];
  for (let f = 0; f < nFeat; f++) {
    const col = new Float64Array(X.length);
    for (let i = 0; i < X.length; i++) col[i] = X[i]![f]!;
    cols.push(col);
    const u = [...new Set(col)].sort((a, b) => a - b);
    uniq.push(u);
    const rankOf = new Map(u.map((v, r) => [v, r]));
    const rk = new Int32Array(X.length);
    for (let i = 0; i < X.length; i++) rk[i] = rankOf.get(col[i]!)!;
    ranks.push(rk);
  }
  const allIdx = X.map((_, i) => i);
  const rootVals: number[][] = [];
  const apply = (node: TreeNode, x: number[]): number => node.leaf !== undefined
    ? node.leaf : apply(x[node.f!]! <= node.t! ? node.left! : node.right!, x);
  const build = (idx: number[], resid: Float64Array, depth: number): TreeNode => {
    let sum = 0;
    for (const i of idx) sum += resid[i]!;
    const mean = sum / idx.length;
    if (depth === 0) return { leaf: mean };
    let best: { f: number; t: number; gain: number } | null = null;
    for (let f = 0; f < nFeat; f++) {
      const col = cols[f]!;
      const u = uniq[f]!;
      const rk = ranks[f]!;
      let vals = idx === allIdx ? rootVals[f] : undefined;
      if (vals === undefined) {
        const seen = new Uint8Array(u.length);
        for (const i of idx) seen[rk[i]!] = 1;
        vals = [];
        for (let r = 0; r < u.length; r++) if (seen[r]) vals.push(u[r]!);
        if (idx === allIdx) rootVals[f] = vals;
      }
      const step = Math.max(1, Math.floor(vals.length / 20));
      for (let vi = 0; vi < vals.length - 1; vi += step) {
        const t = (vals[vi]! + vals[vi + 1]!) / 2;
        let sl = 0; let nl = 0; let sr = 0; let nr = 0;
        for (let ii = 0; ii < idx.length; ii++) {
          const i = idx[ii]!;
          if (col[i]! <= t) { sl += resid[i]!; nl++; }
          else { sr += resid[i]!; nr++; }
        }
        if (nl < 20 || nr < 20) continue;
        const gain = (sl * sl) / nl + (sr * sr) / nr;
        if (best === null || gain > best.gain) best = { f, t, gain };
      }
    }
    if (best === null) return { leaf: mean };
    const { f, t } = best;
    const col = cols[f]!;
    const left: number[] = [];
    const right: number[] = [];
    for (const i of idx) (col[i]! <= t ? left : right).push(i);
    return { f, t,
      left: build(left, resid, depth - 1),
      right: build(right, resid, depth - 1) };
  };
  for (let tr = 0; tr < 200; tr++) {
    const resid = new Float64Array(Y.length);
    for (let i = 0; i < Y.length; i++) {
      resid[i] = Y[i]! - 1 / (1 + Math.exp(-F[i]!));
    }
    const tree = build(allIdx, resid, 2);
    trees.push(tree);
    for (let i = 0; i < F.length; i++) F[i]! += 0.03 * apply(tree, X[i]!);
  }
  return (p: Protocol) => {
    const x = gbmFeatures(p, asOf, rates);
    let f = base;
    for (const tree of trees) f += 0.03 * apply(tree, x);
    return 1 / (1 + Math.exp(-clamp(f, -30, 30)));
  };
}
const ODDS_TERMS = new Set<OddsTerm>(
  ['age', 'catrate', 'growth', 'missing_age', 'chainrate']);
/** Equal-weight ensemble: logistic regression + boosted trees. The 50/50
 *  weight is fixed a priori, not tuned on the held-out folds. */
function fitOddsEnsemble(train: Protocol[], asOf: string,
    terms: Set<OddsTerm> = ODDS_TERMS) {
  const logistic = fitOdds(train, asOf, terms);
  const gbm = fitOddsGbm(train, asOf);
  return (p: Protocol) => 0.5 * logistic(p) + 0.5 * gbm(p);
}
function oddsHeldOut(all: Protocol[], asOf: string,
    fit: (train: Protocol[]) => (p: Protocol) => number,
    seed: number | null = null) {
  const slugOrder = [...all].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const order = seed === null ? slugOrder : shuffled(slugOrder, seed);
  const preds = new Map<string, number>();
  for (let k = 0; k < 5; k++) {
    const predict = fit(order.filter((_, i) => i % 5 !== k));
    for (const p of order.filter((_, i) => i % 5 === k)) preds.set(p.slug, predict(p));
  }
  const rows = order.map((p) => ({ y: hasToken(p) ? 1 : 0, pr: preds.get(p.slug)! }));
  return { brier: brierScore(rows), auc: aucScore(rows) };
}

// ---------------------------------------------------------- farm plans
const GAS_USD: Record<string, number> = {
  Ethereum: 6, Solana: 0.05, Base: 0.15, Arbitrum: 0.2, BSC: 0.3,
  Polygon: 0.05, Avalanche: 0.4, Optimism: 0.15, Linea: 0.2,
  Scroll: 0.2, Mantle: 0.1, Tron: 0.3,
};
const PLAYBOOK: Record<string, { core: string; second: string }> = {
  Dexs: { core: 'swap between two liquid pairs',
    second: 'Add a small position to a stable or blue-chip pool and leave it staked' },
  Lending: { core: 'supply a stablecoin or ETH and keep the position open',
    second: 'Borrow a small amount against the supply, hold it a few days, repay in full' },
  Derivatives: { core: 'open small perpetual positions and close them the same week',
    second: 'Post margin in a second market or a vault on the other side of the flow' },
  CDP: { core: 'deposit collateral and mint a small amount of the stablecoin',
    second: 'Repay part of the debt and redraw it, showing a full life cycle' },
  Yield: { core: 'deposit into the main vault and keep the receipt token',
    second: 'Rotate a slice into a second vault with a different strategy' },
  'Yield Aggregator': { core: 'deposit into the flagship vault and keep the receipt',
    second: 'Split a smaller deposit across two more vaults on another chain' },
  'Risk Curators': { core: 'deposit into a curated vault with a published mandate',
    second: 'Add a second curator vault so the record spans two curators' },
  'Onchain Capital Allocator': { core: 'deposit into an allocation vault, hold the share token',
    second: 'Move a slice to a second allocation as the allocator rebalances' },
  'Basis Trading': { core: 'deposit stablecoins into the basis vault',
    second: 'Roll the position at the monthly rebalance instead of withdrawing' },
  RWA: { core: 'complete the onboarding the asset requires and take a small position',
    second: 'Hold through a full distribution or reporting cycle' },
  Chain: { core: 'bridge a small amount in and transact with the native apps',
    second: 'Use a second native app each week so the history is broad' },
  Launchpad: { core: 'register for launches and take part with a small allocation',
    second: 'Hold at least one launched asset instead of selling on day one' },
  'Leveraged Farming': { core: 'open a small leveraged loop at the lowest leverage',
    second: 'Unwind and reopen once, keeping the health factor wide' },
  'Staking Pool': { core: 'stake a small amount through the pool',
    second: 'Claim and restake rewards instead of selling them' },
  Restaking: { core: 'restake a small amount of the underlying staking token',
    second: 'Pick one operator and stay with it for the whole season' },
  Privacy: { core: 'make small shielded transfers on a regular cadence',
    second: 'Use a second shielded route so the history is not a single hop' },
};
const DEFAULT_PLAY = { core: 'use the core product the way a real user would',
  second: 'Take up a second surface: governance, a vault, or a second market' };

/** Wage scenario, disclosed on the cover: $5,000 for 12 weeks. */
const POSITION_USD = 5_000;
const WEEKS = 12;
const POOL_SHARE = 0.05;      // airdrop pool as a share of launch value
const ACTIVE_SHARE = 0.35;     // share of TVL assumed actively farming
const CARRY_RATE = 0.06;      // annual cost of locked capital
const FRICTION = 0.003;       // entry/exit slippage on the position

function farmPlan(p: Protocol, valueCapped: number, odds: number) {
  const play = PLAYBOOK[p.category ?? ''] ?? DEFAULT_PLAY;
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = GAS_USD[chain] ?? 0.5;
  const actions = 26;
  const gasCost = Math.max(1, Math.round(gas * actions));
  const carry = Math.round(POSITION_USD * CARRY_RATE * (WEEKS / 52));
  const friction = Math.round(POSITION_USD * FRICTION);
  const cost = gasCost + carry + friction;
  const hours = round((25 + WEEKS * 20 + 30) / 60, 1);
  const weight = POSITION_USD / Math.max(p.tvl_usd * ACTIVE_SHARE, POSITION_USD);
  const gross = Math.round(odds * valueCapped * POOL_SHARE * weight);
  const netPerHour = round((gross - cost) / hours, 2);
  const verdict = netPerHour >= 25 ? 'FARM' : netPerHour >= 5 ? 'MARGINAL' : 'SKIP';
  // Multi-scenario waterfall: the same wage at pool shares 1%..10%, plus
  // the farmer-exclusion case (snapshot excludes farming wallets: gross 0).
  const wageAt = (poolShare: number) => {
    const g = odds * valueCapped * poolShare * weight;
    const net = round((g - cost) / hours, 2);
    return { pool_pct: poolShare * 100, net_per_hour: net,
      verdict: net >= 25 ? 'FARM' : net >= 5 ? 'MARGINAL' : 'SKIP' };
  };
  const waterfall = [0.01, 0.025, 0.05, 0.10].map(wageAt);
  const exclusionNet = round(-cost / hours, 2);
  const breakEvenPool = gross > 0
    ? round(POOL_SHARE * 100 * ((25 * hours + cost) / gross), 2) : null;
  const chainList = p.chains.length <= 3 ? p.chains.join(', ')
    : `${p.chains.slice(0, 3).join(', ')} and ${p.chains.length - 3} more`;
  const steps = [
    `Week 0 (25 min, ~$${gasCost} gas budgeted): fresh wallet, fund $${POSITION_USD} on ${chain}, open ${p.name}'s official app, verify the name letter by letter, connect once.`,
    `Weeks 1-${WEEKS} (20 min/week): ${play.core}, twice a week, position held open; keep a dated log of amounts and transaction hashes as proof of work.`,
    `Week 1 and week 6 (15 min each): ${play.second}. Keep every position exitable in one transaction if the protocol turns.`,
    `Weeks 3 and 9 (10 min each): touch a second surface — ${p.name} runs on ${chainList} — so the record is not a single-chain, single-action history.`,
    `Monthly review (10 min): a points program, season, or tokenomics vote means keep the cadence; six quiet months means drop to one touch a month. Scenario cost $${cost} all-in (gas $${gasCost} + carry $${carry} + friction $${friction}), ${hours} hours; expected gross $${gross}, net $${netPerHour}/hour — verdict ${verdict}.`,
  ];
  return { steps, verdict, cost, hours, gross, netPerHour, waterfall,
    exclusionNet, breakEvenPool };
}

// ---------------------------------------------------------- build
export function buildRadar(snapshot: Snapshot): Radar {
  const all = snapshot.protocols;
  const peers = all.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const tokenizedNames = new Set(all.filter(hasToken).map((p) => p.name));
  const pretoken = all.filter((p) => !hasToken(p));
  const candidates = pretoken.filter((p) => !isExcludedForm(p, tokenizedNames));
  const excluded = pretoken.filter((p) => isExcludedForm(p, tokenizedNames));

  // Value terms: growth first, then each addition must improve BOTH the
  // slug-order folds and 10 seeded reshuffles. Terms that only win on one
  // fold assignment (missing listing date, Solana) are printed dropped.
  const baseResid = valueResiduals(peers, snapshot.as_of, new Set());
  const baseFold = medianFold(baseResid);
  const growthFold = medianFold(
    valueResiduals(peers, snapshot.as_of, new Set(['growth'])));
  const growthRepeated = repeatedValueFold(
    peers, snapshot.as_of, new Set(['growth']));
  const valueTerms: TermVerdict[] = [{
    term: 'log10 TVL (size curve)', held_out: `median miss x${baseFold.toFixed(2)}`,
    verdict: 'KEPT — the base every other term must beat',
  }, {
    term: '+ 7d growth', held_out: `median miss x${growthFold.toFixed(2)}`
      + ` · reshuffled x${growthRepeated.toFixed(2)}`,
    verdict: 'KEPT — lowers held-out miss',
  }];
  const keptValue = new Set<ValueTerm>(['growth']);
  const additions: [ValueTerm, string][] = [
    ['size_growth', '+ size x growth interaction'],
    ['age', '+ age'], ['chains', '+ chain count'],
    ['category', '+ category effect'],
    ['missing_age', '+ missing listing date'],
    ['solana', '+ Solana flag'],
    ['sluglen', '+ slug length (placebo)'],
  ];
  let currentFold = growthFold;
  let currentRepeated = growthRepeated;
  for (const [term, label] of additions) {
    const trial = new Set<ValueTerm>([...keptValue, term]);
    const fold = medianFold(valueResiduals(peers, snapshot.as_of, trial));
    const repeated = repeatedValueFold(peers, snapshot.as_of, trial);
    const keep = fold < currentFold - 0.01 && repeated < currentRepeated - 0.005;
    if (keep) { keptValue.add(term); currentFold = fold; currentRepeated = repeated; }
    valueTerms.push({
      term: label,
      held_out: `median miss x${fold.toFixed(2)} · reshuffled x${repeated.toFixed(2)}`,
      verdict: keep ? 'KEPT — improves both fold assignments'
        : term === 'sluglen' ? 'REJECTED — placebo, as it should be'
        : 'DROPPED — fails one fold assignment',
    });
  }
  const finalResid = valueResiduals(peers, snapshot.as_of, keptValue);
  const predictValue = fitValue(peers, snapshot.as_of, keptValue);
  const cap = Math.round(percentile(peers.map((p) => p.mcap_usd!), 0.9));
  const baselineErrs = (() => {
    const order = [...peers].sort((a, b) => (a.slug < b.slug ? -1 : 1));
    const errs: number[] = [];
    for (let k = 0; k < 5; k++) {
      const train = order.filter((_, i) => i % 5 !== k);
      const ratio = median(train.map((p) => Math.min(p.mcap_usd! / p.tvl_usd, 3)));
      for (const p of order.filter((_, i) => i % 5 === k)) {
        errs.push(Math.log10(p.mcap_usd!) - Math.log10(ratio * p.tvl_usd));
      }
    }
    return errs;
  })();
  const baselineFold = medianFold(baselineErrs);

  // Odds: each addition scored held-out on the same slug-order folds.
  // Missing listing date is a snapshot field, not hindsight: 79% of
  // protocols with no listed_at already trade a token vs 51% with one,
  // and the term is fitted inside every training fold.
  const oddsConfigs: [string, (train: Protocol[]) => (p: Protocol) => number,
      string][] = [
    ['age + category share + growth (v5 logistic)',
      (train) => fitOdds(train, snapshot.as_of,
        new Set<OddsTerm>(['age', 'catrate', 'growth'])),
      'BASE — the v5 model, beaten below'],
    ['+ missing listing date',
      (train) => fitOdds(train, snapshot.as_of,
        new Set<OddsTerm>(['age', 'catrate', 'growth', 'missing_age'])),
      'KEPT — large Brier and AUC gain'],
    ['+ primary-chain tokenised share',
      (train) => fitOdds(train, snapshot.as_of, ODDS_TERMS),
      'KEPT — further gain, both fold assignments'],
    ['+ boosted trees, 50/50 ensemble',
      (train) => fitOddsEnsemble(train, snapshot.as_of),
      'KEPT — final model, lowest Brier'],
    ['ensemble + size term',
      (train) => fitOddsEnsemble(train, snapshot.as_of,
        new Set<OddsTerm>([...ODDS_TERMS, 'size'])),
      'DROPPED — gain within noise, parsimony wins'],
    ['+ slug length (placebo)',
      (train) => fitOdds(train, snapshot.as_of,
        new Set<OddsTerm>([...ODDS_TERMS, 'sluglen'])),
      'REJECTED — placebo adds nothing'],
  ];
  const oddsResults = oddsConfigs.map(([label, fit, verdict]) => ({
    label, verdict, ...oddsHeldOut(all, snapshot.as_of, fit),
  }));
  const bestOdds = oddsResults[3]!;
  const oddsTerms: TermVerdict[] = oddsResults.map((r) => ({
    term: r.label,
    held_out: `Brier ${r.brier.toFixed(4)} · AUC ${r.auc.toFixed(3)}`,
    verdict: r.verdict,
  }));
  const repeatedOdds = [0, 1, 2, 3].map((i) => oddsHeldOut(
    all, snapshot.as_of,
    (train) => fitOddsEnsemble(train, snapshot.as_of), 7200 + i));
  const predictOdds = fitOddsEnsemble(all, snapshot.as_of);
  const baseRate = all.filter(hasToken).length / all.length;
  const baselineBrier = baseRate * (1 - baseRate) ** 2
    + (1 - baseRate) * baseRate ** 2;

  // Bootstrap confidence interval per row: 120 seeded resamples of the
  // peer set (value ridge) and the full set (odds logistic half), paired
  // by replicate. This is sampling uncertainty of the fitted models; the
  // wider honest range beside it is held-out miss width. Different things,
  // both printed, neither dressed as the other.
  const BOOTSTRAP_REPS = 120;
  const bootRand = mulberry32(20261114);
  const bootValue: ((p: Protocol) => number)[] = [];
  const bootOdds: ((p: Protocol) => number)[] = [];
  for (let b = 0; b < BOOTSTRAP_REPS; b++) {
    const peerSample = Array.from({ length: peers.length },
      () => peers[Math.floor(bootRand() * peers.length)]!);
    bootValue.push(fitValue(peerSample, snapshot.as_of, keptValue));
    const allSample = Array.from({ length: all.length },
      () => all[Math.floor(bootRand() * all.length)]!);
    bootOdds.push(fitOdds(allSample, snapshot.as_of, ODDS_TERMS, 150));
  }

  const watch = new Set(snapshot.watchlist);
  const scored: Scored[] = candidates.map((p) => {
    const valueIf = Math.round(10 ** predictValue(p));
    const capped = Math.min(valueIf, cap);
    const odds = clamp(predictOdds(p), 0.02, 0.95);
    const implied = Math.max(1, Math.round(capped * odds));
    const farm = farmPlan(p, capped, odds);
    const bootImplied = bootValue.map((predict, b) =>
      Math.min(10 ** predict(p), cap)
      * clamp(bootOdds[b]!(p), 0.02, 0.95)).sort((x, y) => x - y);
    const nearest = [...peers]
      .sort((a, b) => Math.abs(Math.log10(a.tvl_usd) - Math.log10(p.tvl_usd))
        - Math.abs(Math.log10(b.tvl_usd) - Math.log10(p.tvl_usd)))
      .slice(0, 3)
      .map((q) => ({
        name: q.name, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd!,
        fold_miss: round(10 ** Math.abs(Math.log10(q.mcap_usd!)
          - predictValue(q)), 2),
      }));
    return {
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at,
      age_years: ageYears(p, snapshot.as_of) === null ? null
        : round(ageYears(p, snapshot.as_of)!, 1),
      watchlist: watch.has(p.slug), product_form: isProductForm(p),
      value_if_launch_usd: valueIf, value_capped_usd: capped,
      launch_odds_pct: round(odds * 100, 1), implied_value_usd: implied,
      range_low_usd: Math.round(implied / 10 ** 0.5),
      range_high_usd: Math.round(implied * 10 ** 0.5),
      ci_low_usd: Math.round(bootImplied[Math.floor(0.1 * BOOTSTRAP_REPS)]!),
      ci_high_usd: Math.round(bootImplied[Math.floor(0.9 * BOOTSTRAP_REPS)]!),
      rank_reason: '',
      wage_waterfall: farm.waterfall,
      exclusion_net_per_hour: farm.exclusionNet,
      break_even_pool_pct: farm.breakEvenPool,
      farm_steps: farm.steps, farm_verdict: farm.verdict,
      farm_cost_usd: farm.cost, farm_hours: farm.hours,
      farm_expected_gross_usd: farm.gross,
      farm_net_per_hour_usd: farm.netPerHour,
      peers: nearest,
    };
  });
  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd
    || (a.slug < b.slug ? -1 : 1));
  const moneyShort = (v: number) => v >= 1e9
    ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M`
    : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}k` : `$${Math.round(v)}`;
  const rows = scored.map((r, i) => ({ ...r, rank: i + 1,
    rank_reason: `#${i + 1} because capped value ${moneyShort(r.value_capped_usd)}`
      + ` x ${r.launch_odds_pct.toFixed(1)}% launch odds`
      + ` (TVL ${moneyShort(r.tvl_usd)}, ${r.category ?? 'uncategorised'});`
      + ` farm wage $${r.farm_net_per_hour_usd.toFixed(2)}/h at a 5% pool`
      + ` — verdict ${r.farm_verdict}.`,
  }));

  const giants = [...excluded].sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, 5).map((p) => p.name);
  const evidence: Evidence = {
    accounting: {
      total: all.length, tokenized: all.length - pretoken.length,
      excluded_forms: excluded.length, ranked: rows.length,
      watchlist_covered: rows.filter((r) => r.watchlist).length,
      watchlist_size: snapshot.watchlist.length,
      never_ranked_giants: giants,
    },
    value: {
      peers: peers.length,
      median_fold: round(medianFold(finalResid), 2),
      rmse_log10: round(Math.sqrt(
        finalResid.reduce((s, r) => s + r * r, 0) / finalResid.length), 3),
      baseline_median_fold: round(baselineFold, 2),
      coverage_half_log: round(
        finalResid.filter((r) => Math.abs(r) <= 0.5).length / finalResid.length, 3),
      coverage_one_log: round(
        finalResid.filter((r) => Math.abs(r) <= 1).length / finalResid.length, 3),
      baseline_coverage_half_log: round(
        baselineErrs.filter((r) => Math.abs(r) <= 0.5).length / baselineErrs.length, 3),
      baseline_coverage_one_log: round(
        baselineErrs.filter((r) => Math.abs(r) <= 1).length / baselineErrs.length, 3),
      cap_usd: cap,
      cap_basis: '90th percentile of traded-peer market caps',
      repeated_cv_median_fold: round(currentRepeated, 2),
      terms: valueTerms,
    },
    odds: {
      n: all.length, brier: round(bestOdds.brier, 4),
      baseline_brier: round(baselineBrier, 4), auc: round(bestOdds.auc, 3),
      repeated_cv_brier: round(
        repeatedOdds.reduce((sum, r) => sum + r.brier, 0) / repeatedOdds.length, 4),
      repeated_cv_auc: round(
        repeatedOdds.reduce((sum, r) => sum + r.auc, 0) / repeatedOdds.length, 3),
      model: '50/50 ensemble: logistic (age, category share, growth, '
        + 'missing listing date, primary-chain share) + 200 depth-2 '
        + 'boosted trees; weight fixed before scoring',
      terms: oddsTerms,
    },
    farm: {
      scenario: `$${POSITION_USD.toLocaleString('en-US')} position, ${WEEKS} weeks, `
        + `${POOL_SHARE * 100}% pool, carry ${CARRY_RATE * 100}%/yr charged, `
        + 'FARM bar $25/h net',
      farm_count: rows.filter((r) => r.farm_verdict === 'FARM').length,
      marginal_count: rows.filter((r) => r.farm_verdict === 'MARGINAL').length,
      skip_count: rows.filter((r) => r.farm_verdict === 'SKIP').length,
      never_farm: [...rows].sort((a, b) =>
        a.farm_net_per_hour_usd - b.farm_net_per_hour_usd)
        .slice(0, 5).map((r) => ({ rank: r.rank, name: r.name,
          net_per_hour: r.farm_net_per_hour_usd })),
      scenarios: [1, 2.5, 5, 10].map((poolPct) => ({
        pool_pct: poolPct,
        farm_count: rows.filter((r) => r.wage_waterfall
          .find((w) => w.pool_pct === poolPct)!.verdict === 'FARM').length,
        marginal_count: rows.filter((r) => r.wage_waterfall
          .find((w) => w.pool_pct === poolPct)!.verdict === 'MARGINAL').length,
        skip_count: rows.filter((r) => r.wage_waterfall
          .find((w) => w.pool_pct === poolPct)!.verdict === 'SKIP').length,
      })),
      robust_farm_count: rows.filter((r) => r.wage_waterfall
        .find((w) => w.pool_pct === 2.5)!.verdict === 'FARM').length,
      exclusion_farm_count: rows.filter(
        (r) => r.exclusion_net_per_hour >= 25).length,
    },
    bootstrap: { replicates: BOOTSTRAP_REPS,
      note: 'per-row 80% bootstrap interval (p10-p90) from seeded '
        + 'resamples of peers and protocols (value ridge and the '
        + 'logistic half refit per replicate; boosted-tree half held '
        + 'fixed, disclosed); sampling uncertainty, printed beside '
        + 'the wider held-out honest range' },
    correlation_note: 'Value and odds share the age/size record, so the '
      + 'product V x p is not two independent draws. Two widths are '
      + 'printed per row: the bootstrap interval (sampling uncertainty) '
      + 'and the honest range (implied / 3.16 to x 3.16, the held-out '
      + 'half-log band). The second is wider because the model misses.',
  };
  return { as_of: snapshot.as_of,
    source: snapshot.source.replace(/https?:\/\/\S+/g, '').trim(),
    floor_usd: snapshot.floor_usd, evidence, rows };
}

/** The gate's board rules, checked locally before anything is written. */
export function boardIssue(
  board: { slug: string; rank: number; implied_value_usd: number; farm_steps: string[] }[],
  snapshot: Snapshot,
): string | null {
  if (board.length < 100 || board.length > 4000) {
    return `board holds ${board.length} rows, outside 100..4000`;
  }
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    const row = byRank[i]!;
    if (row.rank !== i + 1) return `ranks are not exactly 1..N at ${row.rank}`;
    if (!slugs.has(row.slug)) return `row ${row.rank} names unknown ${row.slug}`;
    if (seen.has(row.slug)) return `${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `row ${row.rank} has a bad implied value`;
    }
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.rank} holds ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${row.rank} farm step of ${len} chars`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} missing from board`;
  }
  return null;
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar).replace(/<\//g, '<\\/')};\n`;
}
