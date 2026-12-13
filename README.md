# Pool Scout

**The agent that proves its own track record.**

Thousands of new Solana pools launch every day, and many are traps: the mint can still print tokens, holders can be frozen, liquidity is pulled, or nobody can sell. Pool Scout screens the newest and trending pools every hour with Coingecko onchain data, verifies each token directly on Solana mainnet and sorts it into pass, watch or drop with a sourced reason. Then it checks back 24 hours later and publishes how its own calls held up, and because every call is hashed and signed before its outcome exists, anyone can verify that the record was not edited afterwards.

What goes beyond a new-pool scanner: (1) a **24 h self-check**, every call is re-measured and scored, with precision and recall published; (2) a **Coingecko vs. Solana cross-check** of mint and freeze authority, where the chain wins; (3) **pre-registered, signed calls**, so the record cannot be tuned afterwards.

**Live track record** (current decision policy, 24 h labels, updated every hour):

![Live track record](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fkulturika.github.io%2Fsolana-pool-scout%2Flatest.json&query=%24.trackRecord.headline.text&label=track%20record&color=1f4d2e&cacheSeconds=3600)

Until each group (warned and passed) has 10 labeled calls, it says "not enough data yet" with the current n instead of a rate.

**Live brief:** https://kulturika.github.io/solana-pool-scout/ · **Demo video:** https://youtu.be/k-IuE2OpvBw

Built for the Long Tail hackathon (Coingecko API x Superteam), AI Agents track. Everything in this repository was built from 1 December 2026.

