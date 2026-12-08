# Phase 4E — Load Testing, Scalability & Final Performance Report

- **Date:** 2026-12-07
- **Branch:** `main`
- **Reproducible Harness:** `backend/scripts/runPhase4eLoadTest.js`
- **Isolated Target:** MongoDB `barabari_phase4e_loadtest` (dropped after run) + Express server on port `5001` (live backend on port `5000` and live DB `test` untouched)

## 1. Environment & Synthetic Datasets
- **Providers:** Gemini and Figma mocked at service boundary (`0` external API quota consumed).
- **Indexes:** Production-equivalent indexes synced (`User`, `Rubric`, `Assignment`, `Submission`, `Evaluation`, `ReevaluationRequest`, `BatchEvaluation`, `BatchJob`, `ProcessingLease` + Phase 4C compound indexes).
- **Datasets Seeded & Verified:**
  - `n100`: `53` users, `100` submissions, `80` evaluations, `10` appeals, `3` batches (`188,083` data bytes, `4,112 ms` seed)
  - `n500`: `253` users, `500` submissions, `400` evaluations, `40` appeals, `3` batches (`880,359` data bytes, `9,025 ms` seed)
  - `n1000`: `503` users, `1,000` submissions, `800` evaluations, `40` appeals, `3` batches (`1,731,885` data bytes, `9,499 ms` seed)

## 2. Authenticated API Load Results (`n=1000`, Capacity Mode `rateLimitMax=100000` + Default Limiter Burst)
Mix of student (`20` tokens) and facilitator (`3` tokens) requests across `/api/submissions/student/mine`, `/api/batches`, `/api/evaluations/:id`, `/api/assignments`, `/api/batches/:id/progress`, `/api/re-evaluations`, `/api/submissions/:id`, and intentional `403` role checks:

| Concurrency | Requests | RPS | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | 200 / 403 / 429 | 5xx Errors | Event Loop p95 / Max (ms) | RSS (MB) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 | 100 | 16.4 | 381.29 | 1283.46 | 1759.27 | 1858.45 | 80 / 20 / 0 | 0% | 30.67 / 201.06 | 170.1 |
| 25 | 100 | 22.6 | 1039.68 | 1919.21 | 2043.98 | 2588.95 | 80 / 20 / 0 | 0% | 67.63 / 120.00 | 193.5 |
| 50 | 200 | 20.6 | 1993.14 | 3016.61 | 3305.26 | 4422.19 | 160 / 40 / 0 | 0% | 88.54 / 160.04 | 220.9 |
| 100 | 400 | 23.9 | 3675.58 | 5158.81 | 5792.14 | 11373.37 | 320 / 80 / 0 | 0% | 125.76 / 310.90 | 225.9 |
| **25 (Prod Limit `100/15m`)** | 140 | 85.3 | 191.66 | 880.74 | 1052.17 | 1269.87 | 100 / 0 / 40 | 0% | 39.39 / 65.96 | 225.6 |

## 3. Paginated Query Plans (`n=1000`, with Deployed Phase 4C+4D Indexes)
| Query | Collection | Docs Examined | Keys Examined | Returned | Exec (ms) | Blocking Sort |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `submissions_by_asg_status_paginated` (`{ submittedAt: -1, _id: -1 }`, skip 20) | `submissions` | 200 | 200 | 20 | 1 | Yes (in-memory tie-break over indexed match) |
| `submissions_by_student_paginated` (`{ submittedAt: -1, _id: -1 }`) | `submissions` | 2 | 2 | 2 | 0 | Yes (2 docs) |
| `evaluations_by_asg_status_paginated` (`{ updatedAt: -1 }`) | `evaluations` | 20 | 20 | 20 | 0 | No |
| `batches_by_fac_mode_status` (`{ createdAt: -1 }`) | `batchevaluations` | 0 | 0 | 0 | 0 | No |
| `reevals_by_asg_createdAt` (`{ createdAt: -1 }`) | `reevaluationrequests` | 13 | 13 | 13 | 0 | No |
| `batchjobs_claim_fifo` (`{ queuedAt: 1, _id: 1 }`) | `batchjobs` | 0 | 0 | 0 | 0 | Yes (0 docs) |

