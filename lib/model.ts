// Token Radar's value model (radar-2-log): one sealed snapshot in, one ranked board out.
//
// The board ranks pre-token protocols by an implied value that follows only from the snapshot's
// own figures. Nothing here names a protocol: the same arithmetic scores every row, and the
// dashboard prints the formula and recomputes each row from its inputs, so a reader can check
// any number on the page against board.json.
//
//   logBase      = ln(1 + tvl_usd / 1_000_000)          diminishing returns: doubling TVL
//                                                       adds less each time, so the board is
//                                                       not just a TVL ranking in disguise
//   growthPct    = clamp(change_7d, -50, +150)          a week of growth, trimmed so one
//                                                       spike cannot carry a protocol
//   growthFactor = 1 + growthPct / 100 * 0.60
//   tenureFactor = 1 + 0.30 * ln(1 + ageDays / 180)     longer listed with no token on
//                                                       record = more pent-up launch value;
//                                                       age unknown counts as 365 days
//   prior        = category prior, 0.70 .. 1.15         what the protocol does shapes what
//                                                       a token could be worth; matched on
//                                                       the category's words, never on a name
//   implied      = round(40_000_000 * logBase * growthFactor * tenureFactor * prior)
//
// A protocol is pre-token when its record carries no token at all (no market cap, no CoinGecko
// id, no symbol). Live-token protocols are set aside and shown with the market's own value,
// never mixed into the ranking. The watchlist is the floor: all 40 of its slugs are ranked,
// plus the strongest pre-token protocols below the floor, by TVL.

/** One protocol entry: exactly the ten fields the sealed snapshot carries. */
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

/** The model's constants, printed on the dashboard so the page and the board agree. */
export interface ModelConstants {
  /** Dollars of TVL that make one unit of log base. */
  log_unit_usd: number;
  /** Dollars one unit of log base is worth before the other factors. */
  value_scale_usd: number;
  /** Weight of the seven-day growth inside its factor. */
  growth_weight: number;
  /** Growth is trimmed to this range, in per cent. */
  growth_min: number;
  growth_max: number;
  /** Days of age that double the tenure logarithm's argument. */
  tenure_half_days: number;
  /** Weight of tenure inside its factor. */
  tenure_weight: number;
  /** Age used when listed_at is unknown. */
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  log_unit_usd: 1_000_000,
  value_scale_usd: 40_000_000,
  growth_weight: 0.6,
  growth_min: -50,
  growth_max: 150,
  tenure_half_days: 180,
  tenure_weight: 0.3,
  unknown_age_days: 365,
};

/** The model's version label, shown on the dashboard. */
export const MODEL_VERSION = 'radar-2-log';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the Live view carries, by market cap. */
export const LIVE_ROWS = 24;

