// Unit tests for the gate-facing formulas in lib/model.ts.
// Run: node --test tests/   (Node 22.18+, standard library only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aucScore, boardIssue, brierScore, buildRadar, dataScript,
  isExcludedForm, medianFold, parseSnapshot }
  from '../lib/model.ts';
import type { Protocol, Radar, Snapshot } from '../lib/model.ts';

const proto = (slug: string, name: string, extra: Partial<Protocol> = {}): Protocol => ({
  slug, name, category: 'Dexs', chains: ['Ethereum'], tvl_usd: 60_000_000,
  change_7d: 1, mcap_usd: null, listed_at: '2023-01-01',
  gecko_id: null, symbol: null, ...extra,
});
const snap = (protocols: Protocol[], watchlist: string[]): Snapshot => ({
  as_of: '2026-11-14', source: 'test', floor_usd: 50_000_000,
  protocols, watchlist,
});
const step = 'Do the concrete thing for twenty minutes and log the hash.';
const row = (slug: string, rank: number, value: number) => ({
  slug, rank, implied_value_usd: value,
  farm_steps: [step, step, step, step, step],
});

test('parseSnapshot rejects a snapshot without protocols', () => {
  assert.throws(() => parseSnapshot('{"as_of":"2026-11-14"}'), /protocols/);
  const ok = parseSnapshot(JSON.stringify(snap([proto('a', 'A')], ['a'])));
  assert.equal(ok.protocols.length, 1);
});

test('isExcludedForm separates traded forms from pre-token protocols', () => {
  const traded = new Set(['Acme']);
  assert.equal(isExcludedForm(proto('w', 'Wrapped Acme'), traded), true);
  assert.equal(isExcludedForm(proto('b', 'Binance Earn'), traded), true);
  assert.equal(isExcludedForm(proto('v', 'Acme V2'), traded), true);
  assert.equal(isExcludedForm(proto('c', 'Bridgey', { category: 'Bridge' }), traded), true);
  assert.equal(isExcludedForm(proto('p', 'Plain Protocol'), traded), false);
  // A versioned name whose base does not trade is not excluded by that rule.
  assert.equal(isExcludedForm(proto('q', 'Quiet V2'), traded), false);
});

test('boardIssue enforces ranks, order, watchlist and farm steps', () => {
  const protocols = Array.from({ length: 120 }, (_, i) => proto(`p${i}`, `P${i}`));
  const board = protocols.map((p, i) => row(p.slug, i + 1, 1_000_000 - i));
  assert.equal(boardIssue(board, snap(protocols, ['p0', 'p119'])), null);
  // Watchlist slug missing from the board is refused by name.
  assert.match(boardIssue(board.slice(0, 119), snap(protocols, ['p119'])) ?? '',
    /watchlist protocol p119 missing/);
  // Implied value rising with rank breaks the ranking claim.
  const rising = board.map((r) => ({ ...r }));
  rising[5] = { ...rising[5]!, implied_value_usd: 2_000_000 };
  assert.match(boardIssue(rising, snap(protocols, [])) ?? '', /rises at rank 6/);
  // Farm steps outside 3..12 are refused.
  const thin = board.map((r) => ({ ...r }));
  thin[0] = { ...thin[0]!, farm_steps: [step] };
  assert.match(boardIssue(thin, snap(protocols, [])) ?? '', /1 farm steps/);
});

test('dataScript escapes closing tags for inline embedding', () => {
  const radar = { rows: [{ name: 'x</script>' }] } as unknown as Radar;
  assert.ok(!dataScript(radar).includes('</script>'));
});

