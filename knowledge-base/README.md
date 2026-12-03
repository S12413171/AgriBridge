# AgriBridge knowledge base

`manifest.json` tracks source metadata, reuse conditions, availability and
approval status; `manifest.schema.json` defines its format. External sources
remain separate from the three approved original AgriBridge guides. Public
availability is not permission to copy or embed: do not change a source to
`approved` until the exact document, edition, license or written permission,
and third-party content have been checked. The CGIAR tomato presentation has
repository metadata showing CC BY 4.0, but its file endpoint was not retrievable;
it remains a candidate without a local file or hash.

Approved files live below `documents/<category>/`, using the category IDs in
the manifest. Record the actual local path and SHA-256 content hash before
chunking. Never add private user, order, profile, authentication, or other
personal data.

Run `npm run knowledge:ingest -- --dry-run` to validate the manifest, check
file hashes, extract text, preview chunks, and estimate embedding requests.
This does not call Gemini or access Supabase. actual ingestion requires both
`RAG_MIGRATION_018_APPROVED=true` and `RAG_ALLOW_HOSTED_INGESTION=true`, and
must only be enabled after owner approval and confirmation that migration 018
is applied. Do not edit or reapply migration 018.

The initial chunk target is 500 approximate tokens with 80 tokens of overlap.
`RAG_CHUNK_SIZE_TOKENS` accepts 100–1000; `RAG_CHUNK_OVERLAP_TOKENS` accepts
0–200 and must be less than the chunk size. `RAG_MIN_SIMILARITY` defaults to
0.3 and is tunable from -1 to 1; tune it using labelled retrieval evaluation
after migration approval. Gemini calls use bounded batches and a maximum of
four concurrent requests.

PDF extraction preserves text page numbers; Markdown headings and HTML
headings are preserved as section metadata. Scanned/empty PDFs and malformed
or over-size files fail explicitly. The current retrieval evaluation labels
some pending external references for future evaluation; only approved local
guides are part of the current dry-run corpus.
