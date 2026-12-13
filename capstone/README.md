# Capstone

Bonod is an Arabic/English contract review assistant. The walkthrough follows a user from localized contract ingestion to cited contract Q&A, including a follow-up question. Reviewed Clause Library recommendations are an additional review workflow.

- [Architecture document (PDF)](architecture-document.pdf)
- [Walkthrough slides (PDF)](walkthrough-slides.pdf)
- [PoC walkthrough video (3:18, extractive mode)](bonod-walkthrough.mp4)

## A. Framing and governance

Reduce manual contract review time while keeping client documents confidential and answers traceable to their source. Measure review time against a lawyer-led baseline and track the share of answers with material errors. The proposed priority order is:

1. **Confidentiality and isolation.** Keep processing in-country, enforce tenant and contract authorization, and require zero cross-tenant disclosures in release tests.
2. **Grounding.** Require resolvable clause/page citations, correct abstention, and reviewed library sources for any proposed alternatives.
3. **Availability.** Preserve useful responses during search and model outages through the documented fallback paths.
4. **Latency and cost.** Budget each synchronous hop and track serving cost per answered request and ingestion cost per document.

The [Governance Pack](../docs/01-governance-pack.md) records five principles, pilot targets and the ARB checklist. The [hosting ADR](../adr/0001-llm-hosting.md), [OCR ADR](../adr/0002-ocr-provider.md) and [search ADR](../adr/0003-search-layer.md) record the decisions. Open evidence includes the OCR accuracy spike and approval of hosting location, lawful basis and retention policy.

## B. Architecture views

| View | Architecture to show | Working reference |
| --- | --- | --- |
| C1 Context | A contract reviewer uses Bonod to upload contracts and ask questions. Contract processing stays inside the in-country boundary. | [Draw.io](../diagrams/src/c1-system-context.drawio) · [PNG](../diagrams/c1-system-context.png) |
| C2 Service Deployment | Async Ingestion Service, synchronous RAG Service, shared Embedding Service, private stores, and self-hosted LLMs behind the LLM Gateway. | [Draw.io](../diagrams/src/05-deployment-view.drawio) · [PNG](../diagrams/05-deployment-view.png) |
| C3 Dual-Path | Offline: upload validation, extraction/local OCR, clause chunking, content scan, embedding and indexing. Online: authenticate and authorize, read context, rewrite, retrieve and rerank, generate, verify and return citations. | [Draw.io](../diagrams/src/c3-dual-path-flow.drawio) · [PNG](../diagrams/c3-dual-path-flow.png) |

Day 1 uses one queue, one LLM adapter with retry, and a sliding history window. The recorded [recommendation sequence](../diagrams/src/02-usecase-flow.drawio) precomputes reviewed alternatives and reads them separately from live Q&A.

## C. Data, context and capacity

Key indexed clauses by tenant, contract, version and clause identity, with page and content hash for traceability. Reprocessing writes a complete replacement before switching the active version. Retrieval filters by the active contract version. Re-index before switching the alias for a new embedding model. Deletion removes the original, chunks, embeddings and associated conversation data and prevents reads as soon as the contract is marked deleted.

The [Session 5 notes](../docs/05-deployment-and-context.md) describe PostgreSQL conversation history, hybrid compaction, fallback routing and the Fanar BF8 VRAM estimate. Use the following as a first allocation for a short Q&A answer. These are planning targets. Measure end-to-end P95 separately because adding hop budgets does not yield a measured P95.

| Online hop | Budget |
| --- | ---: |
| API gateway, authorization and history read | 150 ms |
| Intent gate, standalone-query rewrite and input safeguards | 300 ms |
| Query embedding | 100 ms |
| Hybrid retrieval and reranking | 250 ms |
| LLM generation | 2,650 ms |
| Output safeguards, persistence and network | 550 ms |
| **End-to-end planning target** | **4,000 ms** |

Size OCR workers from peak pages per second × measured CPU-seconds per page ÷ target utilization. Size model replicas from the measured concurrent requests per replica at the target latency, using a defined token cap. Estimate monthly cost from GPU, CPU, storage and operating hours, and divide by the corresponding monthly workload to report unit costs. Input volume, OCR throughput, GPU utilization and hosting rates still require measurement or quotes.

## D. Security, evaluation and feedback

| Threat | Control | Release evidence |
| --- | --- | --- |
| Cross-tenant access | Derive tenant from authenticated identity and check contract authorization before querying or reading history. | Cross-tenant and revoked-access integration cases have zero disclosures. |
| Unsafe upload or embedded instruction | Enforce upload limits and scan files. Treat retrieved contract text as untrusted data and flag suspicious chunks. | Upload rejection fixtures and model tests for injected instructions. |
| PII or prompt leakage | Minimize PII in inputs and outputs, restrict retrieval, redact telemetry and verify citations before returning the response. | Inspect redacted logs and evaluate adversarial outputs and citations. |
| Incorrect or fabricated answer | Ground answers in authorized clauses, verify returned references and abstain when evidence is insufficient. | Golden-set citation, grounding and abstention gates. |

The [demo evaluation](../poc/README.md) covers eight deterministic cases. For a model release, freeze a separate 30–50 question set with evidence spans, expected outcomes and coverage for Arabic scans, ambiguous follow-ups and unanswerable questions. Use a blinded judge with a fixed evidence-grounding rubric. Randomize candidate order in pairwise comparisons, calibrate against human labels and route disagreements to legal review.

Proposed pilot gates are zero tenant disclosures on the adversarial suite, at least 95% citation correctness and at least 90% correct abstention on labeled unanswerable cases. Record the dataset and system versions for each run. Online, monitor latency, fallback rate, OCR review rate, citation failures and abstentions by document type. Route user reports to authorized reviewers, capture adjudicated examples without exposing contract text in telemetry, and rerun the release suite before deploying changes.

## E. Agentic extension hooks

Expose a future read-only `get_contract_metadata(contract_id)` tool. Return `contract_id`, version and ingestion status after authorizing the contract against the caller's server-side identity and reviewer role. An unavailable or unauthorized contract produces the same generic response. Keep the LLM Gateway as the adapter boundary. Store workflow state with tenant, conversation, contract/version, proposed action and approval status. A proposed legal edit pauses for an authorized human reviewer. Record the reviewer, decision and timestamp in the audit trail.

## Submission status

The [local PoC](../poc/README.md) supports browser upload of PDFs and UTF-8 contracts, Arabic OCR for scanned pages, in-memory cosine vector search, and cited answers from local Qwen2.5-0.5B-Instruct. Citations link to the original PDF page. The narrated video documents the earlier extractive mode. All three architecture views have editable sources and PNG exports.
