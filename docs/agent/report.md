# Pool Scout – Agent report

Maintained by the hourly optimisation agent. Numbers come straight from `docs/tracked.json`, `docs/latest.json` and the GitHub Actions log.

_As of: 2026-12-13 01:11 UTC (run data) · written 2026-12-13 01:40 UTC_

## Operations
| Metric | Value |
| --- | --- |
| Scheduled runs | 15 runs failed between 11 Dec 22:24 and 13 Dec 00:26 UTC: a date-dependent offline test (fixed in #11). Runs are green again from 13 Dec 01:11 UTC |
| Effect of the outage | no re-checks for 28 h, so 130 of 162 due v3 calls have no measurement inside their 24 h ± 2 h window (MISSING) |
| Call files | one per run in `docs/calls/`, signed off-chain with the run's key. On-chain anchoring is currently skipped (`status.onchain = "skipped"`); no devnet transaction is claimed. |

## 24 h labels (label policy v2.1-24h, endpoint: liquidity or price collapse)
"Positive" = the scout warned (verdict `watch` or `drop`). TP = warned and collapsed, FP = warned and held, FN = passed and collapsed, TN = passed and held.

| Rule version | Due | Labeled | Missing | Pending | TP | FP | TN | FN | Precision | Recall | FPR | F1 | Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | 40 | 40 | 0 | 0 | 4 | 26 | 10 | 0 | 0.13 | 1.00 | 0.72 | 0.24 | 1.00 |
| v2 | 14 | 14 | 0 | 0 | 0 | 8 | 2 | 4 | 0.00 | 0.00 | 0.80 | 0.00 | 1.00 |
| v3 | 162 | 32 | 130 | 15 | 7 | 18 | 2 | 5 | 0.28 | 0.58 | 0.90 | 0.38 | 0.20 |

Coverage = labeled / due, without pending. NA = denominator 0. Independent recount from `docs/tracked.json` matches `docs/latest.json` for all three versions.

## By source and verdict (all versions, resolved labels)
| Source | Verdict | Labeled | Collapsed |
| --- | --- | --- | --- |
| new | warned | 61 | 11 |
| new | passed | 2 | 1 |
| trending | warned | 1 | 0 |
| trending | passed | 9 | 0 |
| fresh-active (megafilter) | warned | 1 | 0 |
| fresh-active (megafilter) | passed | 12 | 8 |

Passed megafilter pools collapsed in 8 of 12 cases, warned `new` pools in 11 of 61. All 12 megafilter calls come from one 2-hour window (10 Dec 18:43–20:44 UTC), and their start liquidity ranged from 13 k to 167 k USD, so thin liquidity does not explain it.

**Label caveat:** 5 of the 20 collapses are liquidity-only drops to about zero while the price stayed flat or rose (PAT, ZETA, DAC, bob, SHRINCS). That pattern fits a pool migration (liquidity moved to a new pool) better than a rug pull. Three of the eight megafilter collapses are of this kind; without them, 5 of 12 passed megafilter pools still collapsed. The label policy is unchanged; this is noted so readers can judge the numbers.

Reading: the samples are small and v3 coverage is low because of the outage. Rules stay unchanged until the competition ends; candidates are tracked in shadow mode in `docs/agent/experiments.tsv`.