/** One farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json. */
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
  age_days: number | null;
  implied_value_usd: number;
  model: {
    log_base: number;
    growth_pct: number;
    growth_factor: number;
    tenure_factor: number;
    category_prior: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** A board row in the compact form data.js carries, farm plan included. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  log_base: number;
  growth_factor: number;
  tenure_factor: number;
  category_prior: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's value, not a model. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model that scored it. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why a snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * The category prior: what the protocol does, read off its category's words. Lending and
 * trading venues score above par because a token there can capture fees; bridges, liquid
 * staking and exchanges score below par because their value is mostly a claim on something
 * that already trades. Unknown or unlisted categories score exactly par.
 */
export function categoryPrior(category: string | null): number {
  const c = (category ?? '').toLowerCase();
  const word = (w: string): boolean => new RegExp(`\\b${w}\\b`).test(c);
  if (c.includes('liquid staking') || c.includes('liquid restaking') || c.includes('restaked')) return 0.85;
  if (c.includes('bridge')) return 0.85;
  if (word('cex')) return 0.7;
  if (c.includes('lending') || word('cdp') || c.includes('collateral')) return 1.15;
  if (c.includes('perpetual') || c.includes('derivative')) return 1.12;
  if (word('dexs?')) return 1.12;
  if (c.includes('yield')) return 1.1;
  if (c.includes('leveraged farm')) return 1.08;
  if (c.includes('prediction')) return 1.05;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return 1.05;
  if (word('rwa')) return 1.05;
  if (c.includes('staking') || c.includes('restak')) return 0.9;
  return 1;
}

/** The factors and the implied value one protocol gets under `model`. */
export function scoreProtocol(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): { implied: number; logBase: number; growthPct: number; growthFactor: number; tenureFactor: number; prior: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const logBase = Math.log1p(protocol.tvl_usd / model.log_unit_usd);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_max, Math.max(model.growth_min, rawGrowth));
  const growthFactor = 1 + (growthPct / 100) * model.growth_weight;
  const ageForFactor = age ?? model.unknown_age_days;
  const tenureFactor = 1 + model.tenure_weight * Math.log1p(Math.max(ageForFactor, 0) / model.tenure_half_days);
  const prior = categoryPrior(protocol.category);
  const implied = Math.max(1, Math.round(model.value_scale_usd * logBase * growthFactor * tenureFactor * prior));
  return { implied, logBase, growthPct, growthFactor, tenureFactor, prior, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** A whole word that marks a wrapped, staked or bridged product of a token that already trades. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** An exchange's name at the start of a protocol's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
/** Categories that are a claim on a token that already trades, not a launch of their own. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank below the floor: pre-token and not a wrapped, staked, bridged, versioned or exchange product. */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !EXCLUDED_CATEGORIES.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

/** The snapshot's protocols by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug it names is ranked, whatever else the model thinks.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: rankable pre-token protocols below the watchlist floor, by TVL, capped.
  // A chosen protocol stays chosen; the early rows only add what the floor leaves out.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const s = scoreProtocol(p, snapshot.as_of, model);
    return { p, ...s };
  });
  scored.sort(
    (a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0),
  );
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      log_base: round4(s.logBase),
      growth_pct: round4(s.growthPct),
      growth_factor: round4(s.growthFactor),
      tenure_factor: round4(s.tenureFactor),
      category_prior: s.prior,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** One farm step as a single string: its action, then its cost and time, inside 20..600 chars. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 1_000_000_000) return 500;
  if (p.tvl_usd >= 100_000_000) return 250;
  if (p.tvl_usd >= 10_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 90) return 90;
  if (age < 365) return 60;
  return 45;
}

/** Whether the farm's transactions run on Ethereum, where gas costs an order more. */
function runsOnEthereum(p: SnapshotProtocol): boolean {
  return p.chains.includes('Ethereum');
}

/** Which kind of farm this protocol is, from its category's words. */
type Archetype = 'lend' | 'liquidity' | 'bridge' | 'stake' | 'perp' | 'predict' | 'vault' | 'stable' | 'rwa' | 'cover' | 'deposit';

function archetypeOf(p: SnapshotProtocol): Archetype {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lend';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'liquidity';
  if (c.includes('bridge')) return 'bridge';
  if (c.includes('staking') || c.includes('restak')) return 'stake';
  if (c.includes('perpetual') || c.includes('derivative')) return 'perp';
  if (c.includes('prediction')) return 'predict';
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return 'vault';
  if (c.includes('stable')) return 'stable';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('insurance')) return 'cover';
  return 'deposit';
}

/** The archetype's opening move: what the capital actually does. */
function mainAction(kind: Archetype, p: SnapshotProtocol, capital: number, chain: string): string {
  const name = p.name;
  switch (kind) {
    case 'lend':
      return `Supply $${capital} of USDC as collateral to ${name} on ${chain} in one transaction, then check the position shows as active before you leave.`;
    case 'liquidity':
      return `Add $${capital} of paired liquidity to ${name}'s largest pool on ${chain} and confirm the LP receipt lands in your wallet.`;
    case 'bridge':
      return `Bridge $${capital} of USDC into ${chain} through ${name}, then use half of the bridged funds inside an app on the destination chain the same day.`;
    case 'stake':
      return `Stake $${capital} of the chain's native asset through ${name} on ${chain} and hold the liquid receipt token in the same wallet.`;
    case 'perp':
      return `Deposit $${capital} of USDC as margin on ${name} on ${chain} and open one small hedge no larger than a fifth of the margin.`;
    case 'predict':
      return `Fund your ${name} account with $${capital} and take one small position in a market that settles within the week.`;
    case 'vault':
      return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares in the farming wallet until the hold ends.`;
    case 'stable':
      return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it in the farming wallet.`;
    case 'rwa':
      return `Mint $${capital} of the yield-bearing asset on ${name} on ${chain} and hold it in the farming wallet.`;
    case 'cover':
      return `Buy $${capital} of cover from ${name} on ${chain} for a risk you actually hold, and keep the policy active.`;
    case 'deposit':
      return `Deposit $${capital} of USDC into ${name} on ${chain} in one transaction and confirm the balance shows in the app.`;
  }
}

/** The archetype's weekly habit: the repeat action that keeps the position live. */
function weeklyAction(kind: Archetype): string {
  switch (kind) {
    case 'lend':
      return 'Once a week, borrow a small amount against the collateral and repay it the same day, so the position records borrow activity as well as supply.';
    case 'liquidity':
      return 'Once a week, swap a small amount through the pool and, if the range drifted, rebalance it back into range.';
    case 'bridge':
      return 'Once a week, bridge a small amount back and forth so the route records repeat use, not a single crossing.';
    case 'stake':
      return 'Once a week, claim any staking rewards due and restake them instead of selling, so the stake compounds.';
    case 'perp':
      return 'Once a week, close and reopen the hedge at a smaller size so the account shows live trading without growing the risk.';
    case 'predict':
      return 'Once a week, settle one market and open the next, keeping each position under a tenth of the balance.';
    case 'vault':
      return "Once a week, check the vault's reported yield and add a small top-up when the strategy changes, so deposits span more than one rebalance.";
    case 'stable':
      return 'Once a week, use a small amount of the stable asset in a payment or a swap, then top it back up to the full amount.';
    case 'rwa':
      return 'Once a week, claim any yield that has accrued and hold it in the same wallet rather than selling it on.';
    case 'cover':
      return 'Once a week, review the covered position and extend the cover if it is close to expiry, rather than letting it lapse.';
    case 'deposit':
      return 'Once a week, make one qualifying action inside the app — a deposit, a swap, a vote or a claim — and keep the receipt.';
  }
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived
 * from the protocol's own record (category, chains, TVL, age), never from a hand-written list.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const kind = archetypeOf(p);
  const gas = runsOnEthereum(p) ? '$9–$14 per transaction' : '$1–$3 per transaction';
  return [
    {
      text: 'Set aside a fresh wallet for this farm only, fund it with exactly the capital below, and store its seed phrase offline before you touch the protocol.',
      cost: 'no protocol fee; one funding transfer',
      time: '10 minutes',
    },
    {
      text: mainAction(kind, p, capital, chain),
      cost: `$${capital} of capital; about ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyAction(kind),
      cost: `about ${gas} a week`,
      time: '10 minutes a week',
    },
    {
      text: `Keep the position open for at least ${hold} days, covering at least ${Math.ceil(hold / 7)} weekly snapshots, and do not withdraw early to chase another farm.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before any claim, open ${p.name}'s own rewards page from its official docs and confirm the claim contract there; never pay a fee to claim and never follow a link from a message.`,
      cost: 'no fee to check',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, the deposit date, every transaction hash and the exit plan; unwind in the reverse order you entered, one step per day, and keep the log for tax records.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, farm plan included. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    log_base: row.model.log_base,
    growth_factor: row.model.growth_factor,
    tenure_factor: row.model.tenure_factor,
    category_prior: row.model.category_prior,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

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
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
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
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: size, coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside the gate's 100 to 4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board repeats a slug';
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
