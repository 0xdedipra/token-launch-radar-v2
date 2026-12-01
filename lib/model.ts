// Token Launch Radar v2: a fitted model, not a hand-picked multiple.
//
// The model is learned from the snapshot itself. The "peers' record" is the set of protocols that
// already have a token (market cap and TVL both recorded): what the market actually paid, per dollar
// of TVL, for protocols like each pre-token candidate. A candidate's implied value is
//
//   implied = TVL x category multiple x (product of the adjustment factors that survived testing)
//
// Every candidate factor — 7-day growth, age, chain breadth, protocol size, and a noise control
// built from a hash of the slug — is put through held-out validation twice: the peers are split into two halves by
// slug-hash parity, the model is fitted on one half and scored on the other, then the halves swap.
// A factor is kept only if it lowers the held-out median absolute log error in BOTH directions by
// more than a small margin; otherwise it is dropped and the verdict is published in the data the
// dashboard renders. The noise control exists to prove the test can say no.
//
// Launch odds come from the snapshot too: each category's own tokenisation rate (the share of its
// protocols that already record a token, shrunk toward the global rate), discounted by the age of
// the candidate — the longer a protocol has run without a token, the less likely one is imminent.
//
// Everything is deterministic: no clock, no randomness. "Now" is the snapshot's as_of date and every
// pseudo-random choice is a hash of the slug, so two runs write byte-identical output.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const YEAR_DAYS = 365.25;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round3 = (n: number): number => Math.round(n * 1e3) / 1e3;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** The median of a non-empty list, on a sorted copy so the caller's order survives. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** FNV-1a over the slug: the radar's only source of pseudo-randomness, and it is not random. */
export function slugHash(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The slug's hash as a number in [0, 1): the noise control's raw material. */
export function hash01(slug: string): number {
  return slugHash(slug) / 4_294_967_296;
}

/** Whole days between the listing date and the snapshot's as_of; null when either is unusable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Age in years (two decimals for display, full precision inside the model via ageDays). */
export function ageYears(asOf: string, listedAt: string | null): number | null {
  const days = ageDays(asOf, listedAt);
  return days === null ? null : Math.round((days / YEAR_DAYS) * 100) / 100;
}

/** Whether a protocol records no token at all: no CoinGecko id and no symbol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** The peers' record: tokenised protocols with a real market cap and real TVL to learn from. */
export function isPeer(p: SnapshotProtocol): boolean {
  return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

// ---------------------------------------------------------------- the product screen

/** Categories that are products of assets that already trade, never pre-token launches. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** Exchange names: a protocol whose name opens with one of these, followed by a space, is the exchange's own product. */
const PRODUCT_EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_END = / (V2|v2|2\.0)$/;

/**
 * Why a pre-token protocol is screened aside as a product, or null when it belongs on the board.
 * A wrapped, staked or bridged claim on a token that already trades — or an exchange's own
 * product — has no pre-token launch to price or farm, however large its TVL: WBTC's billions are
 * Bitcoin's value passing through, not a launch waiting to happen. This mirrors the exclusion the
 * snapshot's own watchlist applies. Watchlist slugs are exempt: the watchlist is the reader's own
 * call, and every one of its slugs must stay on the board.
 */
export function productReason(p: SnapshotProtocol, watch: Set<string>): string | null {
  if (watch.has(p.slug)) return null;
  const word = PRODUCT_WORD.exec(p.name);
  if (word !== null) {
    return word[1]!.toLowerCase() === 'wrapped'
      ? 'Wrapped or bridged product: the parent token already trades, so there is no pre-token launch to farm.'
      : 'Staked product: the underlying token already trades, so there is no pre-token launch to farm.';
  }
  if (VERSION_END.test(p.name)) return 'A later version of a protocol line whose token already trades: no pre-token launch to farm.';
  const exchange = PRODUCT_EXCHANGES.find((e) => p.name.startsWith(`${e} `));
  if (exchange !== undefined) return `${exchange}'s own product: an exchange does not launch a farmable pre-token.`;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) {
    return `${p.category} product: a claim on assets that already trade, not a pre-token launch.`;
  }
  return null;
}

// ---------------------------------------------------------------- the fitted value model

/** The candidate adjustment terms, in the order the validation tests them. Size is tested last,
 * after the original four, so each earlier term's verdict is computed against the same model it
 * faced before size existed. */
export type TermName = 'growth' | 'age' | 'breadth' | 'noise' | 'size';
export const TERM_ORDER: TermName[] = ['growth', 'age', 'breadth', 'noise', 'size'];

/** Human labels for the dashboard's validation strip. */
export const TERM_LABELS: Record<TermName, string> = {
  growth: '7-day TVL growth',
  age: 'protocol age',
  breadth: 'chain breadth',
  noise: 'noise control (slug hash)',
  size: 'protocol size (log10 TVL)',
};

/** The weight grids each term is fitted over, on the training peers only. */
const WEIGHT_GRIDS: Record<TermName, number[]> = {
  growth: [-0.5, 0, 0.25, 0.5, 0.75, 1, 1.5, 2],
  age: [-0.6, -0.3, 0, 0.3, 0.6, 0.9],
  breadth: [-0.3, -0.15, 0, 0.15, 0.3, 0.45],
  noise: [-1, -0.5, 0, 0.5, 1],
  size: [-0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3],
};

/** A category median is shrunk toward the global median with weight n/(n+SHRINK_PEERS) of its own. */
const SHRINK_PEERS = 10;
/** A term must beat the model without it by more than this relative margin, in both directions. */
const KEEP_MARGIN = 0.002;
/** The age a peer or candidate is treated as having when the snapshot records no listing date. */
const DEFAULT_AGE_YEARS = 2;

/** One term's multiplicative factor for one protocol, under `weight`. Always within [0.05, 5]. */
export function termFactor(term: TermName, weight: number, p: SnapshotProtocol, asOf: string): number {
  let f = 1;
  if (term === 'growth') {
    const g = clamp(finite(p.change_7d, 0), -60, 120);
    f = 1 + (weight * g) / 100;
  } else if (term === 'age') {
    const years = ageYears(asOf, p.listed_at) ?? DEFAULT_AGE_YEARS;
    f = 1 + weight * (Math.min(years, 5) / 5 - 0.5);
  } else if (term === 'breadth') {
    f = 1 + (weight * Math.log(Math.max(1, p.chains.length))) / 2;
  } else if (term === 'size') {
    // A slope on log10 TVL, centred on $100M (10^8): each decade of size above or below that centre
    // scales the value by 10^weight, so a fitted slope of -0.2 prices a $1B protocol at 0.63x an
    // otherwise identical $100M one — the multiple itself falls (or rises) with protocol size.
    f = Math.pow(10, weight * (Math.log10(Math.max(1, p.tvl_usd)) - 8));
  } else {
    f = 1 + weight * (hash01(p.slug) - 0.5);
  }
  return clamp(f, 0.05, 5);
}

/** A fitted model: shrunk category multiples plus the weights of the terms it carries. */
export interface FittedModel {
  global_multiple: number;
  multiples: Map<string, number>;
  weights: Partial<Record<TermName, number>>;
  terms: TermName[];
}

/** The q-th percentile of an ascending-sorted list, by linear interpolation between closest ranks. */
function percentile(sorted: number[], q: number): number {
  if (sorted.length === 1) return sorted[0]!;
  const at = q * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/**
 * Category multiples fitted on `train`: each category's median mcap/TVL, made robust three ways.
 * (1) Peer multiples are winsorised at their 5th and 95th percentiles before any median is taken:
 * one freak peer otherwise sets its whole category's price — Prediction Market's only peer trades
 * at 400x TVL, and unwinsorised it priced Polymarket International at $25.7B on $320M of TVL.
 * (2) Each category median is shrunk toward the global median with weight n/(n+10), so a category
 * with a single peer is priced almost entirely by the global record, not by that one observation.
 * (3) The final multiple is capped at the 95th percentile of peer multiples, so no category is
 * priced beyond what all but the most extreme 5% of peers actually achieved.
 */
function fitMultiples(train: SnapshotProtocol[]): { global: number; multiples: Map<string, number> } {
  const ratios = train.map((p) => p.mcap_usd! / p.tvl_usd);
  const sorted = [...ratios].sort((a, b) => a - b);
  const p05 = percentile(sorted, 0.05);
  const p95 = percentile(sorted, 0.95);
  const winsorised = ratios.map((r) => clamp(r, p05, p95));
  const global = median(winsorised);
  const byCategory = new Map<string, number[]>();
  train.forEach((p, i) => {
    const key = p.category ?? '';
    const list = byCategory.get(key) ?? [];
    list.push(winsorised[i]!);
    byCategory.set(key, list);
  });
  const multiples = new Map<string, number>();
  for (const [category, rs] of byCategory) {
    const n = rs.length;
    const shrunk = (n * median(rs) + SHRINK_PEERS * global) / (n + SHRINK_PEERS);
    multiples.set(category, Math.min(shrunk, p95));
  }
  return { global, multiples };
}

/** The multiple a fitted model assigns a category, the global when the category has no peers. */
export function multipleFor(model: FittedModel, category: string | null): number {
  return model.multiples.get(category ?? '') ?? model.global_multiple;
}

/** A peer's predicted market cap under a fitted model. */
function predict(model: FittedModel, p: SnapshotProtocol, asOf: string): number {
  let v = p.tvl_usd * multipleFor(model, p.category);
  for (const term of model.terms) v *= termFactor(term, model.weights[term] ?? 0, p, asOf);
  return v;
}

/** The held-out score: median absolute log error of a fitted model over a set of peers. */
function heldOutError(model: FittedModel, test: SnapshotProtocol[], asOf: string): number {
  return median(test.map((p) => Math.abs(Math.log(predict(model, p, asOf) / p.mcap_usd!))));
}

/**
 * Fit a model carrying `terms` on `train`: multiples first, then each term's weight in turn by grid
 * search against the training error, earlier terms held at the weights already chosen.
 */
function fitModel(train: SnapshotProtocol[], terms: TermName[], asOf: string): FittedModel {
  const { global, multiples } = fitMultiples(train);
  const model: FittedModel = { global_multiple: global, multiples, weights: {}, terms: [...terms] };
  for (const term of terms) {
    let bestWeight = 0;
    let bestError = Infinity;
    for (const w of WEIGHT_GRIDS[term]) {
      model.weights[term] = w;
      const err = heldOutError(model, train, asOf);
      if (err < bestError) {
        bestError = err;
        bestWeight = w;
      }
    }
    model.weights[term] = bestWeight;
  }
  return model;
}

// ---------------------------------------------------------------- held-out validation, twice

/** One term's verdict: both directions' held-out errors, without and with the term. */
export interface TermValidation {
  term: TermName;
  label: string;
  kept: boolean;
  held_out: {
    fit_a_test_b: { without: number; with: number };
    fit_b_test_a: { without: number; with: number };
  };
}

/** The validation record the dashboard publishes: the method, the split, every term's verdict. */
export interface Validation {
  method: string;
  peers: number;
  half_a: number;
  half_b: number;
  keep_margin: number;
  terms: TermValidation[];
  kept_terms: TermName[];
  final_weights: Partial<Record<TermName, number>>;
  global_multiple: number;
}

/**
 * Split the peers by slug-hash parity and test each candidate term in both directions. A term joins
 * the model only when adding it lowers the held-out error on the far half, whichever half fitted.
 * Returns the terms record, the kept list, and the two halves' sizes for the published validation.
 */
export function validateTerms(peers: SnapshotProtocol[], asOf: string): { terms: TermValidation[]; kept: TermName[]; half_a: number; half_b: number } {
  const halfA = peers.filter((p) => slugHash(p.slug) % 2 === 0);
  const halfB = peers.filter((p) => slugHash(p.slug) % 2 === 1);
  const kept: TermName[] = [];
  const terms: TermValidation[] = [];
  for (const term of TERM_ORDER) {
    const withoutAB = heldOutError(fitModel(halfA, kept, asOf), halfB, asOf);
    const withAB = heldOutError(fitModel(halfA, [...kept, term], asOf), halfB, asOf);
    const withoutBA = heldOutError(fitModel(halfB, kept, asOf), halfA, asOf);
    const withBA = heldOutError(fitModel(halfB, [...kept, term], asOf), halfA, asOf);
    const isKept = withAB < withoutAB * (1 - KEEP_MARGIN) && withBA < withoutBA * (1 - KEEP_MARGIN);
    if (isKept) kept.push(term);
    terms.push({
      term,
      label: TERM_LABELS[term],
      kept: isKept,
      held_out: {
        fit_a_test_b: { without: round4(withoutAB), with: round4(withAB) },
        fit_b_test_a: { without: round4(withoutBA), with: round4(withBA) },
      },
    });
  }
  return { terms, kept, half_a: halfA.length, half_b: halfB.length };
}

// ---------------------------------------------------------------- launch odds

/** Each category's tokenisation rate from the snapshot, shrunk toward the global rate. */
export function categoryOdds(snapshot: Snapshot): { global_rate: number; rates: Map<string, number> } {
  const SHRINK = 8;
  const total = snapshot.protocols.length;
  const tokenised = snapshot.protocols.filter((p) => !isPreToken(p)).length;
  const globalRate = tokenised / total;
  const counts = new Map<string, { n: number; tok: number }>();
  for (const p of snapshot.protocols) {
    const key = p.category ?? '';
    const c = counts.get(key) ?? { n: 0, tok: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.tok += 1;
    counts.set(key, c);
  }
  const rates = new Map<string, number>();
  for (const [category, c] of counts) rates.set(category, (c.tok + SHRINK * globalRate) / (c.n + SHRINK));
  return { global_rate: globalRate, rates };
}

/** A pre-token protocol's launch odds in (0, 1): its category's rate, discounted by its age. */
export function launchOdds(p: SnapshotProtocol, asOf: string, odds: { global_rate: number; rates: Map<string, number> }): number {
  const base = odds.rates.get(p.category ?? '') ?? odds.global_rate;
  const years = ageYears(asOf, p.listed_at) ?? DEFAULT_AGE_YEARS;
  const discounted = base / (1 + 0.12 * years);
  return round3(clamp(discounted, 0.02, 0.95));
}

// ---------------------------------------------------------------- farm plans

/** The capital band a farm plan works with, scaled to the protocol's own TVL. */
function capitalBand(tvl: number): { lo: number; hi: number } {
  if (tvl >= 1_000_000_000) return { lo: 100, hi: 500 };
  if (tvl >= 100_000_000) return { lo: 50, hi: 250 };
  if (tvl >= 10_000_000) return { lo: 25, hi: 100 };
  return { lo: 10, hi: 50 };
}

/** The chains a plan names: the first two, or a plain phrase when the snapshot names none. */
function chainPhrase(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'its main chain';
  if (p.chains.length === 1) return p.chains[0]!;
  return `${p.chains[0]} and ${p.chains[1]}`;
}

/** The category's core qualifying action, written for a farmer, with the protocol's own name in it. */
function coreAction(p: SnapshotProtocol, band: { lo: number; hi: number }): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const chains = chainPhrase(p);
  const amt = `$${band.lo}-$${band.hi}`;
  if (c.includes('dex')) return `Swap ${amt} of volume through ${name} on ${chains}, splitting it across at least 3 separate days so the activity reads as real usage, not a single pass.`;
  if (c.includes('lend') || c.includes('cdp')) return `Supply ${amt} of USDC or ETH as collateral in ${name} on ${chains}, then borrow a small amount against it and repay once, so both sides of the market see the wallet.`;
  if (c.includes('liquid staking') || c.includes('restaking') || c.includes('staking')) return `Stake ${amt} of the chain's native asset through ${name} on ${chains} and hold the liquid receipt token in the same wallet for the full plan window.`;
  if (c.includes('bridge')) return `Bridge ${amt} of USDC through ${name} to ${chains}, then make one real transaction on the far side before bridging anything back.`;
  if (c.includes('derivative') || c.includes('perpetual')) return `Deposit ${amt} of USDC margin on ${name}, open and close 2-3 small hedged trades across separate days, and leave the account funded between sessions.`;
  if (c.includes('rwa')) return `Mint ${amt} of ${name}'s yield-bearing asset on ${chains} and hold it untouched; RWA points, where they exist, reward duration over churn.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield')) return `Deposit ${amt} into one of ${name}'s curated vaults on ${chains} and keep the vault shares; add a second smaller deposit 2-3 weeks later.`;
  if (c.includes('prediction')) return `Fund ${amt} on ${name} and take positions in 3-4 different markets over 2 weeks, settling at least one to completion.`;
  if (c.includes('insurance')) return `Buy ${amt} of cover from ${name} on ${chains} for a position you actually hold elsewhere, and keep the policy active for its full term.`;
  if (c.includes('launchpad')) return `Commit ${amt} across 2-3 sales or staking tiers on ${name}, keeping the stake locked for the full lock-up each sale asks for.`;
  return `Deposit ${amt} of USDC into ${name} on ${chains} and keep the position open, adding one small top-up deposit in week 3 or 4.`;
}

/**
 * A protocol's farm plan: five steps, each a concrete action carrying a dollar cost range and a
 * time range, personalised with the protocol's name, chains and scale. Generated from the record,
 * never from a hand-written list of protocols.
 */
export function farmSteps(p: SnapshotProtocol, asOf: string): string[] {
  const band = capitalBand(p.tvl_usd);
  const years = ageYears(asOf, p.listed_at);
  const holdWeeks = years !== null && years < 1 ? '6-10 weeks' : '4-8 weeks';
  return [
    `Set up a fresh wallet for ${p.name} only, fund it with $${band.lo}-$${band.hi} plus $5-$15 of gas money on ${chainPhrase(p)}, and write the seed phrase down offline. Setup time: 10-15 minutes.`,
    `${coreAction(p, band)} Budget the full $${band.lo}-$${band.hi} for this step; allow 20-40 minutes on the first day.`,
    `Repeat one small qualifying action on ${p.name} every week — a deposit, a swap, a borrow or a vote — at $2-$10 of gas per touch, 5-10 minutes a time, for ${holdWeeks}.`,
    `Hold the core position untouched for ${holdWeeks} so it appears in several weekly snapshots; check the balance once a week, 2-3 minutes, and never chase a points page that asks for a fee.`,
    `From week 4 on, spend 10-15 minutes a week checking ${p.name}'s own announcements for a points, season or snapshot post, and keep a dated log of every transaction so the position can be proven or unwound in under 30 minutes.`,
  ];
}

// ---------------------------------------------------------------- the board

/** One row of board.json: a ranked pre-token protocol with its fitted value and its farm plan. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token';
  implied_value_usd: number;
  farm_steps: string[];
}

/** A board row as the dashboard carries it: the board fields plus the model's working. */
export interface RadarRow extends BoardRow {
  multiple: number;
  factors: Partial<Record<TermName, number>>;
  odds: number;
  lane: 'watchlist' | 'early';
  age_years: number | null;
}

/** A tokenised protocol set aside from the ranking, priced at the market's own figure. */
export interface SetAsideRow {
  slug: string;
  name: string;
  symbol: string | null;
  mcap_usd: number | null;
  reason: string;
}

/** A pre-token protocol screened aside as a product: no launch to price, with the reason why. */
export interface ProductRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  reason: string;
}

/** The headline counts the dashboard's integrity strip renders. */
export interface RadarStats {
  as_of: string;
  protocols_total: number;
  ranked: number;
  set_aside: number;
  products: number;
  watchlist_covered: number;
  watchlist_total: number;
  peers: number;
}

/** Everything data.js carries: stats, the validation record, the ranked rows, both set-aside lists. */
export interface RadarData {
  as_of: string;
  source: string;
  model_version: string;
  stats: RadarStats;
  validation: Validation;
  rows: RadarRow[];
  setAside: SetAsideRow[];
  products: ProductRow[];
}

/** Why a tokenised protocol is set aside, in one short sentence from its own record. */
function setAsideReason(p: SnapshotProtocol): string {
  if (p.symbol !== null && p.mcap_usd !== null && p.mcap_usd > 0) return `Already trades as ${p.symbol}; shown at its market cap, not a model value.`;
  if (p.mcap_usd !== null && p.mcap_usd > 0) return 'Already has a token with a market cap in the snapshot; priced at market.';
  if (p.symbol !== null) return `Records the token ${p.symbol} but the snapshot carries no market cap for it.`;
  return 'Records a token on CoinGecko but the snapshot carries no market cap for it.';
}

/**
 * Build the whole radar from the snapshot: validate the terms on the peers' record, refit on all
 * peers, screen wrapped and exchange products out of the pre-token pool, price and rank what is
 * left, and set the tokenised protocols aside at market. Every protocol is accounted for exactly
 * once: ranked, set aside at market, or screened aside as a product.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const peers = snapshot.protocols.filter(isPeer);
  const { terms, kept, half_a, half_b } = validateTerms(peers, asOf);
  const model = fitModel(peers, kept, asOf);
  const odds = categoryOdds(snapshot);
  const watch = new Set(snapshot.watchlist);

  const screened = new Map<string, string>();
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    const reason = productReason(p, watch);
    if (reason !== null) screened.set(p.slug, reason);
  }

  const scored = snapshot.protocols
    .filter((p) => isPreToken(p) && !screened.has(p.slug))
    .map((p) => {
      const multiple = multipleFor(model, p.category);
      const factors: Partial<Record<TermName, number>> = {};
      let value = p.tvl_usd * multiple;
      for (const term of kept) {
        const f = termFactor(term, model.weights[term] ?? 0, p, asOf);
        factors[term] = round4(f);
        value *= f;
      }
      return { p, multiple, factors, implied: Math.max(1, Math.round(value)) };
    });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const rows: RadarRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    token_status: 'pre-token',
    implied_value_usd: s.implied,
    farm_steps: farmSteps(s.p, asOf),
    multiple: round4(s.multiple),
    factors: s.factors,
    odds: launchOdds(s.p, asOf, odds),
    lane: watch.has(s.p.slug) ? 'watchlist' : 'early',
    age_years: ageYears(asOf, s.p.listed_at),
  }));

  const board: BoardRow[] = rows.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    listed_at: r.listed_at,
    token_status: r.token_status,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));

  const setAside: SetAsideRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p))
    .map((p) => ({ slug: p.slug, name: p.name, symbol: p.symbol, mcap_usd: p.mcap_usd, reason: setAsideReason(p) }))
    .sort((a, b) => (b.mcap_usd ?? -1) - (a.mcap_usd ?? -1) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  const products: ProductRow[] = snapshot.protocols
    .filter((p) => screened.has(p.slug))
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: screened.get(p.slug)! }))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  const validation: Validation = {
    method:
      'Peers split into two halves by slug-hash parity. Each candidate term is fitted on one half and scored by median absolute log error on the other, then the halves swap. A term is kept only if it lowers the held-out error in both directions by more than the keep margin.',
    peers: peers.length,
    half_a,
    half_b,
    keep_margin: KEEP_MARGIN,
    terms,
    kept_terms: kept,
    final_weights: Object.fromEntries(kept.map((t) => [t, model.weights[t] ?? 0])),
    global_multiple: round4(model.global_multiple),
  };

  const radar: RadarData = {
    as_of: asOf,
    source: snapshot.source,
    model_version: 'radar-2',
    stats: {
      as_of: asOf,
      protocols_total: snapshot.protocols.length,
      ranked: rows.length,
      set_aside: setAside.length,
      products: products.length,
      watchlist_covered: rows.filter((r) => r.lane === 'watchlist').length,
      watchlist_total: snapshot.watchlist.length,
      peers: peers.length,
    },
    validation,
    rows,
    setAside,
    products,
  };
  return { board, radar };
}

// ---------------------------------------------------------------- the snapshot in, the gate

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isFinite(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, spread, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(isPreToken);
  const screened = preToken.filter((p) => productReason(p, watch) !== null);
  if (board.length !== preToken.length - screened.length) {
    return `the board ranks ${board.length} rows but the snapshot holds ${preToken.length} pre-token protocols, ${screened.length} of them screened aside as products`;
  }
  const slugs = new Set(board.map((r) => r.slug));
  const leaked = screened.filter((p) => slugs.has(p.slug));
  if (leaked.length > 0) return `the board ranks ${leaked.length} screened products: ${leaked.slice(0, 5).map((p) => p.slug).join(', ')}`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1) return `${r.slug} has implied value ${r.implied_value_usd}`;
    const steps = r.farm_steps;
    if (steps.length < 4 || steps.length > 6) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
