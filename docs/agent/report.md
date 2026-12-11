# Pool Scout – Agent report

Maintained by the hourly optimisation agent. Numbers come straight from `docs/tracked.json`, `docs/latest.json` and the GitHub Actions log.

_As of: 2026-12-11 18:35 UTC (run data) · written 2026-12-11 19:05 UTC_

## Operations
| Metric | Value |
| --- | --- |
| Scheduled runs | all green in the last 24 h; GitHub starts the hourly cron roughly every 2 h |
| Pools in the track record | 206 |
| Call files | one per run in `docs/calls/`, signed off-chain with the run's key. On-chain anchoring is currently skipped (`status.onchain = "skipped"`); no devnet transaction is claimed. |

## First 24 h labels (label policy v2-24h, endpoint: liquidity or price collapse)
"Positive" = the scout warned (verdict `watch` or `drop`). A label is TP if a warned pool collapsed, FP if a warned pool did not, FN if a passed pool collapsed, TN if a passed pool did not.

| Rule version | Labeled | TP | FP | TN | FN | Precision | Recall | FPR | F1 | Coverage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | 20 | 1 | 10 | 9 | 0 | 0.09 | 1 | 0.53 | 0.17 | 1 |
| v2 | 0 | 0 | 0 | 0 | 0 | NA | NA | NA | NA | NA |
| v3 | 0 | 0 | 0 | 0 | 0 | NA | NA | NA | NA | NA |

Coverage = labeled / due, without pending. NA = denominator 0. Missing labels: 0.

Independent recount: the 2×2 table for v1 was recounted directly from `docs/tracked.json` (20 labels: TP 1, FP 10, TN 9, FN 0) and matches `docs/latest.json`.

Reading: n = 20 is very small. So far no passed pool collapsed (FN 0), and most warnings were cautious (FP 10). Rules stay unchanged until the competition ends; any change gets a new rule version. Current rules (v3) get their first labels from about 21:16 UTC on 11 Dec.
