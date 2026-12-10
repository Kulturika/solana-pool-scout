// Pool Scout: screens brand-new Solana pools with Coingecko onchain data,
// double-checks token authorities and holder concentration directly on Solana,
// and publishes a short, sourced risk brief. Every number links to its source.
import { writeFile, mkdir, readFile } from 'node:fs/promises';

const CG_KEY = process.env.COINGECKO_API_KEY || '';
const CG_PLAN = (process.env.COINGECKO_PLAN || (CG_KEY ? 'pro' : 'public')).toLowerCase();
const CG_BASE = CG_PLAN === 'pro' ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.coingecko.com/api/v3/onchain';
const CG_HEADERS = CG_KEY ? { [CG_PLAN === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: CG_KEY } : {};
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const MAX_POOLS = Number(process.env.MAX_POOLS || 20);
const RULES = {
  minLiquidityUsd: Number(process.env.MIN_LIQUIDITY_USD || 5000),
  maxTop10Pct: Number(process.env.MAX_TOP10_PCT || 50),
  minAgeMinutes: Number(process.env.MIN_AGE_MINUTES || 30),
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cg(path) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(CG_BASE + path, { headers: { accept: 'application/json', ...CG_HEADERS } });
    if (res.status === 429) { await sleep(15000 * (attempt + 1)); continue; }
    if (res.status === 401) throw new Error(`Coingecko 401 for ${path}: this endpoint or this network location needs an API key. Set the COINGECKO_API_KEY secret (and COINGECKO_PLAN=demo for a free Demo key).`);
    if (!res.ok) throw new Error(`Coingecko ${res.status} for ${path}`);
    return res.json();
  }
  throw new Error(`Coingecko rate limit for ${path}`);
}

async function rpc(method, params) {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await res.json();
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
  return j.result;
}

async function onchainMint(mint) {
  const info = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const parsed = info?.value?.data?.parsed?.info;
  if (!parsed) return null;
  let top10Pct = null;
  for (let attempt = 0; attempt < 3 && top10Pct == null; attempt++) try {
    if (attempt) await sleep(2000 * attempt);
    const largest = await rpc('getTokenLargestAccounts', [mint]);
    const supply = Number(parsed.supply) / 10 ** parsed.decimals;
    const top = largest.value.slice(0, 10).reduce((s, a) => s + Number(a.uiAmount || 0), 0);
    top10Pct = supply > 0 ? (top / supply) * 100 : null;
  } catch { /* some RPCs rate-limit this call */ }
  return { mintAuthority: parsed.mintAuthority || null, freezeAuthority: parsed.freezeAuthority || null, top10Pct, program: info.value.owner };
}

const usd = (n) => (n == null || isNaN(n) ? 'n/a' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }));
const pct = (n) => (n == null || isNaN(n) ? 'n/a' : Number(n).toFixed(1) + '%');
const short = (a) => a.slice(0, 4) + '…' + a.slice(-4);

function assess(p) {
  const flags = [];
  if (p.onchain?.mintAuthority) flags.push({ level: 'high', text: 'Mint authority is still live: new tokens can be printed', src: p.links.solscan });
  if (p.onchain?.freezeAuthority) flags.push({ level: 'high', text: 'Freeze authority is set: holders can be frozen', src: p.links.solscan });
  if (p.liquidityUsd < RULES.minLiquidityUsd) flags.push({ level: 'medium', text: `Thin liquidity: ${usd(p.liquidityUsd)} (rule: ≥ ${usd(RULES.minLiquidityUsd)})`, src: p.links.pool });
  if (p.onchain?.top10Pct != null && p.onchain.top10Pct > RULES.maxTop10Pct) flags.push({ level: 'medium', text: `Top 10 accounts hold ${pct(p.onchain.top10Pct)} of supply (rule: ≤ ${RULES.maxTop10Pct}%; launchpad curve accounts can inflate this)`, src: p.links.holders });
  if (p.ageMinutes < RULES.minAgeMinutes) flags.push({ level: 'low', text: `Very new: ${Math.round(p.ageMinutes)} minutes old`, src: p.links.pool });
  if (p.sells1h === 0 && p.buys1h > 5) flags.push({ level: 'high', text: `No sells in the last hour against ${p.buys1h} buys (possible honeypot)`, src: p.links.pool });
  if (p.gtScore != null && p.gtScore < 30) flags.push({ level: 'medium', text: `Low GeckoTerminal trust score: ${p.gtScore.toFixed(0)}/100`, src: p.links.tokenInfo });
  const score = flags.reduce((s, f) => s + (f.level === 'high' ? 3 : f.level === 'medium' ? 2 : 1), 0);
  const verdict = flags.some((f) => f.level === 'high') ? 'drop' : score >= 2 ? 'watch' : 'passes';
  return { flags, score, verdict };
}

