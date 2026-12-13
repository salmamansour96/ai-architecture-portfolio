# Session 2: Use-Case Flow View

**Use case:** risky-clause recommendation. A user opens a contract, and for each risky clause the system shows a safer alternative from the reviewed Clause Library, as a proposal for review with a lawyer disclaimer (P3, P4).

**Diagram:** `diagrams/src/02-usecase-flow.drawio` (PNG: `diagrams/02-usecase-flow.png`)

## Mapping to the high-level architecture

| High-level component | In this system |
|---|---|
| Channels + API Gateway | API Gateway (authN/authZ, `tenant_id` from token) |
| E-commerce service + operational DB | Contract Service + operational DB (ownership, status) |
| CDC > Kafka > Flink | Queue + Ingestion Worker |
| Airflow + CDP | Airflow batch jobs (recompute when the Clause Library changes) |
| Feature store + vector DB | Elasticsearch (BM25 + vectors + precomputed recommendations) |
| Recommendation engine | Risk scoring + Clause Library lookup |
| WhatsApp | Not used |

## Two paths

- **Background (B1-B9):** upload, ingestion, embedding and indexing, then risk scoring and library lookup for **both parties**, with top-K recommendations stored per clause and party. Airflow recomputes affected contracts when the library changes.
- **Real-time (R1-R7):** auth, ownership check on the operational DB, one read of precomputed recommendations from Elasticsearch, then the response with the disclaimer.

## Options compared

| | A: Precompute at ingestion | B: Real-time (search + rerank + LLM per open) |
|---|---|---|
| Latency | One read | Several chained steps, including an LLM call |
| Cost | GPU once per contract | GPU on every open |
| Load on operational DB | One light read (ownership) | Same, plus more queries |
| Freshness | Stale until recomputed | Always current |

**Decision: A.** It wins on latency, cost, and load on the operational DB. A contract does not change after upload, and scoring both parties in advance means we do not need the user's role at compute time. The trade-off is staleness when the Clause Library changes. The Airflow job covers that, and a real-time fallback (async, with a loading state) covers a miss or a stale entry.

## Over-engineering check

- **Not needed:** CDC > Kafka > Flink (an upload is an explicit event, so a queue is enough), CDP (no behavior profile), WhatsApp (at most an optional "contract ready" ping).
- **Missing from the high-level view:** Object Storage for original files, and local OCR, LLM and reranker serving.

## Latency budget (real-time path)

Assumed targets, to be measured. P95 target: 800 ms.

| Hop | Budget |
|---|---|
| Gateway + auth | 50 ms |
| Ownership check (operational DB) | 30 ms |
| Elasticsearch read | 100 ms |
| Assemble + disclaimer | 50 ms |
| Network + UI | 200 ms |
| **Total** | **430 ms** (370 ms headroom) |

## Shadow traffic and A/B rollout

Shadow the candidate recommendation pipeline on a subset of eligible contract opens. The current pipeline serves the user throughout the shadow run. Compare the current and candidate recommendation IDs, lawyer-reviewed risk labels, source validity and processing cost using the same contract version, party and approved Clause Library snapshot. Write candidate results to an isolated evaluation store inside the hosting boundary. Production recommendation records and user responses continue to come from the current pipeline.

**Eligibility and sampling.** Mirror only successful, authorized opens of contracts approved for evaluation, after the ownership check. Use a stable keyed hash of `tenant_id`, `contract_id` and experiment ID to assign contracts to nested sample bands. Repeated opens stay in the same band and share a deduplication key for the contract version, party, library snapshot and candidate version. Track actual coverage by contract language, scanned vs digital input, and party. Schedule an internal replay of approved fixtures for underrepresented groups. Use a bounded async queue and separate candidate capacity. On saturation, drop the shadow copy and record the drop without delaying the primary response.

| Phase | Share of eligible opens in the sample band | Evidence before increasing |
| --- | ---: | --- |
| Smoke | 1% | At least 24 hours and 100 unique contract versions. Verify authorization, approved source IDs and isolation of candidate outputs. |
| Compare | 5% | At least another 24 hours and 500 unique versions at this stage. Review paired disagreements with legal reviewers and check load across language and input groups. |
| Validation | 10% maximum | At least another 24 hours and 1,000 unique versions at this stage, plus the approved sample size for the planned decision metrics. Extend the window when volume or coverage is low. |

These percentages and sample floors are pilot starting points. Set the candidate jobs-per-second ceiling from a load test before enabling traffic. Measure assignment rate, accepted shadow jobs, drops and distinct versions separately so the configured percentage can be compared with actual coverage. Also track production recommendation P95 against the 800 ms target, candidate error rate, candidate work per sampled contract, and any recommendations missing an approved source or disclaimer.

**Stop and revert.** Set shadow sampling to 0% on any access leak or candidate recommendation with an unauthorized source. Pause expansion when production P95 exceeds 800 ms or candidate errors exceed 1% in two consecutive 15-minute windows with enough traffic to evaluate them. Disable sampling on sustained breaches or material quality regressions confirmed by human review. The current pipeline keeps serving. If a candidate is already exposed in a live experiment, switch its allocation to 0% and restore the last approved release configuration through the deployment workflow.

**Live A/B after shadow validation.** Use a separate experiment ID and keep assignment stable by tenant/contract. A proposed first live split is 95% current and 5% candidate. Size the experiment in advance using the baseline lawyer-acceptance rate, the minimum improvement worth detecting and the contract-level assignment unit. Compare lawyer acceptance and high-risk clause recall before expanding the candidate share. Shadow outputs provide safety and quality evidence. User behavior metrics require live exposure.
