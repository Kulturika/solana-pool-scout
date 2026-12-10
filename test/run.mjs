// Offline end-to-end test: runs scout.mjs against recorded Coingecko and Solana responses.
// No network, no API key. Usage: node test/run.mjs
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const fx = JSON.parse(await readFile(join(here, 'fixtures/coingecko.json'), 'utf8'));
const out = await mkdtemp(join(tmpdir(), 'pool-scout-'));
await mkdir(out, { recursive: true });

// Seed the track record with a call made 3 hours ago, so this run re-checks it.
const old = fx.new_pools.data[2].attributes.address;
await writeFile(join(out, 'tracked.json'), JSON.stringify({ pools: { [old]: { symbol: 'ROCK', source: 'new', verdict: 'watch', at: new Date(Date.now() - 3 * 36e5).toISOString(), liq0: 20000, price0: 0.0000022, link: 'x' } } }));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  url = String(url); calls.push(url);
  if (url.includes('/networks/solana/new_pools')) return json(fx.new_pools);
  if (url.includes('/networks/solana/trending_pools')) return json(fx.trending_pools);
  if (url.includes('/pools/multi/')) return json(fx.pools_multi);
  const ti = url.match(/\/tokens\/([^/]+)\/info/);
  if (ti) return fx.token_info[ti[1]] ? json(fx.token_info[ti[1]]) : json({ error: 'not found' }, 404);
  if (url.includes('mainnet') || url.includes('rpc')) {
    const { method, params } = JSON.parse(opts.body);
    const r = fx.rpc[params[0]] || {};
    if (method === 'getAccountInfo') return json({ jsonrpc: '2.0', id: 1, result: r.account });
    if (method === 'getTokenLargestAccounts') return r.largest ? json({ jsonrpc: '2.0', id: 1, result: r.largest }) : json({ jsonrpc: '2.0', id: 1, error: { message: 'Too many requests' } });
  }
  throw new Error('Unexpected request ' + url);
};

Object.assign(process.env, { OUT_DIR: out, COINGECKO_API_KEY: 'test-key', COINGECKO_PLAN: 'demo', CG_PAUSE_MS: '0', SOLANA_RPC_URL: 'https://rpc.test/mainnet' });
delete process.env.TELEGRAM_BOT_TOKEN;
const realLog = console.log; console.log = () => {};
const origSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn) => origSetTimeout(fn, 0); // skip retry waits
await import('../scout.mjs');
await new Promise((r) => origSetTimeout(r, 200));
console.log = realLog;

const latest = JSON.parse(await readFile(join(out, 'latest.json'), 'utf8'));
const bySym = Object.fromEntries(latest.pools.map((p) => [p.symbol, p]));
assert.equal(latest.counts.screened, 4, 'screens new + trending pools, deduplicated');
assert.equal(bySym.BPCATE.verdict, 'watch', 'thin/unknown liquidity puts a pool on watch');
assert.equal(bySym.Togi.verdict, 'drop', 'live mint authority on chain drops the pool');
assert.ok(bySym.Togi.flags.some((f) => f.level === 'info' && /disagree/.test(f.text)), 'Coingecko/Solana mismatch is reported');
assert.equal(bySym.HONEY.verdict, 'drop', 'Coingecko honeypot flag drops the pool');
assert.ok(bySym.ROCK.flags.some((f) => /bonding curve/.test(f.text)), 'bonding-curve context is explained');
assert.ok(latest.pools.every((p) => p.flags.every((f) => f.src.startsWith('https://'))), 'every flag links to a source');
assert.equal(latest.crossCheck.compared > 0, true);
const tr = latest.trackRecord;
assert.equal(tr.byVerdict.watch.rechecked, 1, 'the 3-hour-old call was re-checked');
assert.equal(tr.byVerdict.watch.collapsed, 1, 'liquidity 20000 -> 1676 counts as collapsed');
const html = await readFile(join(out, 'index.html'), 'utf8');
assert.ok(html.includes('Data by CoinGecko API'), 'page carries Coingecko attribution');
assert.ok(html.includes('How earlier calls held up'));
assert.ok(calls.every((u) => !u.includes('test-key')), 'API key never appears in a URL');
console.log(`ok: ${latest.counts.screened} pools, ${latest.calls.coingecko} Coingecko calls, ${latest.calls.solanaRpc} RPC calls, output in ${out}`);