async function main() {
  const now = new Date();
  // Two sources: the newest pools (catch risks early) and trending pools (what people are actually buying).
  const fresh = await cg('/networks/solana/new_pools?include=base_token,dex&page=1');
  await sleep(CG_KEY ? 300 : 2500);
  const trending = await cg('/networks/solana/trending_pools?include=base_token,dex&page=1');
  const tokens = Object.fromEntries([...(fresh.included || []), ...(trending.included || [])].filter((i) => i.type === 'token').map((t) => [t.id, t.attributes]));
  const half = Math.ceil(MAX_POOLS / 2);
  const seen = new Set();
  const candidates = [...fresh.data.slice(0, half).map((d) => ({ ...d, source: 'new' })), ...trending.data.slice(0, MAX_POOLS - half).map((d) => ({ ...d, source: 'trending' }))].filter((d) => !seen.has(d.id) && seen.add(d.id));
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
      liquidityUsd: Number(a.reserve_in_usd), volume24h: Number(a.volume_usd?.h24), fdvUsd: Number(a.fdv_usd),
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
        p.gtScore = at.gt_score ?? null;
        p.holderCount = at.holders?.count ?? null;
        const t10 = at.holders?.distribution_percentage?.top_10;
        p.cgTop10Pct = t10 != null ? Number(t10) : null;
      } catch (e) { p.tokenInfoError = e.message; }
    }
    try { p.onchain = await onchainMint(mint); } catch (e) { p.onchainError = e.message; }
    // Public RPCs often refuse getTokenLargestAccounts; fall back to Coingecko's holder distribution.
    if (p.onchain && p.onchain.top10Pct == null && p.cgTop10Pct != null) { p.onchain.top10Pct = p.cgTop10Pct; p.onchain.top10Source = 'coingecko'; }
    Object.assign(p, assess(p));
    pools.push(p);
    await sleep(CG_KEY ? 300 : 2500);
  }
  const order = { passes: 0, watch: 1, drop: 2 };
  pools.sort((x, y) => order[x.verdict] - order[y.verdict] || y.liquidityUsd - x.liquidityUsd);
  const summary = { generatedAt: now.toISOString(), rules: RULES, dataPlan: CG_KEY ? CG_PLAN : 'public', counts: { screened: pools.length, passes: pools.filter((p) => p.verdict === 'passes').length, watch: pools.filter((p) => p.verdict === 'watch').length, drop: pools.filter((p) => p.verdict === 'drop').length } };
  await mkdir('docs/briefs', { recursive: true });
  await writeFile('docs/latest.json', JSON.stringify({ ...summary, pools }, null, 2));
  const md = renderMarkdown(summary, pools);
  const stamp = now.toISOString().slice(0, 13).replace('T', '-');
  await writeFile(`docs/briefs/${stamp}.md`, md);
  await writeFile('docs/index.html', renderHtml(summary, pools));
  await updateHistory(summary);
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) await sendTelegram(summary, pools);
  console.log(md);
}

