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
  [old]: { symbol: 'ROCK', source: 'new', verdict: 'watch', policy: 'v1', at: hAgo(27), liq0: 20000, price0: 0.0000022, link: 'x',
    labelCandidate: { policy: 'v2-24h', state: 'resolved', at: hAgo(3), liq: 1675.8, price: 0.0000021567, liqChange: -91.6, priceChange: -2, liqCollapsed: true, priceCollapsed: false, offsetH: 0 } },
  ExactHitPool1111111111111111111111111111111: { symbol: 'EXACT', source: 'new', verdict: 'passes', policy: 'v1', at: hAgo(24), liq0: 1000, price0: 1, link: 'x' },
  V21HalfLiqNoPrice111111111111111111111111111: { symbol: 'HALF', source: 'new', verdict: 'watch', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: 10000, price0: null, link: 'x' },
  V21CrashNoPrice11111111111111111111111111111: { symbol: 'CRASH', source: 'new', verdict: 'watch', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: 10000, price0: null, link: 'x' },
  V21BothNull111111111111111111111111111111111: { symbol: 'NULL', source: 'new', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: hAgo(24), liq0: null, price0: null, link: 'x' },
  EarlyLookPool111111111111111111111111111111: { symbol: 'EARLY', source: 'new', verdict: 'passes', policy: 'v1', at: hAgo(3), liq0: 9000, price0: 1, link: 'x' },
  CandidatePool1111111111111111111111111111111: { symbol: 'CAND', source: 'new', verdict: 'passes', policy: 'v1', at: hAgo(23), liq0: 1000, price0: 1, link: 'x' },
  GonePool11111111111111111111111111111111111: { symbol: 'GONE', source: 'new', verdict: 'drop', policy: 'v1', at: hAgo(30), liq0: 500, price0: 1, link: 'x' },
} }));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const calls = [];
const devnet = {};
let switched = false;
let secondRun = false;
let multiMode = 'fixture'; // 'fixture' | 'fail' | object of extra pools by address // second run: RPC outage for one mint, devnet memo never confirms
globalThis.fetch = async (url, opts = {}) => {
  url = String(url); calls.push(url);
  // First Coingecko call: pretend the key belongs to another plan, so the agent must switch hosts.
  if (url.includes('coingecko.com') && !switched) { switched = true; return new Response('{"status":{"error_code":10011}}', { status: 400 }); }
  if (url.includes('/networks/solana/new_pools')) return json(fx.new_pools);
  if (url.includes('/networks/solana/trending_pools')) return json(fx.trending_pools);
  if (url.includes('/pools/megafilter')) return json(fx.megafilter);
  if (url.includes('/pools/multi/')) {
    if (multiMode === 'fail') return new Response('upstream error', { status: 502 });
    if (multiMode === 'fixture') return json(fx.pools_multi);
    const addrs = url.split('/pools/multi/')[1].split('?')[0].split(',');
    return json({ data: addrs.filter((a) => multiMode[a]).map((a) => ({ id: 'solana_' + a, type: 'pool', attributes: { address: a, ...multiMode[a] } })) });
  }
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
await (await import('../scout.mjs')).done;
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
assert.equal(tr.byVerdictByPolicy.v1.watch.labeled, 1, 'the 27-hour-old call got its frozen label once the window ended');
assert.equal(tr.byVerdictByPolicy.v1.watch.liqCollapsed, 1, 'liquidity 20000 -> 1676 is a liquidity collapse');
assert.equal(tr.byVerdictByPolicy.v1.watch.priceCollapsed, 0, 'price barely moved: no price collapse');
assert.equal(tr.byVerdictByPolicy.v1.drop.missing, 1, 'a call never fetched in its window is MISSING');
assert.equal(tr.byVerdictByPolicy.v1.drop.collapseRate, null, 'no labeled call: rate is NA, not 0%');
assert.equal(tr.byVerdictByPolicy.v1.passes.labeled, 0);
const trackedAfter = JSON.parse(await readFile(join(out, 'tracked.json'), 'utf8')).pools;
assert.ok(trackedAfter.CandidatePool1111111111111111111111111111111.labelCandidate && !trackedAfter.CandidatePool1111111111111111111111111111111.label, 'a re-check at 23 h is a candidate, not yet final');
assert.equal(trackedAfter.EarlyLookPool111111111111111111111111111111.label, undefined, 'a 3-hour-old call stays unlabeled');
assert.ok(Array.isArray(trackedAfter[old].flags) && trackedAfter[old].flags.length > 0, 'old entries get their flags back from the signed calls file');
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
await writeFile(join(out, 'latest-first.json'), JSON.stringify(latest));
// Second run: damaged tracked.json, RPC outage for the passing pool, unconfirmed devnet memo.
const firstCalls = await readFile(join(out, latest.preregistration.file), 'utf8');
await writeFile(join(out, 'tracked.json'), '{"pools": {"broken');
secondRun = true; process.env.COINGECKO_PLAN = 'pro';
console.log = () => {}; const realErr = console.error; const errs = []; console.error = (...a) => errs.push(a.join(' '));
await new Promise((r) => origSetTimeout(r, 1100)); // next second: a new calls file name
await (await import('../scout.mjs?second')).done;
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
// verify.mjs: statuses and exit codes (run as a separate process, devnet RPC unreachable).
const { spawnSync } = await import('node:child_process');
const verifyRun = (file, env = {}) => spawnSync(process.execPath, [join(here, '../verify.mjs'), file], { encoding: 'utf8', timeout: 20000,
  env: { ...process.env, SOLANA_DEVNET_RPC_URL: 'https://rpc.invalid', POOL_SCOUT_AGENT_KEY: latest.preregistration.signer, ...env } });
const first = JSON.parse(await readFile(join(out, 'latest-first.json'), 'utf8'));
let v = verifyRun(join(out, 'latest-first.json'));
assert.match(v.stdout, /HASH_MATCH/); assert.match(v.stdout, /SIGNATURE_VALID/); assert.match(v.stdout, /UNKNOWN .*devnet memo/);
assert.equal(v.status, 3, 'devnet RPC down: not proven, not verified');
const noTx = { ...first, preregistration: { ...first.preregistration, signature: undefined, explorer: undefined } };
await writeFile(join(out, 'v-ok.json'), JSON.stringify(noTx));
v = verifyRun(join(out, 'v-ok.json')); assert.equal(v.status, 0, v.stdout); assert.match(v.stdout, /^VERIFIED/m);
v = verifyRun(join(out, 'v-ok.json'), { POOL_SCOUT_AGENT_KEY: 'GM9Zv5LXgsf2izRFBoD2aM8NMxPjC4MZX4ZZ9asNLD2T' });
assert.equal(v.status, 2); assert.match(v.stdout, /signer is not the agent key/, 'a different signer fails');
await writeFile(join(out, 'v-memo.json'), JSON.stringify({ ...noTx, preregistration: { ...noTx.preregistration, memo: noTx.preregistration.memo + ' extra' } }));
v = verifyRun(join(out, 'v-memo.json')); assert.equal(v.status, 2); assert.match(v.stdout, /memo is not exactly/, 'memo must match exactly');
await writeFile(join(out, 'v-unsigned.json'), JSON.stringify({ ...noTx, preregistration: { ...noTx.preregistration, memoSignature: undefined } }));
v = verifyRun(join(out, 'v-unsigned.json')); assert.equal(v.status, 3); assert.match(v.stdout, /UNSIGNED/); assert.doesNotMatch(v.stdout, /^VERIFIED/m, 'hash alone is not VERIFIED');
await writeFile(join(out, 'v-hash.json'), JSON.stringify({ ...noTx, preregistration: { ...noTx.preregistration, sha256: '0'.repeat(64) } }));
v = verifyRun(join(out, 'v-hash.json')); assert.equal(v.status, 2); assert.match(v.stdout, /^FAILED +calls file/m);

// Third run, pinned clock: label choice, current-policy tables, endpoint coverage, re-check order, headline factor.
const NOW = new Date(Date.now() + 3 * 36e5);
const at = (h) => new Date(NOW - h * 36e5).toISOString();
const v21 = (liqCollapsed) => ({ policy: 'v2.1-24h', state: 'resolved', at: at(1), liqValid: true, priceValid: true, liqCollapsed, priceCollapsed: false, liqChange: liqCollapsed ? -90 : -10, priceChange: -5 });
const seeded = {};
for (let i = 0; i < 25; i++) seeded[`Warned${i}x`.padEnd(44, '1')] = { symbol: 'W' + i, verdict: 'watch', source: 'new', flags: ['veryNew'], policy: 'v3', labelPolicy: 'v2.1-24h', at: at(40), liq0: 1, price0: 1, link: 'x', label: v21(i < 10) };
for (let i = 0; i < 25; i++) seeded[`Passed${i}x`.padEnd(44, '1')] = { symbol: 'P' + i, verdict: 'passes', source: 'trending', flags: [], policy: 'v3', labelPolicy: 'v2.1-24h', at: at(40), liq0: 1, price0: 1, link: 'x', label: v21(i < 2) };
seeded.MissingEndpoint1111111111111111111111111111 = { symbol: 'ME', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(40), liq0: 1, price0: null, link: 'x', label: { policy: 'v2.1-24h', state: 'missing', liqValid: true, priceValid: false, liqCollapsed: false, priceCollapsed: null } };
seeded.OldPolicy11111111111111111111111111111111111 = { symbol: 'OLD', verdict: 'drop', policy: 'v1', at: at(40), liq0: 1, price0: 1, link: 'x', label: { policy: 'v2-24h', state: 'resolved', liqCollapsed: true, priceCollapsed: false } };
// Closer partial measurement must replace a farther collapsed candidate.
seeded.CloserWins111111111111111111111111111111111 = { symbol: 'CW', verdict: 'watch', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(23.5), liq0: 10000, price0: 1, link: 'x',
  labelCandidate: { policy: 'v2.1-24h', state: 'resolved', at: at(1.5), liqCollapsed: true, priceCollapsed: false, liqValid: true, priceValid: true, offsetH: 1.5 } };
seeded.LateDeadline1111111111111111111111111111111 = { symbol: 'LD', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(22.5), liq0: 1, price0: 1, link: 'x' };
seeded.EarlyDeadline111111111111111111111111111111 = { symbol: 'ED', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(25.5), liq0: 1, price0: 1, link: 'x' };
await writeFile(join(out, 'tracked.json'), JSON.stringify({ pools: seeded }));
multiMode = { CloserWins111111111111111111111111111111111: { reserve_in_usd: '9000', base_token_price_usd: null }, LateDeadline1111111111111111111111111111111: { reserve_in_usd: '1', base_token_price_usd: '1' }, EarlyDeadline111111111111111111111111111111: { reserve_in_usd: '1', base_token_price_usd: '1' } };
secondRun = false;
Object.assign(process.env, { SCOUT_NOW: NOW.toISOString(), GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'abc123', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'x/y' });
calls.length = 0;
console.log = () => {}; console.error = () => {};
await (await import('../scout.mjs?third')).done;
console.log = realLog; console.error = realErr;
const third = JSON.parse(await readFile(join(out, 'latest.json'), 'utf8'));
assert.equal(third.status.track, 'ok', 'third run track error: ' + third.status.trackError);
const t3 = JSON.parse(await readFile(join(out, 'tracked.json'), 'utf8')).pools;
assert.equal(t3.CloserWins111111111111111111111111111111111.labelCandidate.offsetH, 0.5, 'the closer measurement wins even though it is incomplete');
assert.equal(t3.CloserWins111111111111111111111111111111111.labelCandidate.state, 'missing');
assert.equal(t3.CloserWins111111111111111111111111111111111.last.at, NOW.toISOString(), 'observation time comes from the clock after the response');
const multiUrl = calls.find((u) => u.includes('/pools/multi/'));
assert.ok(multiUrl.indexOf('EarlyDeadline') < multiUrl.indexOf('LateDeadline'), 'inside the window the earliest deadline goes first');
const T = third.trackRecord;
assert.equal(T.byVerdict.drop.judged, third.counts.drop, 'the table counts the current policy only (the v1 drop is not in it)');
assert.equal(T.byVerdictByPolicy.v1.drop.judged, 1, 'older policies are counted separately');
assert.equal(T.metricsByEndpoint.price.missing, 1, 'per-endpoint coverage: invalid price counts as missing for price');
assert.equal(T.metricsByEndpoint.liquidity.missing, 0);
assert.ok(T.metricsByEndpoint.price.pending >= 3);
assert.ok(T.headline.enough && T.headline.ratio != null && /, 5\.0x;/.test(T.headline.text), 'factor shown at >= 20 per group and >= 5 events: ' + T.headline.text);
assert.equal(T.breakdown.bySource.new.warned.labeled, 25, 'per-source split'); assert.equal(T.breakdown.bySource.trending.passed.collapsed, 2);
assert.equal(T.breakdown.byReason.veryNew.labeled, 25); assert.equal(T.breakdown.byReason.veryNew.collapsed, 10, 'per-reason hit rate');
assert.ok(T.breakdown.baseRate.labeled >= 50 && (await readFile(join(out, 'index.html'), 'utf8')).includes('Where the warnings come from'));
assert.equal(third.build.commit, 'abc123'); assert.equal(third.build.runId, '777');
assert.match(third.preregistration.file, /-r777-2\.json$/);
assert.ok((await readFile(join(out, 'index.html'), 'utf8')).includes('-r777-2.md'), 'brief file carries the run tag');
assert.ok((await readFile(join(out, 'index.html'), 'utf8')).includes('any later edit is detectable'));
assert.ok(T.recentCollapses.every((c) => c.policy), 'recent collapses name their policy');

// Fourth run: a re-check batch fails -> track 'degraded', shown on the page.
const few = {};
for (let i = 0; i < 30; i++) few[`Few${i}x`.padEnd(44, '1')] = { symbol: 'F' + i, verdict: i % 2 ? 'watch' : 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(40), liq0: 1, price0: 1, link: 'x', label: v21(i < 4) };
few.DueNow11111111111111111111111111111111111111 = { symbol: 'DN', verdict: 'passes', policy: 'v3', labelPolicy: 'v2.1-24h', at: at(24), liq0: 1, price0: 1, link: 'x' };
await writeFile(join(out, 'tracked.json'), JSON.stringify({ pools: few }));
multiMode = 'fail';
process.env.GITHUB_RUN_ID = '778';
console.log = () => {}; console.error = () => {};
await (await import('../scout.mjs?fourth')).done;
console.log = realLog; console.error = realErr;
const fourth = JSON.parse(await readFile(join(out, 'latest.json'), 'utf8'));
assert.equal(fourth.status.track, 'degraded', 'failed re-check batches mark the track record degraded');
assert.ok((await readFile(join(out, 'index.html'), 'utf8')).includes('Track record partly updated'));
assert.ok(fourth.trackRecord.headline.enough && fourth.trackRecord.headline.ratio == null && !/x;/.test(fourth.trackRecord.headline.text), 'below 20 per group: no factor');
console.log(`ok: ${latest.counts.screened} pools, ${latest.calls.coingecko} Coingecko calls, ${latest.calls.solanaRpc} RPC calls, output in ${out}`);
