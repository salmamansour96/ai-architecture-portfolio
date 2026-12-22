# Bonod contract Q&A demo

Run from the repository root with Node.js 18 or later. The demo uses synthetic Arabic contract clauses and local Qwen inference. Install [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) and obtain a [Qwen2.5-0.5B-Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF) checkpoint. The CPU walkthrough uses the 0.5B model class. The 1.5B model is also an option if more memory is available.

### Record the PDF upload demo on Windows

Set these paths to the installed executable and downloaded GGUF file. The CLI loads the model in a local child process for each generated reply.

```powershell
$env:BONOD_LLAMA_COMPLETION = 'C:\path\to\llama-completion.exe'
$env:BONOD_GGUF_MODEL = 'C:\path\to\qwen2.5-0.5b-instruct-q4_k_m.gguf'
node poc/web.mjs
```

1. Open **http://127.0.0.1:4173**, choose [the scanned Arabic lease](sample-scanned-lease.pdf), and click **Upload and index**. The status shows the three original pages, the pages processed with local OCR and the two indexed clauses.
2. Ask `ما غرامة التأخير؟` and then `إمتى بتتطبق؟` in the same page. The evidence gives 500 Egyptian pounds and seven days, both from clause 4, original page 2. Click its source link to open the uploaded PDF at that page. Ask `ما شروط التجديد؟` to verify clause 6 on original page 3.
3. Scroll to **Evaluate Bonod** and click **Run evaluation**. The results appear on the page. The same suite runs from PowerShell with `node poc/eval.mjs --pdf --llm`. This covers the digital and scanned PDFs, the eight Q&A scenarios and the three safeguards. The [digital lease](sample-digital-lease.pdf) exercises ingestion from selectable text without OCR.

To run the same flow in the terminal, use `node poc/run.mjs --upload poc/sample-scanned-lease.pdf`. Omitting `--upload` opens the sample fixture for compatibility with the earlier recording.

### Run with a local model server

Use a fresh shell without the two direct-mode variables. Start the server in a separate terminal. The first start downloads the model weights.

```sh
llama-server -hf Qwen/Qwen2.5-0.5B-Instruct-GGUF:Q4_K_M --alias bonod-local --host 127.0.0.1 --port 8080 -c 2048
```

Once the server is ready, run:

```sh
node poc/web.mjs
node poc/eval.mjs --llm
```

### PDF and OCR dependencies

PDF upload uses [pypdf](https://pypdf.readthedocs.io/) for embedded text, Poppler (`pdftoppm`) for rasterization, and [Tesseract](https://github.com/UB-Mannheim/tesseract/wiki) with the Arabic `ara` model for scanned pages. The app finds these tools on `PATH` or in the local Codex runtime when using its bundled Node. Install pypdf in your Python environment with `python -m pip install pypdf` if needed. Override discovery with `BONOD_PYTHON`, `BONOD_PDFTOPPM`, or `BONOD_TESSERACT`. For nondefault language data use `BONOD_TESSDATA` and `BONOD_OCR_LANG` (default `ara`). The Windows demo also discovers Tesseract under `$env:LOCALAPPDATA\Bonod\OCR`.

### Upload format and retrieval

Upload unlocked `.pdf` files up to 8 MiB and 12 pages, or UTF-8 `.txt` up to 128 KiB. Use numbered `Clause`, `Article`, `البند` or `المادة` headings. TXT pages use a `--- page ---` separator or form feed. Bonod preserves the physical PDF page index, counting the cover as page 1. It marks illegible OCR clause headings for review and avoids assigning those sections to the previous clause. The browser links citations to the original local PDF. OCR runs locally and can make transcription errors on lower-quality scans. Review the source before relying on an extracted amount or clause number. Uploaded indexes and chat sessions stay in process memory, and temporary PDF files and raster pages are removed after processing.

Retrieval builds sparse term-frequency vectors for the uploaded clauses and scores query vectors using cosine similarity. Arabic normalization and a small bilingual glossary cover the synthetic walkthrough. The local index filters by tenant and contract before scoring and retrieves up to three clauses above a relevance threshold. Vector search runs in memory and Elasticsearch remains the production design. The gateway sends only the question, prior question and retrieved evidence to the model. Bonod validates returned source IDs, constructs clause/page citations, and shows the full supporting clauses. If generation fails, Bonod labels the fallback and quotes the retrieved evidence.

Use `BONOD_LLM_URL` and `BONOD_LLM_MODEL` to select a different loopback endpoint and model alias. The default is `http://127.0.0.1:8080/v1` with model `bonod-local`. Production authentication, PDF/OCR processing, SQL history and Elasticsearch are specified in the architecture notes.

The evaluation first ingests the uploaded sample fixture and checks clause/page metadata and input rejection. It then runs eight scenarios and three safeguards. `--llm` requires actual model answers on the four answerable cases and checks expected clause/page references. It also checks that requests without authorized evidence skip generation. Run `node poc/eval.mjs` for deterministic checks without a model. Run `node poc/run.mjs --extractive` to reproduce the earlier walkthrough video in citation-only mode.

Verified on Windows with a local Qwen2.5-0.5B-Instruct GGUF and llama.cpp on CPU: **8/8 scenarios and 3/3 safeguard checks passed**. The same evaluation also passed in deterministic mode. These checks use synthetic contracts and do not measure production OCR, retrieval or general model quality.
