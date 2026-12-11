# Pool Scout – Agent report

Maintained by the hourly optimisation agent. Numbers come straight from `docs/history.json`, `docs/tracked.json`, `docs/latest.json` and the GitHub Actions log.

_Last update: 2026-12-11 07:05 UTC_

| Metric | Value |
| --- | --- |
| Scheduled runs on `main` (last 20) | 14 green, 5 red, 1 running. The red runs are from 10 Dec (before the API key was set, plus one test timing flake fixed in PR #9). |
| Screening runs in `docs/history.json` | 15 |
| Pools in the track record | 132 (36 "passes", 95 "watch", 1 "drop"); 110 re-checked at least once |
| Calls under label policy v2.1-24h | 78, all still pending; first 24 h labels from about 21:16 UTC on 11 Dec |
| Labeled results (TP/FP/TN/FN) | none yet, so precision, recall, F1 and FPR are NA (denominator 0) |
| Call files | one per run in `docs/calls/`, signed off-chain with the run's key. On-chain anchoring is currently skipped (`status.onchain = "skipped"` in `docs/latest.json`); no devnet transaction is claimed. |

How to check: every number above can be recomputed from the files named in the first line. Metrics will be recomputed by this agent as soon as the first labels mature.
