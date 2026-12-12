// Token Launch Radar model (TAG entry, token-radar-01).
//
// Idea: a pre-token protocol's launch value is estimated the way public markets price its
// already-launched peers. From the sealed snapshot itself we take every protocol that records a
// token (mcap_usd > 0) and compute its market-cap-to-TVL multiple, grouped by DefiLlama category.
// A pre-token protocol is then valued at its category's median peer multiple, adjusted by three
// transparent factors that also come only from the snapshot:
//
//   implied = tvl_usd x category_median_multiple        (peer pricing, clamped)
//           x momentum_factor(change_7d)                 (7-day TVL growth, damped)
//           x maturity_factor(age since listed_at)       (older unlaunched protocols price richer)
//           x breadth_factor(number of chains)           (multi-chain reach, small premium)
//
// Every constant is named below and restated in the dashboard's methodology panel. No protocol
// name is special-cased; the same function scores every row. Values are estimates, not predictions:
// the model prices "what if this launched at peer multiples with today's record", nothing more.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'peer-comp-1';

/** Model constants, mirrored in the dashboard methodology panel. */
export const MODEL = {
  /** Peer multiples are clamped so one outlier category cannot dominate the board. */
  multiple_floor: 0.05,
  multiple_cap: 3.0,
  /** Categories with fewer live peers than this fall back toward the global median. */
  min_peers: 3,
  /** Momentum: 7d TVL growth is clamped, then damped by this weight. */
  growth_floor_pct: -50,
  growth_cap_pct: 100,
  growth_weight: 0.35,
  /** Maturity: factor rises from maturity_floor to 1.0 across maturity_days of tracked age. */
  maturity_floor: 0.75,
  maturity_days: 730,
  unknown_age_days: 300,
  /** Breadth: +2% per extra chain, at most +10%. */
  breadth_per_chain: 0.02,
  breadth_max_chains: 5,
};

/** Board size target: the whole watchlist plus the largest early pre-token protocols. */
export const BOARD_ROWS = 220;
/** Live-token peers shown beside the board for context. */
export const LIVE_ROWS = 24;

export interface CategoryComp {
  category: string;
  peers: number;
  median_multiple: number;
  p25_multiple: number;
  p75_multiple: number;
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  on_watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  /** Low/high band from the category's p25/p75 peer multiples. */
  implied_low_usd: number;
  implied_high_usd: number;
  launch_score: number;
  confidence: 'high' | 'medium' | 'low';
  model: {
    peer_multiple: number;
    peer_count: number;
    peer_source: 'category' | 'blended' | 'global';
    momentum_factor: number;
    maturity_factor: number;
    breadth_factor: number;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  constants: typeof MODEL;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  universe_size: number;
  pretoken_size: number;
  comps: CategoryComp[];
  global_median_multiple: number;
  rows: BoardRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not valid JSON');
  }
  const s = raw as Partial<Snapshot>;
  if (!Array.isArray(s.protocols) || !Array.isArray(s.watchlist) || typeof s.as_of !== 'string') {
    throw new SnapshotError('snapshot lacks protocols, watchlist or as_of');
  }
  return {
    as_of: s.as_of,
    source: typeof s.source === 'string' ? s.source : 'sealed snapshot',
    floor_usd: finite(s.floor_usd, 50_000_000),
    protocols: s.protocols as SnapshotProtocol[],
    watchlist: s.watchlist as string[],
  };
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Categories that are products of an already-traded token or an exchange, never a launch. */
const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Whether a pre-token protocol is a launch candidate rather than a product of a traded token. */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (PRODUCT_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const clampMultiple = (m: number): number =>
  Math.min(MODEL.multiple_cap, Math.max(MODEL.multiple_floor, m));

/** Peer multiples (mcap / TVL) for every protocol that already records a token. */
export function buildComps(protocols: SnapshotProtocol[]): { comps: CategoryComp[]; globalMedian: number; byCategory: Map<string, CategoryComp> } {
  const groups = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const multiple = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(multiple) || multiple <= 0) continue;
    all.push(multiple);
    const key = p.category ?? 'Uncategorized';
    const list = groups.get(key) ?? [];
    list.push(multiple);
    groups.set(key, list);
  }
  all.sort((a, b) => a - b);
  const globalMedian = clampMultiple(quantile(all, 0.5));
  const comps: CategoryComp[] = [];
  const byCategory = new Map<string, CategoryComp>();
  for (const [category, list] of groups) {
    list.sort((a, b) => a - b);
    const comp: CategoryComp = {
      category,
      peers: list.length,
      median_multiple: clampMultiple(quantile(list, 0.5)),
      p25_multiple: clampMultiple(quantile(list, 0.25)),
      p75_multiple: clampMultiple(quantile(list, 0.75)),
    };
    comps.push(comp);
    byCategory.set(category, comp);
  }
  comps.sort((a, b) => b.peers - a.peers);
  return { comps, globalMedian, byCategory };
}

