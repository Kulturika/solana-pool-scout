// Offline end-to-end test: runs scout.mjs against recorded Coingecko and Solana responses.
// No network, no API key. Usage: node test/run.mjs
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createPublicKey, verify, createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(await readFile(join(here, 'fixtures/coingecko.json'), 'utf8'));
const out = await mkdtemp(join(tmpdir(), 'pool-scout-'));
await mkdir(out, { recursive: true });

// Seed the track record: one call 27 h old whose 24 h candidate gets frozen now that the window is over,
// one 24 h old (an exact hit stays a candidate until the window ends), one 3 h old (early look only),
// one 30 h old that was never fetched (window passed: MISSING), and three v2.1 calls with missing values.
const old = fx.new_pools.data[2].attributes.address;
const hAgo = (h) => new Date(Date.now() - h * 36e5).toISOString();
await writeFile(join(out, 'tracked.json'), JSON.stringify({ pools: {
  [old]: { symbol: 'ROCK', source: 'new', verdict: 'watch', at: hAgo(27), liq0: 20000, price0: 0.0000022, link: 'x',
    labelCandidate: { policy: 'v2-24h', state: 'resolved', at: hAgo(3), liq: 1675.8, price: 0.0000021567, liqChange: -91.6, priceChange: -2, liqCollapsed: true, priceCollapsed: false, offsetH: 0 } },
  ExactHitPool1111111111111111111111111111111: { symbol: 'EXACT', source: 'new', verdict: 'passes', at: hAgo(24), liq0: 1000, price0: 1, link: 'x' },
  V21HalfLiqNoPrice111111111111111111111111111: { symbol: 'HALF', source: 'new', verdict: 'watch', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: 10000, price0: null, link: 'x' },
  V21CrashNoPrice11111111111111111111111111111: { symbol: 'CRASH', source: 'new', verdict: 'watch', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: 10000, price0: null, link: 'x' },
  V21BothNull111111111111111111111111111111111: { symbol: 'NULL', source: 'new', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: null, price0: null, link: 'x' },
  EarlyLookPool111111111111111111111111111111: { symbol: 'EARLY', source: 'new', verdict: 'passes', at: hAgo(3), liq0: 9000, price0: 1, link: 'x' },
  CandidatePool1111111111111111111111111111111: { symbol: 'CAND', source: 'new', verdict: 'passes', at: hAgo(23), liq0: 1000, price0: 1, link: 'x' },
  GonePool11111111111111111111111111111111111: { symbol: 'GONE', source: 'new', verdict: 'drop', at: hAgo(30), liq0: 500, price0: 1, link: 'x' },
} }));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const calls = [];
const devnet = {};
let switched = false;
let secondRun = false; // second run: RPC outage for one mint, devnet memo never confirms
globalThis.fetch = async (url, opts = {}) => {
  url = String(url); calls.push(url);
  // First Coingecko call: pretend the key belongs to another plan, so the agent must switch hosts.
  if (url.includes('coingecko.com') && !switched) { switched = true; return new Response('{"status":{"error_code":10011}}', { status: 400 }); }
  if (url.includes('/networks/solana/new_pools')) return json(fx.new_pools);
  if (url.includes('/networks/solana/trending_pools')) return json(fx.trending_pools);
  if (url.includes('/pools/megafilter')) return json(fx.megafilter);
  if (url.includes('/pools/multi/')) return json(fx.pools_multi);
  const tr = url.match(/\/pools\/([^/]+)\/trades/);
  if (tr) return json(fx.trades[tr[1]] || { data: [] });
  const ti = url.match(/\/tokens\/([^/]+)\/info/);
  if (ti) return fx.token_info[ti[1]] ? json(fx.token_info[ti[1]]) : json({ error: 'not found' }, 404);
  if (url.includes('devnet')) {
    const { method, params } = JSON.parse(opts.body);
    const ok = (result) => json({ jsonrpc: '2.0', id: 1, result });
    if (method === 'getBalance') return ok({ value: 10_000_000 });
    if (method === 'requestAirdrop') { devnet.funded = true; return ok('airdropSig'); }
    if (method === 'getLatestBlockhash') return ok({ value: { blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k' } });
    if (method === 'sendTransaction') { devnet.tx = Buffer.from(params[0], 'base64'); return ok('sent'); }
    if (method === 'getSignatureStatuses') return ok({ value: [secondRun ? null : { confirmationStatus: 'confirmed', err: null }] });
  }
  if (url.includes('mainnet') || url.includes('rpc')) {
    const { method, params } = JSON.parse(opts.body);
    if (secondRun && params[0] === 'ActvMintTest1111111111111111111111111111111') return json({ jsonrpc: '2.0', id: 1, error: { message: 'RPC unavailable' } });
    const r = fx.rpc[params[0]] || {};
    if (method === 'getAccountInfo') return json({ jsonrpc: '2.0', id: 1, result: r.account });
    if (method === 'getTokenLargestAccounts') return r.largest ? json({ jsonrpc: '2.0', id: 1, result: r.largest }) : json({ jsonrpc: '2.0', id: 1, error: { message: 'Too many requests' } });
  }
  throw new Error('Unexpected request ' + url);
};

Object.assign(process.env, { OUT_DIR: out, COINGECKO_API_KEY: 'test-key', COINGECKO_PLAN: 'demo', CG_PAUSE_MS: '0', SOLANA_RPC_URL: 'https://rpc.test/mainnet', SOLANA_DEVNET_RPC_URL: 'https://rpc.test/devnet', SOLANA_DEVNET_SECRET: JSON.stringify(fx.devnet_key) });
delete process.env.TELEGRAM_BOT_TOKEN;
const realLog = console.log; console.log = () => {};
const origSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn) => origSetTimeout(fn, 0); // skip retry waits
await import('../scout.mjs');
await new Promise((r) => origSetTimeout(r, 200));
console.log = realLog;

const latest = JSON.parse(await readFile(join(out, 'latest.json'), 'utf8'));
const bySym = Object.fromEntries(latest.pools.map((p) => [p.symbol, p]));
assert.equal(latest.dataPlan, 'pro', 'a key refused on the Demo host is retried on the Pro host');
assert.ok(calls.some((u) => u.startsWith('https://pro-api.coingecko.com')));
assert.ok(latest.pools.some((p) => p.source === 'fresh-active'), 'megafilter pools are screened on the Pro plan');
assert.equal(latest.counts.screened, 5, 'screens new + trending pools, deduplicated');
assert.equal(bySym.BPCATE.verdict, 'watch', 'thin/unknown liquidity puts a pool on watch');
assert.equal(bySym.Togi.verdict, 'drop', 'live mint authority on chain drops the pool');
assert.ok(bySym.Togi.flags.some((f) => f.level === 'info' && /disagree/.test(f.text)), 'Coingecko/Solana mismatch is reported');
assert.equal(bySym.HONEY.verdict, 'drop', 'Coingecko honeypot flag drops the pool');
assert.ok(bySym.ROCK.flags.some((f) => /bonding curve/.test(f.text)), 'bonding-curve context is explained');
assert.ok(bySym.Togi.flags.some((f) => /Not one sell among the last 12 trades/.test(f.text)), 'trades without any sell are flagged');
assert.ok(bySym.ROCK.flags.some((f) => /Developer wallet made 95\.2% of sell volume/.test(f.text)), 'developer dumping is flagged');
assert.equal(bySym.HONEY.tradeCheck, undefined, 'trending pools skip the trades check');
assert.ok(latest.pools.every((p) => p.flags.every((f) => f.src.startsWith('https://'))), 'every flag links to a source');
assert.equal(latest.crossCheck.compared > 0, true);
const tr = latest.trackRecord;
assert.equal(tr.byVerdict.watch.labeled, 1, 'the 27-hour-old call got its frozen label once the window ended');
assert.equal(tr.byVerdict.watch.liqCollapsed, 1, 'liquidity 20000 -> 1676 is a liquidity collapse');
assert.equal(tr.byVerdict.watch.priceCollapsed, 0, 'price barely moved: no price collapse');
assert.equal(tr.byVerdict.drop.missing, 1, 'a call never fetched in its window is MISSING');
assert.equal(tr.byVerdict.drop.collapseRate, null, 'no labeled call: rate is NA, not 0%');
assert.equal(tr.byVerdict.passes.labeled, 0);
const trackedAfter = JSON.parse(await readFile(join(out, 'tracked.json'), 'utf8')).pools;
assert.ok(trackedAfter.CandidatePool1111111111111111111111111111111.labelCandidate && !trackedAfter.CandidatePool1111111111111111111111111111111.label, 'a re-check at 23 h is a candidate, not yet final');
assert.equal(trackedAfter.EarlyLookPool111111111111111111111111111111.label, undefined, 'a 3-hour-old call stays unlabeled');
assert.equal(trackedAfter.ExactHitPool1111111111111111111111111111111.label, undefined, 'no early freeze on an exact 24 h hit');
// Label policy v2.1: per endpoint, a missing baseline or value makes that endpoint MISSING.
const cand = (a) => trackedAfter[a].labelCandidate;
assert.equal(cand('V21HalfLiqNoPrice111111111111111111111111111').state, 'missing', 'price null + liquidity -50%: MISSING');
assert.equal(cand('V21CrashNoPrice11111111111111111111111111111').state, 'resolved', 'price null + liquidity -85%: positive');
assert.equal(cand('V21CrashNoPrice11111111111111111111111111111').liqCollapsed, true);
assert.equal(cand('V21CrashNoPrice11111111111111111111111111111').priceCollapsed, null, 'invalid endpoint is null, not false');
assert.equal(cand('V21BothNull111111111111111111111111111111111').state, 'missing', 'both null: MISSING');
assert.ok(tr.metricsByPolicy.v1 && tr.metricsByPolicy.v3 && tr.decisionPolicy === 'v3', 'metrics are kept per decision policy');
assert.equal(tr.headline.enough, false); assert.match(tr.headline.text, /^First 24 h results arrive from about \d\d:\d\d UTC on \d\d [A-Z][a-z]{2} · 0 of \d+ calls labeled so far/, 'too few labels: progress instead of a rate');
assert.equal(latest.status.track, 'ok'); assert.equal(latest.status.sign, 'ok');
assert.ok(tr.metricsByEndpoint.liquidity && tr.metricsByEndpoint.price, 'one matrix per endpoint');
// Calls file: unique per run, and never overwritten with other bytes.
assert.match(latest.preregistration.file, /^calls\/\d{4}-\d{2}-\d{2}T\d{6}Z(-r\d+-\d+)?\.json$/);
assert.ok(latest.preregistration.memo.startsWith('pool-scout policy:v3 '), 'memo names the decision policy');
assert.equal(latest.preregistration.onchainStatus, 'CONFIRMED');
assert.ok(tr.proofs.onchain >= 1, 'confirmed devnet memo counts as on-chain proof');
const html = await readFile(join(out, 'index.html'), 'utf8');
assert.ok(html.includes('Data by CoinGecko API'), 'page carries Coingecko attribution');
assert.ok(html.includes('How earlier calls held up') && html.includes('NA (0 labeled)'));
assert.ok(calls.every((u) => !u.includes('test-key')), 'API key never appears in a URL');
// Metrics: the reference cohort from strategy V3.0, plus empty and one-sided cohorts.
const { classMetrics } = await import('../metrics.mjs');
const m = classMetrics({ tp: 16, fp: 4, fn: 4, tn: 76, missing: 10, pending: 20 });
const near = (a, b) => Math.abs(a - b) < 1e-9;
assert.ok(near(m.precision, 0.8) && near(m.recall, 0.8) && near(m.f1, 0.8) && near(m.fpr, 0.05), 'reference metrics');
assert.equal(m.due, 110); assert.ok(near(m.coverage, 100 / 110), 'coverage = labeled / due, pending excluded');
const empty = classMetrics({ tp: 0, fp: 0, fn: 0, tn: 0 });
assert.ok([empty.precision, empty.recall, empty.f1, empty.fpr, empty.coverage].every((x) => x === null), 'empty cohort: NA everywhere');
assert.equal(classMetrics({ tp: 0, fp: 4, fn: 4, tn: 76 }).f1, 0, 'F1 with errors but no hits is 0');
assert.equal(classMetrics({ tp: 0, fp: 0, fn: 4, tn: 0 }).f1, 0);
const allPos = classMetrics({ tp: 5, fp: 0, fn: 0, tn: 0 });
assert.equal(allPos.fpr, null, 'no negatives: FPR is NA'); assert.equal(allPos.precision, 1);
const allNeg = classMetrics({ tp: 0, fp: 0, fn: 0, tn: 7 });
assert.equal(allNeg.recall, null, 'no positives: recall is NA'); assert.equal(allNeg.precision, null); assert.equal(allNeg.fpr, 0);
assert.ok(latest.trackRecord.metrics && 'precision' in latest.trackRecord.metrics);
assert.ok(html.includes('Powered by CoinGecko'), 'CoinGecko attribution per API terms');
// Second run: damaged tracked.json, RPC outage for the passing pool, unconfirmed devnet memo.
const firstCalls = await readFile(join(out, latest.preregistration.file), 'utf8');
await writeFile(join(out, 'tracked.json'), '{"pools": {"broken');
secondRun = true; process.env.COINGECKO_PLAN = 'pro';
console.log = () => {}; const realErr = console.error; const errs = []; console.error = (...a) => errs.push(a.join(' '));
await new Promise((r) => origSetTimeout(r, 1100)); // next second: a new calls file name
await import('../scout.mjs?second');
await new Promise((r) => origSetTimeout(r, 300));
console.log = realLog; console.error = realErr;
assert.equal(await readFile(join(out, 'tracked.json'), 'utf8'), '{"pools": {"broken', 'a damaged track record is never overwritten');
assert.ok(errs.some((e) => /not valid JSON, refusing to overwrite/.test(e)), 'the damaged file is reported');
assert.equal(JSON.parse(await readFile(join(out, 'latest.json'), 'utf8')).status.track, 'failed', 'a failed track record is visible in the run status');
const second = JSON.parse(await readFile(join(out, 'latest.json'), 'utf8'));
const actv = second.pools.find((p) => p.symbol === 'ACTV');
assert.equal(actv.verdict, 'watch', 'without the on-chain mint check a pool cannot pass');
assert.ok(actv.flags.some((f) => /Security data incomplete/.test(f.text)), 'the missing check is a visible flag');
assert.equal(actv.dataQuality.mintCheck, 'failed'); assert.equal(actv.dataQuality.complete, false);
assert.equal(second.preregistration.onchainStatus, 'SUBMITTED', 'an unconfirmed memo stays SUBMITTED');
assert.ok(!second.preregistration.signature && !second.preregistration.explorer, 'no on-chain success without confirmation');
assert.notEqual(second.preregistration.file, latest.preregistration.file, 'each run writes its own calls file');
assert.equal(await readFile(join(out, latest.preregistration.file), 'utf8'), firstCalls, 'the first signed calls file is untouched');
const html2 = await readFile(join(out, 'index.html'), 'utf8');
assert.ok(html2.includes('id="age"') && html2.includes('stale-bad'), 'page shows data age client-side');
console.log(`ok: ${latest.counts.screened} pools, ${latest.calls.coingecko} Coingecko calls, ${latest.calls.solanaRpc} RPC calls, output in ${out}`);
