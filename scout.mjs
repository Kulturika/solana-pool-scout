// Pool Scout: screens new and trending Solana pools with Coingecko onchain data,
// double-checks token authorities and holder concentration directly on Solana,
// publishes a short, sourced risk brief, and later re-checks every pool it judged
// to measure how its own calls held up. Every number links to its source.
import { writeFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { canonicalCalls, sha256, preregister } from './preregister.mjs';
import { classMetrics } from './metrics.mjs';

const CG_KEY = process.env.COINGECKO_API_KEY || '';
let CG_PLAN = (process.env.COINGECKO_PLAN || (CG_KEY ? 'pro' : 'public')).toLowerCase();
const cgBase = (plan) => (plan === 'pro' ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.coingecko.com/api/v3/onchain');
const cgHeaders = (plan) => (CG_KEY ? { [plan === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: CG_KEY } : {});
let CG_BASE = cgBase(CG_PLAN);
let CG_HEADERS = cgHeaders(CG_PLAN);
let planSwitched = false;
const CG_PAUSE_MS = Number(process.env.CG_PAUSE_MS ?? (CG_PLAN === 'pro' ? 300 : CG_KEY ? 1500 : 2500));
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const OUT = process.env.OUT_DIR || 'docs';
const DEVNET_RPC = process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const PREREGISTER = process.env.PREREGISTER !== '0';
// Clock: SCOUT_NOW pins it (tests); otherwise wall time.
const clock = () => (process.env.SCOUT_NOW ? new Date(process.env.SCOUT_NOW) : new Date());
const MAX_POOLS = Number(process.env.MAX_POOLS || 20);
const RUN_EVERY_HOURS = Number(process.env.RUN_EVERY_HOURS || 1);
const RULES = {
  minLiquidityUsd: Number(process.env.MIN_LIQUIDITY_USD || 5000),
  maxTop10Pct: Number(process.env.MAX_TOP10_PCT || 50),
  maxDevPct: Number(process.env.MAX_DEV_PCT || 20),
  minAgeMinutes: Number(process.env.MIN_AGE_MINUTES || 30),
};
// Track record: re-check judged pools after this delay, keep them this long, at most this many per run.
const TRACK = {
  recheckAfterHours: Number(process.env.RECHECK_AFTER_HOURS || 2),
  keepDays: Number(process.env.TRACK_KEEP_DAYS || 14),
  maxPerRun: Number(process.env.RECHECK_MAX_PER_RUN || 60),
  collapseLiqPct: 80, // liquidity down by more than this = collapsed
  collapsePricePct: 90, // or price down by more than this
};
const ATTRIBUTION = { text: 'Data by CoinGecko API', url: 'https://www.coingecko.com/en/api' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cgCalls = 0;
let rpcCalls = 0;

async function cg(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    cgCalls++;
    const res = await fetch(CG_BASE + path, { headers: { accept: 'application/json', ...CG_HEADERS } });
    if (res.status === 429) { await sleep(15000 * (attempt + 1)); continue; }
    // A Demo key on the Pro host, or a Pro/Analyst key on the Demo host, is refused: switch once and retry.
    if ((res.status === 400 || res.status === 401) && CG_KEY && !planSwitched) {
      planSwitched = true;
      const other = CG_PLAN === 'pro' ? 'demo' : 'pro';
      console.error(`Coingecko ${res.status} with plan "${CG_PLAN}" (${(await res.text()).slice(0, 160)}); retrying as "${other}". Set COINGECKO_PLAN=${other} to skip this.`);
      CG_PLAN = other; CG_BASE = cgBase(other); CG_HEADERS = cgHeaders(other);
      attempt--; continue;
    }
    if (res.status === 401) throw new Error(`Coingecko 401 for ${path}: this endpoint or this network location needs an API key. Set the COINGECKO_API_KEY secret (and COINGECKO_PLAN=demo for a free Demo key).`);
    if (!res.ok) throw new Error(`Coingecko ${res.status} for ${path}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
  throw new Error(`Coingecko rate limit for ${path}`);
}

async function rpc(method, params) {
  rpcCalls++;
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
  return j.result;
}

async function onchainMint(mint) {
  const info = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const parsed = info?.value?.data?.parsed?.info;
  if (!parsed) return null;
  let top10Pct = null, top10Error = null;
  for (let attempt = 0; attempt < 4 && top10Pct == null; attempt++) try {
    if (attempt) await sleep(2000 * 2 ** (attempt - 1));
    const largest = await rpc('getTokenLargestAccounts', [mint]);
    const supply = Number(parsed.supply) / 10 ** parsed.decimals;
    const top = largest.value.slice(0, 10).reduce((s, a) => s + Number(a.uiAmount || 0), 0);
    top10Pct = supply > 0 ? (top / supply) * 100 : null;
  } catch (e) { top10Error = String(e.message || e).slice(0, 120); } // public RPCs often rate-limit this call
  return { mintAuthority: parsed.mintAuthority || null, freezeAuthority: parsed.freezeAuthority || null, top10Pct, top10Source: top10Pct != null ? 'solana' : null, ...(top10Pct == null && top10Error ? { top10Error } : {}), program: info.value.owner };
}

// Flag type from its text, for the per-reason statistics (display only).
const FLAG_KINDS = [['noSells', /Not one sell|No sells/], ['honeypot', /honeypot/i], ['mintAuthority', /Mint authority/], ['freezeAuthority', /Freeze authority/],
  ['incomplete', /Security data incomplete/], ['liquidity', /liquidity/i], ['top10', /Top 10/], ['devHolding', /Developer wallet holds/], ['devSelling', /sell volume/],
  ['gtScore', /trust score/], ['veryNew', /Very new/], ['disagree', /Sources disagree/]];
const flagKind = (text) => (FLAG_KINDS.find(([, re]) => re.test(text)) || ['other'])[0];
const FLAG_LABEL = { noSells: 'no sells in recent trades', honeypot: 'Coingecko honeypot', mintAuthority: 'mint authority live', freezeAuthority: 'freeze authority set', incomplete: 'security data incomplete', liquidity: 'thin or unreported liquidity', top10: 'top 10 above limit', devHolding: 'developer holding', devSelling: 'developer selling', gtScore: 'low GT score', veryNew: 'very new (< 30 min)', disagree: 'sources disagree', other: 'other' };

const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
const usd = (n) => (n == null || isNaN(n) ? 'n/a' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }));
const pct = (n) => (n == null || isNaN(n) ? 'n/a' : Number(n).toFixed(1) + '%');
const signedPct = (n) => (n == null || isNaN(n) ? 'n/a' : (n > 0 ? '+' : '') + Number(n).toFixed(0) + '%');
const short = (a) => a.slice(0, 4) + '…' + a.slice(-4);
const median = (xs) => { const s = xs.filter((x) => x != null && !isNaN(x)).sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Coingecko reports authorities as "yes" / "no"; Solana reports an address or null.
function crossCheck(p) {
  if (!p.onchain || !p.cgSecurity) return null;
  const out = {};
  for (const [field, chainVal] of [['mint', p.onchain.mintAuthority], ['freeze', p.onchain.freezeAuthority]]) {
    const cgVal = p.cgSecurity[field];
    if (cgVal !== 'yes' && cgVal !== 'no') continue;
    const chain = chainVal ? 'yes' : 'no';
    out[field] = { coingecko: cgVal, solana: chain, agree: cgVal === chain };
  }
  return Object.keys(out).length ? out : null;
}

// Last trades of a pool (Coingecko returns up to 300 from the past 24 h): who actually managed to sell?
function analyzeTrades(trades, devAddress) {
  const t = trades.map((d) => d.attributes).filter((a) => !a.is_anomalous);
  const buys = t.filter((a) => a.kind === 'buy'), sells = t.filter((a) => a.kind === 'sell');
  const sellUsd = sells.reduce((s, a) => s + Number(a.volume_in_usd || 0), 0);
  const devSellUsd = devAddress ? sells.filter((a) => a.tx_from_address === devAddress).reduce((s, a) => s + Number(a.volume_in_usd || 0), 0) : 0;
  return { trades: t.length, buys: buys.length, sells: sells.length, uniqueBuyers: new Set(buys.map((a) => a.tx_from_address)).size, uniqueSellers: new Set(sells.map((a) => a.tx_from_address)).size, sellUsd, devSellUsd };
}

function assess(p) {
  const flags = [];
  // Issuer-managed assets listed on Coingecko (stablecoins, tokenized stocks) keep their authorities by design:
  // still flagged, but as a medium risk with that context instead of an automatic drop.
  const issuer = p.coingeckoCoinId ? ` (expected for an issuer-managed asset; listed on Coingecko as "${p.coingeckoCoinId}")` : '';
  const authLevel = p.coingeckoCoinId ? 'medium' : 'high';
  if (p.onchain?.mintAuthority) flags.push({ level: authLevel, text: `Mint authority is still live: new tokens can be printed${issuer}`, src: p.links.solscan });
  if (p.onchain?.freezeAuthority) flags.push({ level: authLevel, text: `Freeze authority is set: holders can be frozen${issuer}`, src: p.links.solscan });
  if (p.cgSecurity?.honeypot === 'yes') flags.push({ level: 'high', text: 'Coingecko marks this token as a honeypot', src: p.links.tokenInfo });
  if (p.tradeCheck && p.tradeCheck.buys >= 10 && p.tradeCheck.sells === 0) flags.push({ level: 'high', text: `Not one sell among the last ${p.tradeCheck.trades} trades (${p.tradeCheck.uniqueBuyers} wallets bought): possible honeypot`, src: p.links.pool });
  else if (p.sells1h === 0 && p.buys1h > 5) flags.push({ level: 'high', text: `No sells in the last hour against ${p.buys1h} buys (possible honeypot)`, src: p.links.pool });
  if (!(p.liquidityUsd >= RULES.minLiquidityUsd)) flags.push({ level: 'medium', text: p.liquidityUsd == null ? `Liquidity not reported yet (rule: ≥ ${usd(RULES.minLiquidityUsd)})` : `Thin liquidity: ${usd(p.liquidityUsd)} (rule: ≥ ${usd(RULES.minLiquidityUsd)})`, src: p.links.pool });
  if (p.onchain?.top10Pct != null && p.onchain.top10Pct > RULES.maxTop10Pct) flags.push({ level: 'medium', text: `Top 10 accounts hold ${pct(p.onchain.top10Pct)} of supply (rule: ≤ ${RULES.maxTop10Pct}%${p.onBondingCurve ? '; token is still on its launchpad bonding curve, which inflates this' : ''})`, src: p.links.holders });
  if (p.cgSecurity?.devPct != null && p.cgSecurity.devPct > RULES.maxDevPct) flags.push({ level: 'medium', text: `Developer wallet holds ${pct(p.cgSecurity.devPct)} of supply (rule: ≤ ${RULES.maxDevPct}%)`, src: p.links.tokenInfo });
  if (p.tradeCheck && p.tradeCheck.sellUsd > 100 && p.tradeCheck.devSellUsd / p.tradeCheck.sellUsd > 0.5) flags.push({ level: 'medium', text: `Developer wallet made ${pct((p.tradeCheck.devSellUsd / p.tradeCheck.sellUsd) * 100)} of sell volume in its last trades (${usd(p.tradeCheck.devSellUsd)})`, src: p.links.pool });
  if (p.gtScore != null && p.gtScore < 30) flags.push({ level: 'medium', text: `Low GeckoTerminal trust score: ${p.gtScore.toFixed(0)}/100`, src: p.links.tokenInfo });
  if (p.ageMinutes < RULES.minAgeMinutes) flags.push({ level: 'low', text: `Very new: ${Math.round(p.ageMinutes)} minutes old`, src: p.links.pool });
  // v3: without the on-chain mint check the safety rules cannot be applied, so the pool cannot pass.
  if (!p.onchain) flags.push({ level: 'medium', text: `Security data incomplete: the on-chain mint check failed, so authorities and holders are unverified`, src: p.links.solscan });
  for (const [field, c] of Object.entries(p.crossCheck || {})) if (!c.agree) flags.push({ level: 'info', text: `Sources disagree on ${field} authority: Coingecko says "${c.coingecko}", Solana says "${c.solana}". The verdict uses the on-chain value.`, src: p.links.solscan });
  const weight = { high: 3, medium: 2, low: 1, info: 0 };
  const score = flags.reduce((s, f) => s + weight[f.level], 0);
  const verdict = flags.some((f) => f.level === 'high') ? 'drop' : score >= 2 ? 'watch' : 'passes';
  return { flags, score, verdict };
}

async function screenPools(now) {
  // Two sources: the newest pools (catch risks early) and trending pools (what people are actually buying).
  // Sources: the newest pools (catch risks early), trending pools (what people buy) and, with an
  // Analyst/Pro key, the megafilter's fresh pools that already have real liquidity and trading.
  const fresh = await cg('/networks/solana/new_pools?include=base_token,dex&page=1');
  await sleep(CG_PAUSE_MS);
  const trending = await cg('/networks/solana/trending_pools?include=base_token,dex&page=1');
  let active = { data: [], included: [] };
  if (CG_PLAN === 'pro' && process.env.MEGAFILTER !== '0') {
    try {
      await sleep(CG_PAUSE_MS);
      active = await cg(`/pools/megafilter?networks=solana&include=base_token,dex&sort=h1_trending&pool_created_hour_max=24&reserve_in_usd_min=${RULES.minLiquidityUsd}&tx_count_min=50&tx_count_duration=1h`);
    } catch (e) { console.error(`Megafilter skipped: ${e.message}`); }
  }
  const tokens = Object.fromEntries([...(fresh.included || []), ...(trending.included || []), ...(active.included || [])].filter((i) => i.type === 'token').map((t) => [t.id, t.attributes]));
  const share = active.data?.length ? Math.ceil(MAX_POOLS / 3) : Math.ceil(MAX_POOLS / 2);
  const seen = new Set();
  const candidates = [
    ...fresh.data.slice(0, share).map((d) => ({ ...d, source: 'new' })),
    ...(active.data || []).slice(0, share).map((d) => ({ ...d, source: 'fresh-active' })),
    ...trending.data.slice(0, MAX_POOLS - share * (active.data?.length ? 2 : 1)).map((d) => ({ ...d, source: 'trending' })),
  ].filter((d) => !seen.has(d.id) && seen.add(d.id));
  const pools = [];
  for (const pool of candidates) {
    const a = pool.attributes;
    const baseId = pool.relationships.base_token.data.id;
    const mint = baseId.replace(/^solana_/, '');
    const tok = tokens[baseId] || {};
    const p = {
      name: a.name, source: pool.source, mint, poolAddress: a.address, dex: pool.relationships.dex?.data?.id,
      symbol: tok.symbol || a.name.split(' / ')[0],
      createdAt: a.pool_created_at,
      ageMinutes: (now - new Date(a.pool_created_at)) / 60000,
      liquidityUsd: num(a.reserve_in_usd), volume24h: num(a.volume_usd?.h24), fdvUsd: num(a.fdv_usd),
      priceUsd: num(a.base_token_price_usd),
      buys1h: a.transactions?.h1?.buys ?? null, sells1h: a.transactions?.h1?.sells ?? null,
      gtScore: null,
      links: {
        pool: `https://www.geckoterminal.com/solana/pools/${a.address}`,
        poolApi: `${CG_BASE.replace('pro-api', 'api')}/networks/solana/pools/${a.address}`,
        tokenInfo: `https://www.geckoterminal.com/solana/tokens/${mint}`,
        solscan: `https://solscan.io/token/${mint}`,
        holders: `https://solscan.io/token/${mint}#holders`,
      },
    };
    if (CG_KEY) {
      try {
        const ti = await cg(`/networks/solana/tokens/${mint}/info`);
        const at = ti.data?.attributes || {};
        p.gtScore = num(at.gt_score);
        p.coingeckoCoinId = at.coingecko_coin_id || null;
        p.holderCount = at.holders?.count ?? null;
        p.cgTop10Pct = num(at.holders?.distribution_percentage?.top_10);
        p.developer = at.developer_address || null;
        p.cgSecurity = { mint: at.mint_authority ?? null, freeze: at.freeze_authority ?? null, honeypot: at.is_honeypot ?? null, devPct: num(at.developer_holding_percentage) };
        if (at.launchpad_details && at.launchpad_details.completed === false) p.onBondingCurve = true;
      } catch (e) { p.tokenInfoError = e.message; }
    }
    // For fresh pools, check the actual trades: can holders sell, and is the developer dumping?
    if ((pool.source === 'new' || pool.source === 'fresh-active') && CG_KEY && (p.buys1h || p.sells1h)) {
      try { await sleep(CG_PAUSE_MS); p.tradeCheck = analyzeTrades((await cg(`/networks/solana/pools/${a.address}/trades`)).data || [], p.developer); }
      catch (e) { p.tradesError = e.message; }
    }
    try { p.onchain = await onchainMint(mint); } catch (e) { p.onchainError = e.message; }
    // Public RPCs often refuse getTokenLargestAccounts; fall back to Coingecko's holder distribution.
    if (p.onchain && p.onchain.top10Pct == null && p.cgTop10Pct != null) { p.onchain.top10Pct = p.cgTop10Pct; p.onchain.top10Source = 'coingecko'; }
    p.crossCheck = crossCheck(p);
    // Data quality is kept apart from the verdict: which inputs were actually available for this call.
    p.dataQuality = { mintCheck: p.onchain ? 'ok' : 'failed', tokenInfo: !CG_KEY ? 'skipped' : p.tokenInfoError ? 'failed' : 'ok', trades: p.tradeCheck ? 'ok' : p.tradesError ? 'failed' : 'skipped' };
    p.dataQuality.complete = p.dataQuality.mintCheck === 'ok';
    Object.assign(p, assess(p));
    pools.push(p);
    await sleep(CG_PAUSE_MS);
  }
  const order = { passes: 0, watch: 1, drop: 2 };
  pools.sort((x, y) => order[x.verdict] - order[y.verdict] || (y.liquidityUsd ?? 0) - (x.liquidityUsd ?? 0));
  return pools;
}

// ---- Track record: remember every call, re-check it later, publish how the calls held up ----

// Only a missing file starts fresh. A file that cannot be read or parsed stops the step, so a damaged
// track record is never overwritten with an empty one.
async function loadJson(file, fallback) {
  let text;
  try { text = await readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
  try { return JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON, refusing to overwrite it: ${e.message}`); }
}

// Decision policy: the rules that turn data into a verdict. Calls are judged and scored per policy, so a
// rule change never mixes old and new calls in one metric. v1: authorities, honeypot, liquidity, holders,
// GT score. v2 (from merge 120a49f, 2026-12-10 18:43 UTC): adds the trades check and the megafilter source.
// v3: a pool whose on-chain mint check failed can no longer pass; it goes to watch with a visible flag.
// Calls store their policy; older entries without one are assigned by time.
const DECISION_POLICY = 'v3';
const POLICY_SINCE = { v2: '2026-12-10T18:43:17Z' };
const policyOf = (t) => t.policy || (t.at >= POLICY_SINCE.v2 ? 'v2' : 'v1');
// A proof is on-chain (confirmed devnet memo) or signed (agent signature logged in CI / calls file).
const proofKind = (t) => (!t.proof ? null : typeof t.proof === 'object' ? t.proof.kind : t.proof.includes('explorer.solana.com') ? 'onchain' : 'signed');

// Label policy v2-24h: each call gets exactly one outcome label, taken from the re-check closest to 24 h
// inside 24 h ± 2 h after the call, and frozen only once that window has ended. A pool that could not be fetched inside that window is
// labeled MISSING and counts neither as a hit nor as a miss. Re-checks from 2 h on are kept as an
// "early look" only.
// Label policy v2.1-24h (calls from decision policy v3 on): each endpoint needs a valid baseline (> 0) and
// a valid measurement, otherwise that endpoint is MISSING. Combined: positive if at least one valid endpoint
// collapsed, negative only if both are valid and neither collapsed, else MISSING. Older calls keep v2-24h.
const LABEL = { policy: 'v2.1-24h', atHours: 24, windowHours: 2 };
const LEGACY_LABEL = 'v2-24h';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HEADLINE_MIN = 10;
const RATIO_MIN = 20, RATIO_MIN_EVENTS = 5; // below this, rates only, no warned/passed factor // labeled calls per group before the headline rate is shown

function change(from, to) { return from > 0 && to != null ? ((to - from) / from) * 100 : null; }

function outcomeOf(t) {
  if (!t.last) return null;
  const liqChange = change(t.liq0, t.last.liq), priceChange = change(t.price0, t.last.price);
  const collapsed = (liqChange != null && liqChange < -TRACK.collapseLiqPct) || (priceChange != null && priceChange < -TRACK.collapsePricePct);
  return { liqChange, priceChange, collapsed };
}

const valid = (x) => typeof x === 'number' && Number.isFinite(x);
function makeLabel(t, at, a) {
  const liq = num(a.reserve_in_usd), price = num(a.base_token_price_usd);
  const liqChange = change(t.liq0, liq), priceChange = change(t.price0, price);
  if ((t.labelPolicy || LEGACY_LABEL) === LEGACY_LABEL) {
    return { policy: LEGACY_LABEL, state: 'resolved', at, liq, price, liqChange, priceChange,
      liqCollapsed: liqChange != null && liqChange < -TRACK.collapseLiqPct,
      priceCollapsed: priceChange != null && priceChange < -TRACK.collapsePricePct };
  }
  const liqValid = valid(t.liq0) && t.liq0 > 0 && valid(liq), priceValid = valid(t.price0) && t.price0 > 0 && valid(price);
  const liqCollapsed = liqValid ? liqChange < -TRACK.collapseLiqPct : null;
  const priceCollapsed = priceValid ? priceChange < -TRACK.collapsePricePct : null;
  const positive = liqCollapsed === true || priceCollapsed === true;
  const negative = liqCollapsed === false && priceCollapsed === false;
  return { policy: LABEL.policy, state: positive || negative ? 'resolved' : 'missing', at, liq, price, liqChange, priceChange,
    liqValid, priceValid, liqCollapsed, priceCollapsed };
}

async function updateTrackRecord(now, pools, proof) {
  const file = `${OUT}/tracked.json`;
  const state = await loadJson(file, { pools: {} });
  for (const p of pools) {
    if (state.pools[p.poolAddress]) continue; // keep the first call; that is the one being judged
    state.pools[p.poolAddress] = { symbol: p.symbol, source: p.source, verdict: p.verdict, policy: DECISION_POLICY, labelPolicy: LABEL.policy, dataComplete: p.dataQuality?.complete ?? null, flags: [...new Set(p.flags.filter((f) => f.level !== 'info').map((f) => flagKind(f.text)))], at: now.toISOString(), liq0: p.liquidityUsd, price0: p.priceUsd, link: p.links.pool, ...(proof ? { proof } : {}) };
  }
  const keepMs = TRACK.keepDays * 864e5;
  const ageH = (t) => (now - new Date(t.at)) / 36e5;
  const lo = LABEL.atHours - LABEL.windowHours, hi = LABEL.atHours + LABEL.windowHours;
  for (const [addr, t] of Object.entries(state.pools)) {
    if (now - new Date(t.at) > keepMs) { delete state.pools[addr]; continue; }
    // Window over: freeze the candidate closest to 24 h, or MISSING if there was none.
    if (!t.label && ageH(t) > hi) { t.label = t.labelCandidate ? { ...t.labelCandidate } : { policy: t.labelPolicy || LEGACY_LABEL, state: 'missing' }; delete t.labelCandidate; }
  }
  // Pools inside their label window come first, earliest deadline first; then early looks, longest
  // unchecked first; 30 per call.
  const open = Object.entries(state.pools).filter(([, t]) => !t.label && ageH(t) >= TRACK.recheckAfterHours);
  const inWindow = (t) => ageH(t) >= lo && ageH(t) <= hi;
  const due = open.sort(([, a], [, b]) => (inWindow(b) - inWindow(a))
    || (inWindow(a) ? new Date(a.at) - new Date(b.at) : new Date(a.last?.at || 0) - new Date(b.last?.at || 0))).slice(0, TRACK.maxPerRun);
  let rechecked = 0, failedBatches = 0;
  for (let i = 0; i < due.length; i += 30) {
    const chunk = due.slice(i, i + 30);
    try {
      const res = await cg(`/networks/solana/pools/multi/${chunk.map(([a]) => a).join(',')}`);
      // The observation time is when this batch's data arrived, not when the run started.
      const observed = clock();
      const obsAgeH = (t) => (observed - new Date(t.at)) / 36e5;
      const byAddr = Object.fromEntries((res.data || []).map((d) => [d.attributes.address, d.attributes]));
      for (const [addr, t] of chunk) {
        const a = byAddr[addr];
        if (!a) continue; // not returned: no data point; becomes MISSING if the window passes like this
        rechecked++;
        t.last = { at: observed.toISOString(), liq: num(a.reserve_in_usd), price: num(a.base_token_price_usd) };
        if (obsAgeH(t) >= lo && obsAgeH(t) <= hi) {
          // The measurement closest to 24 h wins, whatever it shows (on a tie the earlier one); frozen after the window.
          const cand = { ...makeLabel(t, observed.toISOString(), a), offsetH: Math.abs(obsAgeH(t) - LABEL.atHours) };
          if (!t.labelCandidate || cand.offsetH < t.labelCandidate.offsetH) t.labelCandidate = cand;
        }
      }
    } catch (e) { failedBatches++; console.error(`Track record re-check failed: ${e.message}`); }
    await sleep(CG_PAUSE_MS);
  }
  await writeFile(file, JSON.stringify(state, null, 1));
  const all = Object.values(state.pools);
  const verdictTable = (cohort) => Object.fromEntries(['passes', 'watch', 'drop'].map((v) => [v, verdictRow(cohort.filter((t) => t.verdict === v))]));
  const byVerdict = verdictTable(all.filter((t) => policyOf(t) === DECISION_POLICY));
  const byVerdictByPolicy = {};
  for (const v of [...new Set(all.map(policyOf))].sort()) byVerdictByPolicy[v] = verdictTable(all.filter((t) => policyOf(t) === v));
  function verdictRow(rows) {
    const resolved = rows.filter((t) => t.label?.state === 'resolved');
    const missing = rows.filter((t) => t.label?.state === 'missing').length;
    const collapsed = resolved.filter((t) => t.label.liqCollapsed || t.label.priceCollapsed).length;
    const early = rows.filter((t) => !t.label).map(outcomeOf).filter(Boolean);
    return {
      judged: rows.length,
      labeled: resolved.length,
      missing,
      pending: rows.filter((t) => !t.label).length,
      coverage: resolved.length + missing ? resolved.length / (resolved.length + missing) : null,
      liqCollapsed: resolved.filter((t) => t.label.liqCollapsed).length,
      priceCollapsed: resolved.filter((t) => t.label.priceCollapsed).length,
      collapsed,
      collapseRate: resolved.length ? collapsed / resolved.length : null,
      medianLiqChange24h: median(resolved.map((t) => t.label.liqChange)),
      earlyLooks: early.length,
      earlyCollapsed: early.filter((o) => o.collapsed).length,
      earlyMedianLiqChange: median(early.map((o) => o.liqChange)),
    };
  }
  const flagged = (t) => t.verdict !== 'passes';
  const pos = (t) => t.label.liqCollapsed || t.label.priceCollapsed;
  const metricsOf = (rows) => {
    const lab = rows.filter((t) => t.label?.state === 'resolved');
    return classMetrics({
      tp: lab.filter((t) => flagged(t) && pos(t)).length, fp: lab.filter((t) => flagged(t) && !pos(t)).length,
      fn: lab.filter((t) => !flagged(t) && pos(t)).length, tn: lab.filter((t) => !flagged(t) && !pos(t)).length,
      missing: rows.filter((t) => t.label?.state === 'missing').length, pending: rows.filter((t) => !t.label).length,
    });
  };
  // Headline metrics cover the current decision policy only; older policies are reported separately.
  const metricsByPolicy = {};
  for (const v of [...new Set(all.map(policyOf))].sort()) metricsByPolicy[v] = metricsOf(all.filter((t) => policyOf(t) === v));
  const current = all.filter((t) => policyOf(t) === DECISION_POLICY);
  const metrics = metricsOf(current);
  // One matrix per endpoint (v2.1 labels only): a call counts where that endpoint was valid.
  const endpoint = (validKey, hitKey) => {
    const frozen = current.filter((t) => t.label);
    const rows = frozen.filter((t) => t.label.policy === LABEL.policy && t.label[validKey]);
    return classMetrics({ tp: rows.filter((t) => flagged(t) && t.label[hitKey]).length, fp: rows.filter((t) => flagged(t) && !t.label[hitKey]).length,
      fn: rows.filter((t) => !flagged(t) && t.label[hitKey]).length, tn: rows.filter((t) => !flagged(t) && !t.label[hitKey]).length,
      missing: frozen.length - rows.length, pending: current.length - frozen.length });
  };
  // Headline: collapse rate of warned (watch/drop) vs passed calls, current decision policy, 24 h labels.
  const res = current.filter((t) => t.label?.state === 'resolved');
  const grp = (rows) => ({ labeled: rows.length, collapsed: rows.filter(pos).length, rate: rows.length ? rows.filter(pos).length / rows.length : null });
  const warned = grp(res.filter(flagged)), passed = grp(res.filter((t) => !flagged(t)));
  // Labels freeze when the 24 h ± 2 h window closes, so the first one is due 26 h after the oldest call.
  const firstDue = new Date(Math.min(...current.map((t) => +new Date(t.at)), +now) + (LABEL.atHours + LABEL.windowHours) * 36e5).toISOString();
  const enough = warned.labeled >= HEADLINE_MIN && passed.labeled >= HEADLINE_MIN;
  const pctTxt = (r) => `${Math.round(r * 100)}%`;
  // The factor warned/passed only once both groups are large and there are enough collapses to compare.
  const showRatio = warned.labeled >= RATIO_MIN && passed.labeled >= RATIO_MIN && warned.collapsed + passed.collapsed >= RATIO_MIN_EVENTS && passed.rate > 0;
  const cov = metrics.coverage;
  const headline = { policy: DECISION_POLICY, labelPolicy: LABEL.policy, minPerGroup: HEADLINE_MIN, warned, passed, enough, coverage: cov, asOf: now.toISOString(),
    ratio: enough && showRatio ? warned.rate / passed.rate : null,
    text: enough
      ? `Warned pools (watch/drop) collapsed in ${pctTxt(warned.rate)} of cases (n = ${warned.labeled}), passed pools in ${pctTxt(passed.rate)} (n = ${passed.labeled})${showRatio ? `, ${(warned.rate / passed.rate).toFixed(1)}x` : ''}; coverage ${cov == null ? 'NA' : pctTxt(cov)}, 24 h, policy ${DECISION_POLICY}`
      : res.length === 0 && current.length
        ? `First 24 h results arrive from about ${firstDue.slice(11, 16)} UTC on ${firstDue.slice(8, 10)} ${MONTHS[+firstDue.slice(5, 7) - 1]} · 0 of ${current.length} calls labeled so far (policy ${DECISION_POLICY})`
        : `${res.length} of ${current.length} calls labeled so far (${warned.labeled} warned, ${passed.labeled} passed, policy ${DECISION_POLICY}); the collapse rates appear at ${HEADLINE_MIN} per group` };
  // Older entries carry no flag list: take it from the run's signed calls file (earliest call per pool).
  const missingFlags = Object.entries(state.pools).filter(([, t]) => !t.flags);
  if (missingFlags.length) {
    const byPool = {};
    try {
      for (const f of (await readdir(`${OUT}/calls`)).sort()) {
        const c = JSON.parse(await readFile(`${OUT}/calls/${f}`, 'utf8'));
        for (const x of c.calls || []) if (!byPool[x.pool]) byPool[x.pool] = [...new Set((x.flags || []).filter((s) => !s.startsWith('info:')).map((s) => flagKind(s.slice(s.indexOf(':') + 1))))];
      }
    } catch { /* no calls directory yet */ }
    for (const [addr, t] of missingFlags) if (byPool[addr]) t.flags = byPool[addr];
    await writeFile(file, JSON.stringify(state, null, 1));
  }
  // Display only: base rate, per-source split and per-reason hit rates (24 h labels).
  const allRes = all.filter((t) => t.label?.state === 'resolved');
  const baseRate = grp(allRes);
  const bySource = Object.fromEntries(['new', 'fresh-active', 'trending'].map((src) => {
    const r = res.filter((t) => t.source === src);
    return [src, { warned: grp(r.filter(flagged)), passed: grp(r.filter((t) => !flagged(t))) }];
  }));
  const byReason = {};
  for (const t of allRes) for (const k of t.flags || []) { byReason[k] = byReason[k] || { labeled: 0, collapsed: 0 }; byReason[k].labeled++; if (pos(t)) byReason[k].collapsed++; }
  const breakdown = { baseRate, bySource, byReason, reasonScope: 'all decision policies, 24 h labels' };
  const metricsByEndpoint = { liquidity: endpoint('liqValid', 'liqCollapsed'), price: endpoint('priceValid', 'priceCollapsed') };
  const recentCollapses = all.filter((t) => t.label?.state === 'resolved' && (t.label.liqCollapsed || t.label.priceCollapsed)).sort((a, b) => new Date(b.label.at) - new Date(a.label.at)).slice(0, 5)
    .map((t) => ({ symbol: t.symbol, verdict: t.verdict, policy: policyOf(t), at: t.at, liqChange: t.label.liqChange, priceChange: t.label.priceChange, link: t.link }));
  return { labelPolicy: LABEL.policy, decisionPolicy: DECISION_POLICY, headline, breakdown, metrics, metricsByPolicy, metricsByEndpoint,
    preregistered: all.filter((t) => t.proof).length, proofs: { onchain: all.filter((t) => proofKind(t) === 'onchain').length, signed: all.filter((t) => proofKind(t) === 'signed').length },
    total: all.length, since: all.reduce((m, t) => (t.at < m ? t.at : m), now.toISOString()), rechecked, failedBatches, byVerdict, byVerdictByPolicy, recentCollapses,
    rule: `Each call is labeled once, from the re-check closest to ${LABEL.atHours} h inside ${LABEL.atHours} h ± ${LABEL.windowHours} h, and the label is then frozen (policy ${LABEL.policy}). Liquidity collapse means liquidity fell by more than ${TRACK.collapseLiqPct}%, price collapse that the price fell by more than ${TRACK.collapsePricePct}%. From decision policy ${DECISION_POLICY} on, each endpoint needs a valid baseline and measurement: a call is a collapse if a valid endpoint collapsed, a non-collapse only if both endpoints are valid and held, otherwise MISSING. A pool that could not be fetched in its window is MISSING and counts as neither` };
}

async function main() {
  const now = clock();
  const pools = await screenPools(now);
  const stamp = now.toISOString().slice(0, 13).replace('T', '-');
  // Pre-register this run's calls before any outcome is known. Each run gets its own calls file (second
  // plus CI run id and attempt), and an existing file is never replaced with different bytes, so a signed
  // file always stays verifiable.
  await mkdir(`${OUT}/calls`, { recursive: true });
  const canonical = canonicalCalls(now.toISOString(), pools, DECISION_POLICY);
  const runTag = process.env.GITHUB_RUN_ID ? `-r${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || 1}` : '';
  const callsFile = `calls/${now.toISOString().slice(0, 19).replace(/:/g, '')}Z${runTag}.json`;
  try { await writeFile(`${OUT}/${callsFile}`, canonical, { flag: 'wx' }); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (await readFile(`${OUT}/${callsFile}`, 'utf8') !== canonical) throw new Error(`${callsFile} already exists with other content; not overwriting a registered calls file`);
  }
  const prereg = { file: callsFile, sha256: sha256(canonical), decisionPolicy: DECISION_POLICY };
  if (PREREGISTER) {
    try { Object.assign(prereg, await preregister({ rpcUrl: DEVNET_RPC, memo: `pool-scout policy:${DECISION_POLICY} ${now.toISOString()} ${callsFile} sha256:${prereg.sha256}`, secret: process.env.SOLANA_DEVNET_SECRET })); }
    catch (e) { prereg.error = e.message; console.error(`Pre-registration skipped: ${e.message}`); }
    if (!process.env.SOLANA_DEVNET_SECRET) delete prereg.memoSignature; // an ephemeral key proves nothing
  }
  const status = { discovery: 'ok', sign: !PREREGISTER ? 'skipped' : prereg.memoSignature ? 'ok' : 'failed', onchain: prereg.onchainStatus || 'skipped', track: 'ok' };
  let track = null;
  try { track = await updateTrackRecord(now, pools, prereg.signature ? { kind: 'onchain', ref: prereg.explorer } : prereg.memoSignature ? { kind: 'signed', ref: prereg.ciRun || prereg.file } : null); if (track?.failedBatches) status.track = 'degraded'; } catch (e) { status.track = 'failed'; status.trackError = e.message; console.error(`Track record failed: ${e.message}`); }
  const checks = pools.flatMap((p) => Object.values(p.crossCheck || {}));
  const summary = {
    generatedAt: now.toISOString(),
    nextRunApprox: new Date(now.getTime() + RUN_EVERY_HOURS * 36e5).toISOString(),
    rules: RULES, dataPlan: CG_KEY ? CG_PLAN : 'public',
    counts: { screened: pools.length, passes: pools.filter((p) => p.verdict === 'passes').length, watch: pools.filter((p) => p.verdict === 'watch').length, drop: pools.filter((p) => p.verdict === 'drop').length },
    crossCheck: { compared: checks.length, agree: checks.filter((c) => c.agree).length },
    calls: { coingecko: cgCalls, solanaRpc: rpcCalls },
    attribution: ATTRIBUTION,
    preregistration: prereg,
    status,
    build: { commit: process.env.GITHUB_SHA || null, runId: process.env.GITHUB_RUN_ID || null, runAttempt: process.env.GITHUB_RUN_ATTEMPT || null },
  };
  await mkdir(`${OUT}/briefs`, { recursive: true });
  await writeFile(`${OUT}/latest.json`, JSON.stringify({ ...summary, trackRecord: track, pools }, null, 2));
  const md = renderMarkdown(summary, pools, track);
  await writeFile(`${OUT}/briefs/${stamp}${runTag}.md`, md);
  await writeFile(`${OUT}/index.html`, renderHtml(summary, pools, track, `briefs/${stamp}${runTag}.md`));
  await updateHistory(summary);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) await sendTelegram(summary, pools, track).catch((e) => console.error(`Telegram failed: ${e.message}`));
  console.log(md);
  // Published, but a failed track record must not look like a healthy run: the workflow fails after publishing.
  if (status.track === 'failed') console.error('::error title=Pool Scout::Track record failed; the brief was published without it.');
}

const rate = (k, n) => (n ? `${Math.round((k / n) * 100)}% (${k}/${n})` : 'NA (0 labeled)');

function trackLines(track) {
  if (!track) return [];
  return ['passes', 'watch', 'drop'].map((v) => { const b = track.byVerdict[v]; return { v, ...b }; });
}

function renderMarkdown(s, pools, track) {
  let out = `# Solana pool brief, ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC\n\n`;
  out += `Screened ${s.counts.screened} new and trending pools: ${s.counts.passes} pass the rules, ${s.counts.watch} to watch, ${s.counts.drop} dropped.`;
  if (s.crossCheck.compared) out += ` Coingecko and Solana agreed on ${s.crossCheck.agree} of ${s.crossCheck.compared} authority checks.`;
  out += '\n\n';
  const pr = s.preregistration;
  if (pr?.signature) out += `These calls were pre-registered on Solana devnet before any outcome was known: [memo transaction](${pr.explorer}) holds sha256 \`${pr.sha256}\` of [${pr.file}](../${pr.file}).\n\n`;
  else if (pr?.memoSignature) out += `These calls were hashed (sha256 \`${pr.sha256}\` of [${pr.file}](../${pr.file})) and signed by the agent's Solana key \`${pr.signer}\` before any outcome was known${pr.ciRun ? `; the signature is logged in [this GitHub Actions run](${pr.ciRun})` : ''}.\n\n`;
  if (track) {
    out += `## How earlier calls held up\n\n${track.rule}. Calls tracked since ${track.since.slice(0, 16).replace('T', ' ')} UTC.\n\n| Call | Judged | Labeled at 24 h | Missing | Liquidity collapse | Price collapse | Collapse rate | Early look (2–22 h) |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n`;
    const m = track.metrics, f = (x) => (x == null ? 'NA' : x.toFixed(2));
    if (m) out += `Flagged (watch or drop) vs. collapsed over ${m.labeled} labeled calls: precision ${f(m.precision)}, recall ${f(m.recall)}, F1 ${f(m.f1)}, false-positive rate ${f(m.fpr)}; coverage ${m.labeled}/${m.due}, ${m.pending} not due yet.\n\n`;
    for (const r of trackLines(track)) out += `| ${r.v} | ${r.judged} | ${r.labeled} | ${r.missing} | ${r.liqCollapsed} | ${r.priceCollapsed} | ${rate(r.collapsed, r.labeled)} | ${r.earlyCollapsed}/${r.earlyLooks} collapsed |\n`;
    out += '\n';
  }
  for (const p of pools) {
    out += `## ${p.symbol} (${p.verdict})\n\n- Pool: [${p.name}](${p.links.pool}) on ${p.dex}, created ${p.createdAt}, found via ${p.source} pools\n- Liquidity ${usd(p.liquidityUsd)}, 24h volume ${usd(p.volume24h)}, 1h buys/sells ${p.buys1h}/${p.sells1h} ([source](${p.links.pool}))\n`;
    out += `- Mint authority: ${p.onchain ? (p.onchain.mintAuthority ? short(p.onchain.mintAuthority) : 'revoked') : 'unknown'}, freeze authority: ${p.onchain ? (p.onchain.freezeAuthority ? short(p.onchain.freezeAuthority) : 'none') : 'unknown'} ([on-chain](${p.links.solscan}))`;
    if (p.crossCheck) out += `; Coingecko ${Object.values(p.crossCheck).every((c) => c.agree) ? 'agrees' : 'disagrees'} ([token info](${p.links.tokenInfo}))`;
    out += '\n';
    for (const f of p.flags) out += `- ⚑ ${f.text} ([source](${f.src}))\n`;
    out += '\n';
  }
  return out + `Powered by CoinGecko. ${s.attribution.text} (${s.attribution.url}) and Solana mainnet RPC. Not financial advice. Rules-based screening only; a pass is not a recommendation.\n`;
}

function breakdownHtml(track) {
  const b = track.breakdown;
  if (!b) return '';
  const cell = (g) => (g.labeled ? `${Math.round(g.rate * 100)}% <span class="sub">(${g.collapsed}/${g.labeled})</span>` : '<span class="sub">NA</span>');
  const base = b.baseRate.labeled ? `Across all ${b.baseRate.labeled} labeled calls (all policies), ${Math.round(b.baseRate.rate * 100)}% collapsed within 24 h: that is the base rate a warning has to beat.` : 'Base rate: no labeled calls yet.';
  const src = Object.entries(b.bySource).map(([k, v]) => `<tr><td>${k}</td><td>${cell(v.warned)}</td><td>${cell(v.passed)}</td></tr>`).join('');
  const reasons = Object.entries(b.byReason).sort((x, y) => y[1].labeled - x[1].labeled).map(([k, v]) => `<tr><td>${esc(FLAG_LABEL[k] || k)}</td><td>${v.labeled}</td><td>${Math.round((v.collapsed / v.labeled) * 100)}% <span class="sub">(${v.collapsed}/${v.labeled})</span></td></tr>`).join('');
  return `<h2>Where the warnings come from</h2><p>${base}</p>
<table class="tr"><thead><tr><th>Source (policy ${track.decisionPolicy})</th><th>Warned: collapsed</th><th>Passed: collapsed</th></tr></thead><tbody>${src}</tbody></table>
${reasons ? `<table class="tr"><thead><tr><th>Warning reason (${esc(b.reasonScope)})</th><th>Labeled calls with it</th><th>Collapsed</th></tr></thead><tbody>${reasons}</tbody></table>` : ''}
<p class="sub">Display only: these splits do not change any verdict. Small groups are noisy; read them with their n.</p>`;
}

function metricsHtml(m) {
  if (!m) return '';
  const f = (x) => (x == null ? 'NA' : x.toFixed(2));
  return `<p>Flagged (watch or drop) vs. collapsed, over ${m.labeled} labeled calls: precision <b>${f(m.precision)}</b>, recall <b>${f(m.recall)}</b>, F1 <b>${f(m.f1)}</b>, false-positive rate <b>${f(m.fpr)}</b>. Coverage ${m.labeled}/${m.due} due calls (${m.missing} missing); ${m.pending} calls not due yet.</p>`;
}

function proofHtml(pr) {
  if (!pr) return '';
  const hash = `sha256 <code>${pr.sha256.slice(0, 16)}…</code> of <a href="${pr.file}">${pr.file}</a>`;
  if (pr.signature) return `<p class="proof">🔒 This run's calls were committed on Solana devnet before any outcome was known: <a href="${pr.explorer}">memo transaction</a> with ${hash}, signed by the agent's key <code>${short(pr.signer)}</code>. Check it with <code>npm run verify</code>.</p>`;
  if (pr.memoSignature) return `<p class="proof">🔒 This run's calls were hashed and signed by the agent's Solana key <code>${short(pr.signer)}</code> before any outcome was known: ${hash}${pr.ciRun ? `, logged with GitHub's timestamp in <a href="${pr.ciRun}">this Actions run</a>` : ''}. Check it with <code>npm run verify</code>.</p>`;
  return '';
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderHtml(s, pools, track, briefPath) {
  const ageText = (m) => (m < 120 ? Math.round(m) + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d');
  const xc = (p) => (!p.crossCheck ? '<span class="sub">–</span>' : Object.values(p.crossCheck).every((c) => c.agree) ? `<a href="${p.links.tokenInfo}" title="Coingecko token info matches the Solana mint account">✓ match</a>` : `<a class="bad" href="${p.links.tokenInfo}" title="Coingecko and Solana disagree; the verdict uses Solana">✗ differ</a>`);
  const rows = pools.map((p) => `<tr class="${p.verdict}"><td><a href="${p.links.pool}">${esc(p.symbol)}</a><div class="sub">${esc(p.source)} · ${esc(p.dex)} · ${ageText(p.ageMinutes)}</div></td><td>${usd(p.liquidityUsd)}</td><td>${p.buys1h ?? '–'} / ${p.sells1h ?? '–'}${p.tradeCheck ? `<div class="sub">${p.tradeCheck.uniqueSellers} wallets sold (last ${p.tradeCheck.trades} trades)</div>` : ''}</td><td><a href="${p.links.solscan}">${p.onchain ? (p.onchain.mintAuthority ? 'live' : 'revoked') : '?'}</a></td><td><a href="${p.links.holders}">${p.onchain ? (p.onchain.top10Pct != null ? pct(p.onchain.top10Pct) : 'see Solscan') : '?'}</a>${p.onchain?.top10Source ? `<div class="sub">${p.onchain.top10Source === 'solana' ? 'on-chain' : 'Coingecko'}</div>` : p.onchain ? `<div class="sub" title="${esc(p.onchain.top10Error || 'no holder data')}">${/429|too many|rate/i.test(p.onchain.top10Error || '') ? 'public RPC rate limit' : 'not reported yet (new token)'}; not used in the verdict</div>` : ''}</td><td>${xc(p)}</td><td><span class="v">${p.verdict}</span></td><td>${p.flags.map((f) => `<a class="f-${f.level}" href="${f.src}">${esc(f.text)}</a>`).join('<br>') || '–'}</td></tr>`).join('\n');
  const trackHtml = track ? `<h2>How earlier calls held up</h2><p>The agent remembers every call and re-checks each pool from ${TRACK.recheckAfterHours} hours later on through Coingecko's multi-pool endpoint. ${esc(track.rule)}. Tracking since ${track.since.slice(0, 16).replace('T', ' ')} UTC.${track.preregistered ? ` ${track.preregistered} of ${track.total} tracked calls were hashed and signed by the agent when they were made, so any later edit is detectable (${track.proofs.onchain} also confirmed on Solana devnet, ${track.proofs.signed} signed and logged in CI).` : ''} The table and metrics cover decision policy ${track.decisionPolicy} only; calls under earlier rules are counted separately: ${Object.entries(track.byVerdictByPolicy).filter(([v]) => v !== track.decisionPolicy).map(([v, b]) => `${v}: ${b.passes.judged + b.watch.judged + b.drop.judged} calls`).join(', ') || 'none'}.</p>
<table class="tr"><thead><tr><th>Call</th><th>Judged</th><th>Labeled at 24 h</th><th>Missing</th><th>Coverage</th><th>Liquidity collapse</th><th>Price collapse</th><th>Collapse rate</th><th>Early look (2–22 h)</th></tr></thead><tbody>${trackLines(track).map((r) => `<tr class="${r.v}"><td><span class="v">${r.v}</span></td><td>${r.judged}</td><td>${r.labeled}<div class="sub">${r.pending} pending</div></td><td>${r.missing}</td><td>${r.coverage == null ? 'NA' : Math.round(r.coverage * 100) + '%'}</td><td>${r.liqCollapsed}</td><td>${r.priceCollapsed}</td><td><b>${rate(r.collapsed, r.labeled)}</b></td><td>${r.earlyCollapsed}/${r.earlyLooks} collapsed<div class="sub">median liquidity ${signedPct(r.earlyMedianLiqChange)}</div></td></tr>`).join('')}</tbody></table>
${metricsHtml(track.metrics)}
${breakdownHtml(track)}
${track.recentCollapses.length ? `<p class="sub">Recent collapses (24 h labels): ${track.recentCollapses.map((c) => `<a href="${c.link}">${esc(c.symbol)}</a> (called ${c.verdict} under ${c.policy}, liquidity ${signedPct(c.liqChange)})`).join(' · ')}</p>` : ''}` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pool Scout: Solana pool risk brief</title>
<meta name="description" content="An autonomous agent that screens new and trending Solana pools with Coingecko onchain data, verifies token authorities on Solana and tracks how its own calls held up.">
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#0f1115;color:#e7e9ee;max-width:1400px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 4px}p{color:#aab;max-width:900px}table{border-collapse:collapse;width:100%;margin-top:12px}th,td{padding:8px 10px;border-bottom:1px solid #262a33;text-align:left;vertical-align:top}th{font-size:12px;text-transform:uppercase;color:#889}a{color:#8ab4ff}.sub{font-size:12px;color:#889}.v{padding:2px 8px;border-radius:10px;font-size:12px}.passes .v{background:#1f4d2e}.watch .v{background:#5a4a12}.drop .v{background:#5a1c1c}.cards{display:flex;gap:12px;flex-wrap:wrap;margin-top:12px}.card{background:#171a21;padding:12px 16px;border-radius:8px;min-width:110px}.card b{font-size:22px;display:block}.how{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-top:12px}.how div{background:#171a21;border-radius:8px;padding:12px 14px;font-size:14px;color:#c5c9d3}.how b{color:#e7e9ee;display:block;margin-bottom:2px}.bad{color:#ff9a8a}.f-high{color:#ffb4a8}.f-info{color:#9aa3b5}.tr{max-width:1100px}.proof{background:#14202e;border:1px solid #24405e;border-radius:8px;padding:10px 14px;color:#c9d7ea;max-width:none}code{font-size:13px}.tag{font-size:17px;color:#e7e9ee;margin:0 0 8px}.headline{background:#171a21;border-left:4px solid #8ab4ff;padding:10px 14px;color:#e7e9ee;font-size:16px;max-width:none}.headline.wait{border-color:#666;color:#aab}.headline.bad{border-color:#ff8a7a}footer{margin-top:28px;font-size:14px;color:#889}.stale-warn{color:#ffd27a}.stale-bad{color:#ff8a7a;font-weight:600}.cg{font-weight:600}</style></head><body>
<h1>Pool Scout</h1><p class="tag">The agent that proves its own track record: every call is signed before its outcome exists, then scored 24 h later.</p><p class="sub">Beyond a new-pool scanner: it scores every call again after 24 h and publishes the result, cross-checks Coingecko's security data against Solana mainnet, and signs its calls before the outcome is known.</p>${track?.headline ? `<p class="headline${track.headline.enough ? '' : ' wait'}">${esc(track.headline.text)} · as of ${track.headline.asOf.slice(0, 16).replace('T', ' ')} UTC</p>` : ''}${s.status?.track === 'failed' ? '<p class="headline bad">Track record could not be updated in this run.</p>' : s.status?.track === 'degraded' ? `<p class="headline bad">Track record partly updated: ${track?.failedBatches} re-check batch(es) failed in this run; affected calls are retried next run or end as MISSING.</p>` : ''}<p>An autonomous agent that screens the newest and trending Solana pools every ${RUN_EVERY_HOURS === 1 ? 'hour' : `${RUN_EVERY_HOURS} hours`}, verifies each token directly on Solana, drops obvious risks, and then checks back later to measure how its own calls held up. Every number links to the data behind it.</p>
<p class="sub"><span id="age" data-at="${s.generatedAt}"></span>Last run: ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC · next run around ${s.nextRunApprox.slice(11, 16)} UTC · ${s.calls.coingecko} Coingecko calls, ${s.calls.solanaRpc} Solana RPC calls · <a href="${briefPath}">this run's brief</a></p>
<div class="cards"><div class="card"><b>${s.counts.screened}</b>screened</div><div class="card"><b>${s.counts.passes}</b>pass</div><div class="card"><b>${s.counts.watch}</b>watch</div><div class="card"><b>${s.counts.drop}</b>dropped</div>${s.crossCheck.compared ? `<div class="card"><b>${s.crossCheck.agree}/${s.crossCheck.compared}</b>Coingecko ↔ Solana match</div>` : ''}</div>
${proofHtml(s.preregistration)}
<div class="how"><div><b>1 · Discover</b>Newest, fresh-and-active (megafilter) and trending Solana pools from the Coingecko onchain API.</div><div><b>2 · Verify</b>Reads each mint account on Solana mainnet (mint and freeze authority, top 10 holders) and checks fresh pools' recent trades: can wallets actually sell?</div><div><b>3 · Cross-check</b>Compares Coingecko's security data with the chain. On a mismatch, the chain wins.</div><div><b>4 · Judge</b>Fixed, public rules sort each pool into pass, watch or drop, with a sourced reason per flag.</div><div><b>5 · Commit</b>Hashes and ed25519-signs every run's calls with its Solana key before the outcome is known (<a href="https://github.com/Kulturika/solana-pool-scout/tree/main/docs/calls">docs/calls</a>, check with <code>npm run verify</code>). ${s.preregistration?.signature ? 'This run is also anchored on Solana devnet.' : 'Devnet anchoring switches on once the key holds devnet SOL; it does not yet.'}</div><div><b>6 · Check back</b>Re-checks every judged pool later and publishes how many collapsed, per verdict.</div></div>
<h2>This run</h2>
<table><thead><tr><th>Token</th><th>Liquidity</th><th>1h buys / sells</th><th>Mint authority</th><th>Top 10 hold</th><th>Coingecko ↔ Solana</th><th>Verdict</th><th>Reasons (each links to its data)</th></tr></thead><tbody>${rows}</tbody></table>
${trackHtml}
<p>Rules: mint and freeze authority revoked, no Coingecko honeypot flag, sells present; liquidity ≥ ${usd(s.rules.minLiquidityUsd)}, top 10 accounts ≤ ${s.rules.maxTop10Pct}%, developer wallet ≤ ${s.rules.maxDevPct}%, GeckoTerminal score ≥ 30. Any high-risk flag drops a pool; medium flags put it on the watch list. A pass is not a recommendation. Not financial advice.</p>
<footer><a class="cg" href="${s.attribution.url}">Powered by CoinGecko</a> · <a href="${s.attribution.url}">${s.attribution.text}</a> (${esc(s.dataPlan)} plan) · Solana mainnet RPC · <a href="history.json">Run history</a> · <a href="tracked.json">Track record data</a> · <a href="https://github.com/Kulturika/solana-pool-scout">Source code</a></footer>
<script>(function(){var e=document.getElementById('age');if(!e)return;var h=(Date.now()-Date.parse(e.dataset.at))/36e5;if(!(h>=0))return;e.textContent='Data is '+(h<1?Math.round(h*60)+' min':h.toFixed(1)+' h')+' old'+(h>=6?': the agent has not run for 6+ hours, these calls are stale':h>=3?': the next run is late':'')+' · ';e.className=h>=6?'stale-bad':h>=3?'stale-warn':'';})();</script></body></html>`;
}

async function updateHistory(summary) {
  const hist = await loadJson(`${OUT}/history.json`, []);
  hist.push({ at: summary.generatedAt, ...summary.counts });
  await writeFile(`${OUT}/history.json`, JSON.stringify(hist.slice(-500), null, 2));
}

async function sendTelegram(s, pools, track) {
  const top = pools.filter((p) => p.verdict !== 'drop').slice(0, 5).map((p) => `• ${p.symbol}: ${usd(p.liquidityUsd)} liquidity, ${p.verdict} ${p.links.pool}`).join('\n');
  const tr = track ? `\nEarlier calls: ${['passes', 'watch', 'drop'].map((v) => `${v} ${rate(track.byVerdict[v].collapsed, track.byVerdict[v].labeled)} collapsed`).join(', ')}.` : '';
  const text = `Pool Scout: ${s.counts.screened} Solana pools screened, ${s.counts.drop} dropped.\n${top || 'Nothing passed the rules.'}${tr}\nhttps://kulturika.github.io/solana-pool-scout/\n${s.attribution.text}`;
  await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }) });
}

// Exported so tests can wait for the run to finish instead of sleeping.
export const done = main().catch((e) => { console.error(e); process.exit(1); });