interface Valuation {
  implied: number;
  low: number;
  high: number;
  peerMultiple: number;
  peerCount: number;
  peerSource: 'category' | 'blended' | 'global';
  momentum: number;
  maturity: number;
  breadth: number;
  age: number | null;
}

export function valueProtocol(
  p: SnapshotProtocol,
  asOf: string,
  byCategory: Map<string, CategoryComp>,
  globalMedian: number,
): Valuation {
  const age = ageDays(asOf, p.listed_at);
  const comp = p.category !== null ? byCategory.get(p.category) : undefined;
  let peerMultiple: number;
  let peerCount: number;
  let peerSource: Valuation['peerSource'];
  let lowMult: number;
  let highMult: number;
  if (comp !== undefined && comp.peers >= MODEL.min_peers) {
    peerMultiple = comp.median_multiple;
    peerCount = comp.peers;
    peerSource = 'category';
    lowMult = comp.p25_multiple;
    highMult = comp.p75_multiple;
  } else if (comp !== undefined && comp.peers > 0) {
    // Thin category: shrink its median toward the global median by peer count.
    const w = comp.peers / MODEL.min_peers;
    peerMultiple = clampMultiple(comp.median_multiple * w + globalMedian * (1 - w));
    peerCount = comp.peers;
    peerSource = 'blended';
    lowMult = clampMultiple(comp.p25_multiple * w + globalMedian * (1 - w));
    highMult = clampMultiple(comp.p75_multiple * w + globalMedian * (1 - w));
  } else {
    peerMultiple = globalMedian;
    peerCount = 0;
    peerSource = 'global';
    lowMult = globalMedian * 0.6;
    highMult = globalMedian * 1.6;
  }
  const growth = Math.min(MODEL.growth_cap_pct, Math.max(MODEL.growth_floor_pct, finite(p.change_7d, 0)));
  const momentum = 1 + (growth / 100) * MODEL.growth_weight;
  const ageForModel = age ?? MODEL.unknown_age_days;
  const maturity =
    MODEL.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), MODEL.maturity_days) / MODEL.maturity_days) *
      (1 - MODEL.maturity_floor);
  const breadth = 1 + MODEL.breadth_per_chain * Math.min(Math.max(p.chains.length - 1, 0), MODEL.breadth_max_chains);
  // A category whose peers price identically would collapse the band; widen it to a
  // generic dispersion so the band always communicates uncertainty.
  if (highMult <= lowMult) {
    lowMult = clampMultiple(peerMultiple * 0.65);
    highMult = clampMultiple(peerMultiple * 1.5);
  }
  const factors = momentum * maturity * breadth;
  const implied = Math.max(1, Math.round(p.tvl_usd * peerMultiple * factors));
  const low = Math.max(1, Math.min(implied, Math.round(p.tvl_usd * lowMult * factors)));
  const high = Math.max(implied, Math.round(p.tvl_usd * highMult * factors));
  return { implied, low, high, peerMultiple, peerCount, peerSource, momentum, maturity, breadth, age };
}

/**
 * Launch-window score (0-100): how "ripe" a protocol looks for a launch, from snapshot figures
 * only. Age in the 6-30 month band, positive 7d momentum, larger TVL and tighter peer pricing
 * all raise it. It ranks attention, not value; the board still sorts by implied value.
 */