![Live brief: this run's pools with verdicts, on-chain checks and sourced reasons](docs/screenshots/brief.png)

## Verify it yourself

```bash
npm run verify
```

This checks, without any account or key:

- the calls file of the latest run still hashes to the registered SHA-256, so the calls were not changed afterwards;
- the memo naming that hash carries a valid **ed25519 signature from the agent's Solana key** (`GM9Zv5LXgsf2izRFBoD2aM8NMxPjC4MZX4ZZ9asNLD2T`), and the signature was printed in the GitHub Actions log, which carries GitHub's timestamp;
- if the run has one, the devnet memo transaction holds the same hash.

Each check prints a status: `HASH_MATCH`, `SIGNATURE_VALID` (memo exactly as expected for that run, signed by the fixed agent key above), `UNSIGNED`, `ONCHAIN_CONFIRMED`, `UNKNOWN` (devnet RPC unreachable) or `FAILED`. Only hash plus valid signature prints `VERIFIED` (exit code 0); a failed check exits 2, an incomplete one 3.

The authority and holder data behind each verdict come live from **Solana mainnet** (`getAccountInfo`, `getTokenLargestAccounts`); each table cell links to the account on Solscan.

What is still missing, stated openly: the **devnet anchor**. The agent's key holds no devnet SOL because the public devnet faucets refused this new account, so runs are currently signed and CI-timestamped but not yet written on-chain. As soon as the key is funded, every run also writes its memo to devnet with no code change, and the page counts on-chain and signed-only proofs separately.

## Who it is for

Solana traders and community moderators who see dozens of new pools a day and need a fast, honest first filter: is the mint still printable, can holders be frozen, is liquidity real, does anyone manage to sell? Pool Scout answers those questions on its own, around the clock, and shows its evidence. Because it also publishes how its past calls turned out, a reader can judge how far to trust it.

## How it works

```
GitHub Actions (every hour)
   │
   ├─ 1 Discover ── Coingecko onchain API: new_pools + megafilter (fresh, active) + trending_pools
   ├─ 2 Enrich ──── Coingecko token info: trust score, holders, security fields
   ├─ 3 Verify ──── Solana mainnet RPC: mint account, largest token accounts
   ├─ 4 Cross-check Coingecko security data vs. the chain (the chain wins)
   ├─ 5 Judge ───── fixed public rules → passes / watch / drop, one sourced reason per flag
   ├─ 6 Commit ──── hash of this run's calls, signed with the agent's Solana key (+ devnet memo when funded)
   ├─ 7 Check back  Coingecko pools/multi: re-check every earlier call, count collapses per verdict
   └─ 8 Publish ─── docs/index.html (GitHub Pages), latest.json, Markdown brief, history, optional Telegram
```

The agent is deterministic on purpose: no language model sits in the loop, so it cannot invent a number, and anyone can re-run a call and get the same verdict.

## How Coingecko API is used

Coingecko's onchain API is the agent's eyes: it finds the pools, supplies the market data and security data behind every verdict, and lets the agent grade its own past calls.

| Endpoint | What the agent takes from it |
| --- | --- |
| `GET /onchain/networks/solana/new_pools?include=base_token,dex` | The newest Solana pools, with token and DEX in the same call |
| `GET /onchain/networks/solana/trending_pools?include=base_token,dex` | Pools people are actually trading right now |
| `GET /onchain/pools/megafilter?networks=solana&pool_created_hour_max=24&reserve_in_usd_min=…&tx_count_min=50` | With an Analyst/Pro key: fresh pools (under 24 h) that already have real liquidity and trading, sorted by 1 h trend |
| `GET /onchain/networks/solana/tokens/{address}/info` | GeckoTerminal trust score, holder count and top-10 share, `mint_authority`, `freeze_authority`, `is_honeypot`, developer holding, launchpad status |
| `GET /onchain/networks/solana/pools/{address}/trades` | For fresh pools, up to 300 recent trades: did any wallet manage to sell, how many distinct sellers, is the developer wallet dumping |
| `GET /onchain/networks/solana/pools/multi/{addresses}` | Liquidity and price of up to 30 earlier calls per request, for the track record |

About 35–40 calls per run, 24 runs a day: about 1,000 calls a day, inside the Analyst plan (the Demo plan allows 10,000 a month, so set RUN_EVERY_HOURS and the cron to 2 there). Data is credited as "Data by CoinGecko API" on the page, in every brief and in the Telegram post.

## How Solana is used

For every token the agent reads Solana mainnet directly over JSON-RPC:

- `getAccountInfo` (jsonParsed) on the mint: is the **mint authority** still live, is a **freeze authority** set, which token program owns it.
- `getTokenLargestAccounts`: share of supply held by the 10 largest accounts. Public RPCs often refuse this call; the agent retries and then falls back to Coingecko's holder distribution, and labels which source it used.

- **Pre-registration with the agent's Solana key:** every run writes its calls to its own file `docs/calls/<UTC second>Z-r<run id>-<attempt>.json` (an existing file is never overwritten with other bytes), hashes the file (SHA-256) and signs the hash with the agent's own Solana (ed25519) key before any outcome is known. The signature is printed in the GitHub Actions log, which carries GitHub's timestamp. When the key holds devnet SOL, the same memo also goes into a Memo program transaction on Solana devnet; it counts as on-chain proof only once confirmed without error (status `SUBMITTED`, `CONFIRMED` or `FINALIZED` is stored). The page counts on-chain and signed-only proofs separately. The memo names the decision policy (`pool-scout policy:v3 …`). `npm run verify` checks the hash, the signature and, if present, the on-chain memo. Signing and transaction building use `node:crypto` alone (no SDK) in [`preregister.mjs`](preregister.mjs); the transaction bytes match `@solana/web3.js` serialization exactly.

The on-chain result is compared with Coingecko's security fields. Matches and mismatches are shown per pool ("Coingecko ↔ Solana"), and the verdict always uses the on-chain value.

## Track record: how the calls held up

Each pool the agent judges is stored in `docs/tracked.json` with its verdict, liquidity and price at the time of the call. Every call gets **exactly one outcome label**: of the re-checks inside 24 h ± 2 h after the call, the one closest to 24 h counts (on a tie the earlier one), and only once the window is over is that label frozen (label policy `v2.1-24h`). Under `v2.1-24h` each endpoint needs a valid baseline (> 0) and a valid measurement, otherwise that endpoint is MISSING: a call counts as collapsed if at least one valid endpoint collapsed, as held only if both endpoints are valid and neither collapsed, and as MISSING otherwise. Calls made before decision policy v3 keep label policy `v2-24h`. Liquidity collapse (liquidity down more than 80%) and price collapse (price down more than 90%) are counted separately. A pool Coingecko cannot return inside its window is **MISSING** and counts neither as a hit nor as a miss. The page shows, per verdict, the denominator, the coverage and the collapse rate (NA while nothing is labeled, never a fake 0%). Re-checks between 2 h and 22 h are shown only as an early look. Across all labeled calls the page also reports precision, recall, F1 and false-positive rate of "flagged" (watch or drop) against "collapsed", with coverage = labeled / due (calls not yet due stay out of the denominator) and NA wherever a value is undefined ([`metrics.mjs`](metrics.mjs)). Metrics are computed per **decision policy** (v1: original rules; v2 from 10 Dec 18:43 UTC: trades check and megafilter; v3: a pool whose on-chain mint check failed cannot pass and goes to watch with the flag "Security data incomplete"), so a rule change never mixes old and new calls; per endpoint (liquidity, price) there is a separate matrix. F1 is 2·TP / (2·TP + FP + FN). Each call also stores its data quality (mint check, token info, trades) apart from the verdict. The page also shows, as display only, the base rate (collapse rate of all labeled calls), the warned/passed split per source (new, fresh-active, trending) and, per warning reason, how many labeled calls carried it and how many of those collapsed. If the rules work, pools the agent dropped or put on watch collapse far more often than pools that passed.

Because each call was hashed and signed before its outcome existed, any later edit to this table is detectable: anyone can check a run with

```bash
npm run verify                                   # the latest run
node verify.mjs <a saved latest.json>              # any earlier run (git history keeps every one)
```

![Track record table on the live page](docs/screenshots/track-record.png)

## Rules

| Flag | Level | Source |
| --- | --- | --- |
| Mint authority still live | high | Solana mint account |
| Freeze authority set | high | Solana mint account |
| Coingecko marks the token as a honeypot | high | Coingecko token info |
| Not one sell among the last trades despite 10+ buys (fallback: no sells in 1 h despite 5+ buys) | high | Coingecko pool trades |
| Liquidity below $5,000 or not reported | medium | Coingecko pool reserve |
| Top 10 accounts hold more than 50% | medium | Solana largest accounts (Coingecko fallback) |
| Developer wallet holds more than 20% | medium | Coingecko token info |
| Developer wallet made more than half of recent sell volume | medium | Coingecko trades + token info |
| GeckoTerminal trust score below 30 | medium | Coingecko token info |
| Pool younger than 30 minutes | low | Coingecko pool creation time |
| Coingecko and Solana disagree on an authority | info | both |

Any high flag drops the pool; medium flags (score ≥ 2) put it on the watch list. Tokens that Coingecko lists as coins (for example stablecoins or tokenized stocks) keep their mint and freeze authorities by design, so for them a live authority is a medium flag with that context instead of an automatic drop. All thresholds can be changed with environment variables.

## Run it yourself

Requires Node 20.6 or newer. No dependencies to install.

```bash
git clone https://github.com/Kulturika/solana-pool-scout && cd solana-pool-scout
npm test                    # offline end-to-end test on recorded API responses, no key needed
cp .env.example .env        # add a free Coingecko Demo key, COINGECKO_PLAN=demo
npm start                   # one live run: writes docs/index.html, docs/latest.json, docs/briefs/*.md
```

Open `docs/index.html` in a browser to see the brief. Settings are listed in [`.env.example`](.env.example).

## Run it 24/7

The workflow in `.github/workflows/scout.yml` runs twice an hour on GitHub Actions (minutes 17 and 47) (GitHub often delays scheduled runs, so hourly keeps every call's 22–26 h label window covered): it runs the offline test, runs the agent and commits the new brief, which GitHub Pages publishes. In a fork, add `COINGECKO_API_KEY` as a repository secret and `COINGECKO_PLAN` as a variable. Optional secrets: `SOLANA_RPC_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `SOLANA_DEVNET_SECRET` (a devnet keypair as a JSON byte array, funded with free devnet SOL from faucet.solana.com) for the on-chain pre-registration. Without it the agent still publishes the calls file and its hash, unsigned. API keys are never committed.

## Files

| Path | Content |
| --- | --- |
| `scout.mjs` | The agent (single file, no dependencies) |
| `metrics.mjs` | Precision, recall, F1, false-positive rate and coverage for the track record |
| `preregister.mjs`, `verify.mjs` | Devnet pre-registration of each run's calls, and its verifier |
| `docs/calls/` | The exact calls of each run, as hashed on-chain |
| `test/run.mjs`, `test/fixtures/` | Offline end-to-end test with recorded Coingecko and Solana responses |
| `docs/index.html` | Live brief (GitHub Pages) |
| `docs/latest.json` | Raw data of the latest run, including every flag and its source |
| `docs/tracked.json` | Track record state: every call and its latest re-check |
| `docs/briefs/` | One Markdown brief per run |
| `docs/history.json` | Counts per run |

## Limits

Launchpad bonding-curve accounts can make holder concentration look high; the agent says so when Coingecko reports the token is still on its curve. The track record starts with the first run of this version and grows with every run. A pass is not a recommendation. Not financial advice.

Powered by [CoinGecko](https://www.coingecko.com/en/api). Data by CoinGecko API.
