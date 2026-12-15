# Pool Scout – Agent report

Maintained by the hourly optimisation agent. Numbers come straight from `docs/tracked.json`, `docs/latest.json` and the GitHub Actions log.

_As of: 2026-12-15 05:19 UTC (run data) · written 2026-12-15 07:00 UTC_

## Operations
| Metric | Value |
| --- | --- |
| Scheduled runs | 56 of 56 runs green since 13 Dec 01:11 UTC, longest gap 2 h 7 min. Before that, 15 runs failed between 11 Dec 22:24 and 13 Dec 00:26 UTC because of a date-dependent offline test (fixed in #11) |
| Effect of the outage | no re-checks for 28 h, so 130 v3 calls from that period have no measurement inside their 24 h ± 2 h window (MISSING). Another 28 v3 calls are MISSING because the pool was not returned in its window |
| Call files | one per run in `docs/calls/`, signed off-chain with the run's key. On-chain anchoring is currently skipped (`status.onchain = "skipped"`); no devnet transaction is claimed. |

## 24 h labels (label policy v2.1-24h, endpoint: liquidity or price collapse)
"Positive" = the scout warned (verdict `watch` or `drop`). TP = warned and collapsed, FP = warned and held, FN = passed and collapsed, TN = passed and held.

| Rule version | Due | Labeled | Missing | Pending | TP | FP | TN | FN | Precision | Recall | FPR | F1 | Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | 40 | 40 | 0 | 0 | 4 | 26 | 10 | 0 | 0.13 | 1.00 | 0.72 | 0.24 | 1.00 |
| v2 | 14 | 14 | 0 | 0 | 0 | 8 | 2 | 4 | 0.00 | 0.00 | 0.80 | 0.00 | 1.00 |
| v3 | 459 | 301 | 158 | 232 | 91 | 156 | 18 | 36 | 0.37 | 0.72 | 0.90 | 0.49 | 0.66 |

Coverage = labeled / due, without pending. NA = denominator 0. Independent recount from `docs/tracked.json` matches `docs/latest.json` for all three versions.

## By source and verdict (all versions, resolved labels)
| Source | Verdict | Labeled | Collapsed |
| --- | --- | --- | --- |
| new | warned | 240 | 60 |
| new | passed | 5 | 4 |
| trending | warned | 2 | 0 |
| trending | passed | 11 | 0 |
| fresh-active (megafilter) | warned | 43 | 35 |
| fresh-active (megafilter) | passed | 54 | 36 |

Megafilter pools collapse often whatever the verdict: 36 of 54 passed and 35 of 43 warned. Warned `new` pools collapsed in 60 of 240 cases. The passed megafilter result holds on three separate days: 8 of 12 on 10 Dec, 24 of 37 on 13 Dec and 4 of 5 on 14 Dec.

**Label caveat:** 36 of the 135 collapses are liquidity-only drops to about zero while the price stayed flat or rose. That pattern fits a pool migration (liquidity moved to a new pool) better than a rug pull. Four of the 36 passed megafilter collapses are of this kind; without them, 32 of 54 passed megafilter pools still collapsed. The label policy is unchanged; this is noted so readers can judge the numbers.

Reading: v3 now has 301 labels (coverage 0.66). Warnings catch 72 % of collapses but also fire on most pools that held (FPR 0.90). Rules stay unchanged until the competition ends; candidates are tracked in shadow mode in `docs/agent/experiments.tsv`.