test('buildRadar accounting, capped value x odds, held-out metrics', () => {
  const peers = Array.from({ length: 60 }, (_, i) => proto(
    `peer-${i}`, `Peer ${i}`, {
      tvl_usd: 50_000_000 * (1 + i / 10),
      mcap_usd: 40_000_000 * (1 + i / 8), gecko_id: `g${i}`,
      change_7d: (i % 7) - 3, listed_at: '2022-01-01',
    }));
  const candidates = Array.from({ length: 120 }, (_, i) => proto(
    `cand-${i}`, `Candidate ${i}`, {
      tvl_usd: 60_000_000 * (1 + i / 20), change_7d: (i % 5) - 2,
    }));
  const radar = buildRadar(snap([...peers, ...candidates], ['cand-0', 'cand-119']));
  const a = radar.evidence.accounting;
  assert.equal(a.total, 180);
  assert.equal(a.tokenized + a.excluded_forms + a.ranked, a.total);
  assert.equal(a.watchlist_covered, 2);
  assert.ok(radar.evidence.value.median_fold > 0);
  assert.ok(radar.evidence.odds.brier >= 0 && radar.evidence.odds.brier <= 1);
  assert.ok(radar.evidence.odds.auc >= 0 && radar.evidence.odds.auc <= 1);
  for (const r of radar.rows) {
    assert.ok(r.value_capped_usd <= radar.evidence.value.cap_usd);
    // launch_odds_pct is printed rounded to 0.1pt, so allow that rounding.
    assert.ok(Math.abs(r.implied_value_usd
      - r.value_capped_usd * r.launch_odds_pct / 100)
      <= r.value_capped_usd * 0.001 + 1);
    assert.ok(r.farm_steps.length >= 3 && r.farm_steps.length <= 12);
    // Bootstrap interval is ordered and inside the honest range's spirit.
    assert.ok(r.ci_low_usd > 0 && r.ci_low_usd <= r.ci_high_usd);
    assert.ok(r.range_low_usd < r.implied_value_usd
      && r.range_high_usd > r.implied_value_usd);
    // Waterfall: four pool scenarios, wage rises with pool share.
    assert.deepEqual(r.wage_waterfall.map((w) => w.pool_pct),
      [1, 2.5, 5, 10]);
    for (let i = 1; i < 4; i++) {
      assert.ok(r.wage_waterfall[i]!.net_per_hour
        >= r.wage_waterfall[i - 1]!.net_per_hour);
    }
    // Farmer exclusion: gross $0, so the wage is purely negative cost.
    assert.ok(r.exclusion_net_per_hour < 0);
    assert.ok(r.rank_reason.includes('because capped value'));
  }
  // Scenario counts partition the board at every pool share.
  for (const sc of radar.evidence.farm.scenarios) {
    assert.equal(sc.farm_count + sc.marginal_count + sc.skip_count,
      radar.rows.length);
  }
  assert.equal(radar.evidence.farm.exclusion_farm_count, 0);
  assert.ok(radar.evidence.bootstrap.replicates >= 100);
  assert.equal(boardIssue(radar.rows, snap([...peers, ...candidates],
    ['cand-0', 'cand-119'])), null);
});

test('exact metric formulas: median fold, Brier, AUC with ties', () => {
  // Folds of residuals 0, log10(2), -1 are 1, 2, 10; median is 2.
  assert.ok(Math.abs(medianFold([0, Math.log10(2), -1]) - 2) < 1e-12);
  // Even count: folds 1 and 10 average to 5.5.
  assert.equal(medianFold([0, 1]), 5.5);
  // ((0.8-1)^2 + (0.2-0)^2 + (0.5-1)^2) / 3 = 0.33 / 3 = 0.11.
  const brier = brierScore([{ y: 1, pr: 0.8 }, { y: 0, pr: 0.2 },
    { y: 1, pr: 0.5 }]);
  assert.ok(Math.abs(brier - 0.11) < 1e-12);
  // Positives 0.9/0.4 vs negatives 0.4/0.1: wins 2 + (0.5 tie + 1) = 3.5/4.
  assert.equal(aucScore([{ y: 1, pr: 0.9 }, { y: 1, pr: 0.4 },
    { y: 0, pr: 0.4 }, { y: 0, pr: 0.1 }]), 0.875);
  assert.equal(aucScore([{ y: 1, pr: 0.1 }, { y: 0, pr: 0.9 }]), 0);
});