export function launchScore(p: SnapshotProtocol, v: Valuation): number {
  const age = v.age ?? MODEL.unknown_age_days;
  const ageScore = age < 90 ? age / 90 : age <= 900 ? 1 : Math.max(0.4, 1 - (age - 900) / 1800);
  const growth = finite(p.change_7d, 0);
  const growthScore = Math.min(1, Math.max(0, (growth + 10) / 40));
  const sizeScore = Math.min(1, Math.log10(Math.max(p.tvl_usd, 1)) / 9.3);
  const dispersion = v.high > 0 ? 1 - Math.min(1, (v.high - v.low) / v.high) : 0.5;
  const score = 100 * (0.3 * ageScore + 0.25 * growthScore + 0.3 * sizeScore + 0.15 * dispersion);
  return Math.round(Math.min(100, Math.max(0, score)));
}

export function confidenceOf(p: SnapshotProtocol, v: Valuation): 'high' | 'medium' | 'low' {
  let points = 0;
  if (v.peerSource === 'category' && v.peerCount >= 5) points += 2;
  else if (v.peerCount >= 2) points += 1;
  if (p.tvl_usd >= 50_000_000) points += 1;
  if (v.age !== null) points += 1;
  if (p.change_7d !== null) points += 1;
  return points >= 4 ? 'high' : points >= 2 ? 'medium' : 'low';
}

// ---------------------------------------------------------------- farm plans
// Factual, generic steps per category: what a user actually does with the protocol today.
// No step promises a token or an airdrop; each plan ends with the risk check.

function hashSlug(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h;
}

const CATEGORY_ACTIONS: Record<string, string[]> = {
  Dexs: [
    'Swap small amounts through its pools on a regular schedule so your wallet builds a real usage history',
    'Provide liquidity to a main pool pair and leave it in place for weeks rather than minutes',
    'Use its limit-order or aggregator features if offered, and keep the transaction receipts',
  ],
  Lending: [
    'Supply a mainstream asset (ETH, USDC or a wrapped major) to a core market and keep the position open',
    'Borrow a small amount against the collateral and repay it, so both sides of the market see your activity',
    'Check the rate dashboard weekly and top up or withdraw in small steps instead of one large move',
  ],
  Derivatives: [
    'Open small, low-leverage positions and close them cleanly; size for learning, not for profit',
    'Provide liquidity to its vault or market-maker pool if one exists and monitor the share value',
    'Use its testnet or points dashboard if offered, and link the same wallet you trade with',
  ],
  Yield: [
    'Deposit into one of its main vaults and let the position compound for several weeks',
    'Try a second vault with a different strategy so your activity is not a single deposit',
    'Track the vault APY against the underlying market rate so you know what the protocol adds',
  ],
  CDP: [
    'Open a small collateralised position with a mainstream collateral asset and keep the ratio healthy',
    'Mint a modest amount of its stablecoin and use it in one other protocol, then repay',
    'Watch the liquidation parameters and keep a buffer; a liquidated position helps no one',
  ],
  RWA: [
    'Complete any identity or eligibility checks the protocol requires before depositing',
    'Buy or mint a small position in its tokenised asset and hold it through a full reporting cycle',
    'Read its asset disclosures so you can explain what backs the position',
  ],
  'Risk Curators': [
    'Allocate to one of its curated vaults and compare its performance with the underlying market',
    'Split a second, smaller allocation across a different curator strategy on the same platform',
    'Follow its risk reports; curators reward users who stay through a full cycle',
  ],
  'Onchain Capital Allocator': [
    'Deposit into its main allocation vault and leave the position through at least one rebalance',
    'Review its allocation reports so you understand where the capital is routed',
    'Add a second deposit later rather than one large entry, to show recurring use',
  ],
  'Leveraged Farming': [
    'Open a small leveraged position with conservative leverage and a clear exit level',
    'Harvest and restake rewards on the protocol\u2019s own schedule instead of leaving them idle',
    'Keep the position sized so a sharp market move cannot liquidate it',
  ],
  'Uncollateralized Lending': [
    'Complete the protocol\u2019s credit or identity onboarding before supplying funds',
    'Supply a small amount to a lending pool and let interest accrue for several weeks',
    'Read the default and recovery terms carefully; uncollateralised credit carries real loss risk',
  ],
};