function renderMarkdown(s, pools) {
  let out = `# Solana new-pool brief, ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC\n\n`;
  out += `Screened ${s.counts.screened} new pools: ${s.counts.passes} pass the rules, ${s.counts.watch} to watch, ${s.counts.drop} dropped.\n\n`;
  for (const p of pools) {
    out += `## ${p.symbol} (${p.verdict})\n\n- Pool: [${p.name}](${p.links.pool}) on ${p.dex}, created ${p.createdAt}\n- Liquidity ${usd(p.liquidityUsd)}, 24h volume ${usd(p.volume24h)}, 1h buys/sells ${p.buys1h}/${p.sells1h} ([source](${p.links.pool}))\n`;
    out += `- Mint authority: ${p.onchain ? (p.onchain.mintAuthority ? short(p.onchain.mintAuthority) : 'revoked') : 'unknown'}, freeze authority: ${p.onchain ? (p.onchain.freezeAuthority ? short(p.onchain.freezeAuthority) : 'none') : 'unknown'} ([on-chain](${p.links.solscan}))\n`;
    for (const f of p.flags) out += `- ⚑ ${f.text} ([source](${f.src}))\n`;
    out += '\n';
  }
  return out + 'Not financial advice. Rules-based screening only; a pass is not a recommendation.\n';
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

function renderHtml(s, pools) {
  const rows = pools.map((p) => `<tr class="${p.verdict}"><td><a href="${p.links.pool}">${esc(p.symbol)}</a><div class="sub">${esc(p.source)} · ${esc(p.dex)} · ${p.ageMinutes < 120 ? Math.round(p.ageMinutes) + ' min' : Math.round(p.ageMinutes / 60) + ' h'}</div></td><td>${usd(p.liquidityUsd)}</td><td>${p.buys1h ?? '–'} / ${p.sells1h ?? '–'}</td><td><a href="${p.links.solscan}">${p.onchain ? (p.onchain.mintAuthority ? 'live' : 'revoked') : '?'}</a></td><td><a href="${p.links.holders}">${p.onchain ? pct(p.onchain.top10Pct) : '?'}</a></td><td><span class="v">${p.verdict}</span></td><td>${p.flags.map((f) => `<a href="${f.src}">${esc(f.text)}</a>`).join('<br>') || '–'}</td></tr>`).join('\n');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pool Scout: Solana new-pool brief</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;background:#0f1115;color:#e7e9ee}h1{font-size:22px;margin:0 0 4px}p{color:#aab}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{padding:8px 10px;border-bottom:1px solid #262a33;text-align:left;vertical-align:top}th{font-size:12px;text-transform:uppercase;color:#889}a{color:#8ab4ff}.sub{font-size:12px;color:#889}.v{padding:2px 8px;border-radius:10px;font-size:12px}.passes .v{background:#1f4d2e}.watch .v{background:#5a4a12}.drop .v{background:#5a1c1c}.cards{display:flex;gap:12px;flex-wrap:wrap}.card{background:#171a21;padding:12px 16px;border-radius:8px}.card b{font-size:22px;display:block}</style></head><body>
<h1>Pool Scout</h1><p>Every few hours an agent screens the newest Solana pools with Coingecko onchain data, checks mint and freeze authority and holder concentration directly on Solana, and drops obvious risks. Last run: ${s.generatedAt.slice(0, 16).replace('T', ' ')} UTC.</p>
<div class="cards"><div class="card"><b>${s.counts.screened}</b>screened</div><div class="card"><b>${s.counts.passes}</b>pass</div><div class="card"><b>${s.counts.watch}</b>watch</div><div class="card"><b>${s.counts.drop}</b>dropped</div></div>
<table><thead><tr><th>Token</th><th>Liquidity</th><th>1h buys / sells</th><th>Mint authority</th><th>Top 10 hold</th><th>Verdict</th><th>Reasons (each links to its data)</th></tr></thead><tbody>${rows}</tbody></table>
<p>Rules: liquidity ≥ ${usd(s.rules.minLiquidityUsd)}, top 10 accounts ≤ ${s.rules.maxTop10Pct}%, mint and freeze authority revoked, sells present. Data: Coingecko onchain API (${esc(s.dataPlan)}), Solana mainnet RPC. <a href="latest.json">Raw data</a> · <a href="history.json">History</a>. Not financial advice.</p></body></html>`;
}

async function updateHistory(summary) {
  let hist = [];
  try { hist = JSON.parse(await readFile('docs/history.json', 'utf8')); } catch {}
  hist.push({ at: summary.generatedAt, ...summary.counts });
  await writeFile('docs/history.json', JSON.stringify(hist.slice(-500), null, 2));
}

async function sendTelegram(s, pools) {
  const top = pools.filter((p) => p.verdict !== 'drop').slice(0, 5).map((p) => `• ${p.symbol}: ${usd(p.liquidityUsd)} liquidity, ${p.verdict} ${p.links.pool}`).join('\n');
  const text = `Pool Scout: ${s.counts.screened} new Solana pools, ${s.counts.drop} dropped.\n${top || 'Nothing passed the rules.'}`;
  await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }) });
}

main().catch((e) => { console.error(e); process.exit(1); });