## 4. Confirmed Bottleneck & Targeted Fix (`scheduleBatchJobs`)
- **Confirmed Bottleneck:** `scheduleBatchJobs` in `backend/controllers/batchController.js` previously looped sequentially over items calling `await BatchJob.findOneAndUpdate(...)` (`O(N)` WAN roundtrips: `5,715 ms` for `100` items in Phase 4D, projecting `~28–125s` at `500` items).
- **Targeted Fix:** Replaced sequential per-item upserts with single-roundtrip `BatchJob.bulkWrite(bulkOps, { ordered: false })` and parallelized `Submission.findById` + `Assignment.findById` in `batchItemProcessor.js` (`Promise.all`).
- **Measured Improvement:** `100`-item scheduling dropped from **`5,715 ms` -> `800 ms`** (**7.1× faster**); `500`-item scheduling completed in **`2,085 ms`**.

## 5. Worker Scalability Matrix (Mocked Providers, `8ms` AI Stub)
| Size | Concurrency | Bounded | Schedule (ms) | First Claim (ms) | Total (ms) | Throughput (items/s) | Completed / Failed | Dup Calls | Progress Size (B) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 10 | 1 | No | 564 | 541 | 12,267 | 0.82 | 10 / 0 | 0 | 3,840 |
| 10 | 2 | No | 534 | 514 | 6,270 | 1.59 | 10 / 0 | 0 | 3,840 |
| 10 | 3 | No | 544 | 528 | 4,766 | 2.10 | 10 / 0 | 0 | 3,840 |
| 50 | 1 | No | 673 | 525 | 62,903 | 0.79 | 50 / 0 | 0 | 17,680 |
| 50 | 2 | No | 663 | 508 | 29,987 | 1.67 | 50 / 0 | 0 | 17,680 |
| 50 | 3 | No | 664 | 491 | 20,269 | 2.47 | 50 / 0 | 0 | 17,680 |
| 100 | 3 | No | 800 | 544 | 40,738 | 2.45 | 100 / 0 | 0 | 34,982 |
| 500 | 3 | Yes (60s cap) | 2,085 | 646 | 60,216 | 2.39 | 144 / 0 (356 rem) | 0 | 155,945 |

*Note: Mocked-provider throughput reflects MongoDB Atlas transaction/lease overhead (~200–350ms WAN RTT per step), not live Gemini/Figma API quota or latency.*

## 6. Compression, Memory, Provider Failures & Crash Recovery
- **Compression (`/api/batches`):** `72,673 B` -> `3,884 B` gzip (**94.7% reduction**), `Vary: Accept-Encoding`, small responses (`<1024 B`) bypassed, `/api/auth/me` excluded.
- **Memory & Cache:** Post-run `heapUsed: 76.2–83.5 MB` (stabilized after GC from `209 MB` peak during 100-concurrency burst), `figmaEvidenceCache`: `0` leaked entries (`50 / 25 MB` cap).
- **Provider Stress:** HTTP `429` (`retryEligible: true`, `deferMs: 1000`), Daily Quota (`retryEligible: false`, `daily_quota`), HTTP `504` (`retryEligible: true`), Invalid Key `401` (`retryEligible: false`, credentials redacted).
- **Multi-Worker Pause/Resume:** `6/6` completed across `w1` & `w2`, `0` duplicate AI calls.

## 7. Final Deployment Status & Explicit Limitations
- **Live Activation Status:** Live backend restarted on port `5000` with Phase 4E code (`BatchJob.bulkWrite` idempotent scheduling, parallel item lookup, `BATCH_WORKER_ENABLED=true`, `BATCH_WORKER_CONCURRENCY=1`, required `batchjobs` indexes verified). Zero live academic records, approved grades, appeals, caches, or cooldowns were modified.
- **Unmet API Latency Targets:** Measured read API p95 latencies (`1,283.46 ms` at 10 concurrency to `5,158.81 ms` at 100 concurrency) did **not** meet the `<= 500 ms` target under remote MongoDB Atlas WAN RTT.
- **Dashboard Latency:** Dashboard-specific endpoint latency was not independently established as a standalone SLA benchmark.
- **500-Item Batch Run:** The `500`-item batch test was a bounded partial run (`144 / 500` completed within the `60 s` time cap, `356` remaining queued) rather than a full `500`-item completion.
- **Mocked-Provider Throughput:** All worker throughput metrics (`0.79–2.47 items/s`) used an `8 ms` mocked AI stub and reflect MongoDB Atlas lease/transaction overhead, **not** actual Gemini or Figma throughput.
- **Pending Validations:** Live Chrome browser acceptance verification and independent human-labelled AI accuracy validation remain pending (`NOT_MEASURED`).
- **Topology Note:** Co-locating application compute in the same cloud region as MongoDB Atlas is a proposed optimization to reduce WAN RTT, **not** an empirically verified result in this environment.
