# Pool Scout

An agent that screens the newest Solana pools every four hours and publishes a short risk brief in which every figure links to the data behind it.

**Live brief:** https://kulturika.github.io/solana-pool-scout/

Built for the Long Tail hackathon (Coingecko API x Superteam), AI Agents track.

## What it does

1. Pulls the newest Solana pools from the Coingecko onchain API (`/networks/solana/new_pools`).
2. For each token, reads the mint account **directly on Solana** (`getAccountInfo`, `getTokenLargestAccounts`) to check mint authority, freeze authority and top-10 holder concentration.
3. With a Coingecko key, adds the GeckoTerminal trust score from `/networks/solana/tokens/{address}/info`.
4. Applies simple, transparent rules and sorts pools into **passes**, **watch** and **drop**, with one sourced reason per flag.
5. Publishes `docs/index.html` (GitHub Pages), `docs/latest.json`, a Markdown brief per run and a run history. Optional Telegram post.

No number is invented: each one comes from a Coingecko or Solana RPC response and links to a page where anyone can check it.

## Run it locally

Requires Node 20 or newer. No dependencies.

```bash
node scout.mjs                          # public Coingecko endpoints, no key
COINGECKO_API_KEY=your_key node scout.mjs  # adds trust scores (Analyst/Pro key)
COINGECKO_PLAN=demo COINGECKO_API_KEY=your_demo_key node scout.mjs
```

Options (environment variables): `MAX_POOLS` (20), `MIN_LIQUIDITY_USD` (5000), `MAX_TOP10_PCT` (50), `MIN_AGE_MINUTES` (30), `SOLANA_RPC_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.

## Run it 24/7

The GitHub Actions workflow in `.github/workflows/scout.yml` runs every four hours and commits the new brief. Add `COINGECKO_API_KEY` as a repository secret; API keys are never committed.

## Rules

| Flag | Level | Source |
| --- | --- | --- |
| Mint authority still live | high | Solana mint account |
| Freeze authority set | high | Solana mint account |
| No sells in the last hour despite buys | high | Coingecko pool transactions |
| Liquidity below threshold | medium | Coingecko pool reserve |
| Top 10 accounts above threshold | medium | Solana largest token accounts |
| Low GeckoTerminal trust score | medium | Coingecko token info |
| Pool younger than 30 minutes | low | Coingecko pool creation time |

Any high flag drops the pool; medium flags put it on the watch list.

## Limits

Launchpad bonding-curve accounts can make holder concentration look high. A pass is not a recommendation. Not financial advice.
