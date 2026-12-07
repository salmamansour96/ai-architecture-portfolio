# Session 5: Service Deployment and Multi-Turn Context

**Use case:** Arabic Scanned-Document Q&A Bot for contracts (Session 4). Component names match the Session 4 diagram.

**Diagram:** `diagrams/src/05-deployment-view.drawio` (PNG: `diagrams/05-deployment-view.png`)

## Deployment view

- **Services:** Ingestion Service (async queue workers), Query (RAG) Service (sync), and a Shared Embedding Service that both call.
- **Data stores:** Object Storage (originals), Vector DB (Elasticsearch, BM25 + vectors), and a SQL Chatbot DB (PostgreSQL) holding conversation turns keyed by `conversation_id` and `tenant_id`.
- **LLM layer:** an LLM Gateway with provider adapters, a Primary LLM and a Secondary LLM (both self-hosted), and Health Checks + Alerts that trigger failover or the rule-based fallback.

## Four-perspective review

**Security**
- **PII:** contracts contain PII by nature (names, IDs, amounts), so hashing it before ingestion would make the questions unanswerable. We control it instead: PII types are tagged at ingestion, masked in logs and error reports, every query carries a server-side tenant filter, and chat turns are stored with `tenant_id` and deleted together with the contract.
- **In-country hosting:** every component, including both LLMs, runs on in-country infrastructure. No external provider appears in any path, so failover never goes to an outside API. Hosting location and the consent basis still need confirmation from someone with PDPL expertise.

**Performance**
- **Why split:** ingestion is bursty and heavy (OCR, parsing, bulk embedding), so it runs async on a queue and scales by worker count. Query is latency-sensitive and scales with concurrent users. Embedding is shared because both paths must use the same pinned model, and a separate service stops ingestion bursts from starving query-time embedding. Capacity is sized for query concurrency, not document volume (volume and SLA figures to be confirmed).
- **VRAM budget (Fanar-2-27B-Instruct, BF8):** Estimate **25.2 GiB** for the weight payload at one byte per parameter. The published checkpoint is BF16 and requires quantization for BF8 (FP8 E5M2) serving. The model has 10 full-attention layers and 52 sliding-attention layers, each with 16 KV heads of dimension 128. If the serving runtime supports a BF8 KV cache and honors the 1,024-token sliding window, the cache estimate is `2 x 16 x 128 x (10 x T + 52 x min(T, 1024))` bytes per request. `T` includes the prompt, history, 5-8 retrieved clauses, and generated answer. At an illustrative cap of 4,096 total tokens and eight concurrent requests, the cache uses **2.88 GiB**, for **28.1 GiB** including the weights. With BF8 weights and a BF16 KV cache, the same workload uses about **31.0 GiB**. Both totals exclude quantization metadata, tensors retained at higher precision, and inference runtime overhead. Measure peak VRAM under load to set the concurrency limit. [QCRI model configuration](https://huggingface.co/QCRI/Fanar-2-27B-Instruct/blob/main/config.json) · [Checkpoint files](https://huggingface.co/QCRI/Fanar-2-27B-Instruct/tree/main) · [Serving precision options](https://docs.vllm.ai/en/stable/configuration/engine_args/)

**Availability**
- **Vector DB down:** the Rule-based Fallback answers document questions with a canned reply and spends no tokens. Non-RAG intents (greetings, help, upload status, listing contracts) keep working, because the Intent Gate routes them without retrieval.
- **LLM down:** Health Checks + Alerts ping the LLM nodes and the Vector DB. After a few consecutive failures (the number to be tuned), the Gateway switches to the Secondary LLM, which is smaller but also self-hosted, and alerts on-call. If both are down, the system returns the retrieved clauses with citations, with no generation. Quality may drop, but confidentiality does not.

**Evolution**
- The Embedding Service exposes one narrow interface (embed texts with a given model version), so other AI apps can reuse it. The Query Service calls the LLM Gateway, never a provider, so swapping or adding a model means writing a new adapter without touching business logic. Changing the embedding model means building a new index and switching an alias.

## Multi-turn context engineering

- **Chat history: hybrid.** Keep the last 6 turns verbatim, and summarize older turns once the history passes 10 turns or about 3,000 tokens (starting values, to tune on the eval set). Short chats pay nothing for summarization, and long chats cannot overflow the context. Summaries can distort clause numbers, so structured state is kept outside the summary: `contract_id`, the user's party (A or B), and the clauses already discussed.
- **Query rewriting.** The RAG Service turns "and the penalty?" plus the history into a standalone query ("What is the late-payment penalty in contract X?") and embeds that, never the raw transcript. Compound questions ("termination and renewal terms") are split into sub-queries, retrieved separately, and merged.
- **Conflicts.** If turns contradict each other (the user says tenant, then landlord) or a reference is ambiguous (the contract or its amendment), the system asks a clarification question instead of guessing. Top-K + Rerank then scores the chunks against the standalone query with a cross-encoder.

## Bonus: Day 1 vs scale-up

- **LLM Gateway with multiple adapters:** Day 1 uses one adapter with retry. Add the second adapter after a measured primary outage breaks the availability target, or when a second model is needed.
- **Summarization:** Day 1 uses a sliding window only. Add summarization when logs show a meaningful share of sessions passing the turn threshold (the share to be set before measuring).