const GENERIC_ACTIONS = [
  'Use the protocol\u2019s core product with a small amount first, end to end, so your wallet has a complete usage trail',
  'Repeat the core action on a weekly rhythm for a month; consistency is what most reward programmes measure',
  'Try one secondary feature (a second pool, market or tool) so your activity is broader than a single click',
];

export function farmSteps(p: SnapshotProtocol): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const actions = CATEGORY_ACTIONS[p.category ?? ''] ?? GENERIC_ACTIONS;
  const pick = hashSlug(p.slug) % actions.length;
  const ordered = [...actions.slice(pick), ...actions.slice(0, pick)];
  const steps: string[] = [
    `Start on ${chain}: bridge or buy a small amount of the chain\u2019s gas token and use a fresh wallet you control, so this activity stays separate from your main funds.`,
    ...ordered.map((a) => `${a} on ${p.name}.`),
    `Join ${p.name}\u2019s official Discord or forum and its governance or community channels, using the same wallet identity where the protocol supports it.`,
    `Keep records: save transaction hashes and dates for every ${p.name} action, so any future claim or review can be evidenced without guesswork.`,
    `Risk check before sizing up: ${p.name} records no token today and may never issue one. Only use funds you can afford to lose, verify contract addresses from official links, and never sign approvals you do not understand.`,
  ];
  return steps.slice(0, 8);
}

// ---------------------------------------------------------------- board build

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist = new Set(snapshot.watchlist);
  const { comps, globalMedian, byCategory } = buildComps(snapshot.protocols);

  const candidates = snapshot.protocols.filter(isLaunchCandidate);
  const early = candidates
    .filter((p) => !watchlist.has(p.slug))
    .sort((a, b) => b.tvl_usd - a.tvl_usd);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of early) {
    if (chosen.size >= BOARD_ROWS) break;
    chosen.set(p.slug, p);
  }

  const valued = [...chosen.values()].map((p) => {
    const v = valueProtocol(p, snapshot.as_of, byCategory, globalMedian);
    return { p, v };
  });
  valued.sort((a, b) => b.v.implied - a.v.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const board: BoardRow[] = valued.map(({ p, v }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    on_watchlist: watchlist.has(p.slug),
    age_days: v.age,
    implied_value_usd: v.implied,
    implied_low_usd: v.low,
    implied_high_usd: v.high,
    launch_score: launchScore(p, v),
    confidence: confidenceOf(p, v),
    model: {
      peer_multiple: Number(v.peerMultiple.toFixed(4)),
      peer_count: v.peerCount,
      peer_source: v.peerSource,
      momentum_factor: Number(v.momentum.toFixed(4)),
      maturity_factor: Number(v.maturity.toFixed(4)),
      breadth_factor: Number(v.breadth.toFixed(4)),
    },
    farm_steps: farmSteps(p),
  }));

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      multiple: Number(((p.mcap_usd as number) / p.tvl_usd).toFixed(3)),
      change_7d: p.change_7d,
    }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    constants: MODEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.on_watchlist).length,
    universe_size: snapshot.protocols.length,
    pretoken_size: snapshot.protocols.filter(isPreToken).length,
    comps: comps.filter((c) => c.peers >= 2).slice(0, 18),
    global_median_multiple: globalMedian,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The gate's board rules, checked locally so a bad board fails here, not at submission. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, needs 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let prev = Number.POSITIVE_INFINITY;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `row ${r.slug} rank ${r.rank}, expected ${i + 1}`;
    if (!slugs.has(r.slug)) return `slug ${r.slug} is not in the snapshot`;
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} implied value is not a positive whole number`;
    if (r.implied_value_usd > prev) return `implied value rises at rank ${r.rank}`;
    prev = r.implied_value_usd;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) return `${r.slug} farm step is ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  if (board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'all implied values are equal';
  return null;
}

/** The dashboard's data script: the same radar object the board was written from. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
