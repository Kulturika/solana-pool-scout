# Pool Scout – Agent report

Maintained by the hourly optimisation agent. Numbers come straight from `docs/tracked.json`, `docs/latest.json` and the GitHub Actions log.

_As of: 2026-12-14 06:47 UTC (run data) · written 2026-12-14 07:00 UTC_

## Operations
| Metric | Value |
| --- | --- |
| Scheduled runs | 34 of 34 runs green since 13 Dec 01:11 UTC, longest gap 1 h 55 min. Before that, 15 runs failed between 11 Dec 22:24 and 13 Dec 00:26 UTC because of a date-dependent offline test (fixed in #11) |
| Effect of the outage | no re-checks for 28 h, so 130 v3 calls from that period have no measurement inside their 24 h ± 2 h window (MISSING) |
| Call files | one per run in `docs/calls/`, signed off-chain with the run's key. On-chain anchoring is currently skipped (`status.onchain = "skipped"`); no devnet transaction is claimed. |

## 24 h labels (label policy v2.1-24h, endpoint: liquidity or price collapse)
"Positive" = the scout warned (verdict `watch` or `drop`). TP = warned and collapsed, FP = warned and held, FN = passed and collapsed, TN = passed and held.

| Rule version | Due | Labeled | Missing | Pending | TP | FP | TN | FN | Precision | Recall | FPR | F1 | Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | 40 | 40 | 0 | 0 | 4 | 26 | 10 | 0 | 0.13 | 1.00 | 0.72 | 0.24 | 1.00 |
| v2 | 14 | 14 | 0 | 0 | 0 | 8 | 2 | 4 | 0.00 | 0.00 | 0.80 | 0.00 | 1.00 |
| v3 | 196 | 63 | 133 | 298 | 14 | 30 | 8 | 11 | 0.32 | 0.56 | 0.79 | 0.41 | 0.32 |

Coverage = labeled / due, without pending. NA = denominator 0. Independent recount from `docs/tracked.json` matches `docs/latest.json` for all three versions.

## By source and verdict (all versions, resolved labels)
| Source | Verdict | Labeled | Collapsed |
| --- | --- | --- | --- |
| new | warned | 78 | 17 |
| new | passed | 3 | 2 |
| trending | warned | 1 | 0 |
| trending | passed | 11 | 0 |
| fresh-active (megafilter) | warned | 3 | 1 |
| fresh-active (megafilter) | passed | 21 | 13 |

Passed megafilter pools collapsed in 13 of 21 cases, warned `new` pools in 17 of 78. The 21 passed megafilter calls come from two separate periods: 8 of 12 collapsed on 10 Dec (18:43–20:44 UTC) and 5 of 9 on 13 Dec (01:11–03:02 UTC). Start liquidity ranged from 13 k to 167 k USD, so thin liquidity does not explain it.

**Label caveat:** 9 of the 33 collapses are liquidity-only drops to about zero while the price stayed flat or rose (PAT, ZETA, DAC, bob, SHRINCS twice, CONCENTRIC, BTC, EROSION). That pattern fits a pool migration (liquidity moved to a new pool) better than a rug pull. Three of the thirteen megafilter collapses are of this kind (all on 10 Dec); without them, 10 of 21 passed megafilter pools still collapsed. The label policy is unchanged; this is noted so readers can judge the numbers.

Reading: the samples are still small and v3 coverage is low because of the outage. Rules stay unchanged until the competition ends; candidates are tracked in shadow mode in `docs/agent/experiments.tsv`.
