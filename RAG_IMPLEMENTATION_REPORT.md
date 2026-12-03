# AgriBridge RAG Implementation — Stages R1–R7

## Executive status

R1–R3 remain in place. The user reports migrations 001–019 are now applied, a pre-018 backup was created and verified, and the original three AgriBridge guides were ingested as 24 chunks. A later 23-case hosted evaluation was also reported by the user; its raw case scores were not available for independent review in this phase. The earlier hosted 19-case run reported Precision@5 12.5%, Recall@5 50%, citation correctness 20%, and 0% irrelevant rejection; the eight platform questions had 100% Recall@5 and 25% mean Precision@5. Agricultural sources remain unapproved and uningested.

The R4–R7 implementation adds retrieval scope checks and labelled threshold calibration, caller-scoped role-aware platform tools, grounded server-side answer orchestration, and the role-specific assistant panel. This follow-up adds bounded image interpretation and server-validated page guidance, revises the original guides and holdout labels, and adds mocked/static tests. Migration 018 remains immutable; the user reports migration 019 was applied, but that hosted state was not independently inspected. This phase made no hosted business-data writes, performed no external ingestion or guide re-ingestion, and made no Gemini request or hosted retrieval call. Production readiness remains blocked by hosted revalidation, agricultural source-coverage gaps, and critical/high production dependency advisories.

## Preserved R1 foundation

- Generation: `gemini-3.5-flash-lite`; embeddings: `gemini-embedding-001`, 768 dimensions.
- Uses the official `@google/genai` SDK and existing server-only Gemini utilities.
- R1's minimal model discovery, generation and embedding checks succeeded; embedding returned 768 finite values. R2/R3 tests use mocks and do not spend Gemini quota.
- The current ingestion and retrieval paths reject a Gemini configuration that does not use `gemini-embedding-001` with 768 dimensions.

## Migration 018 — corrected SQL and hosted state

The complete immutable SQL from [supabase/migrations/018_rag_knowledge_base.sql](./supabase/migrations/018_rag_knowledge_base.sql) is reproduced verbatim below. It preserves stable document identifiers, content hashes, foreign keys and duplicate prevention; restricts stored vectors and retrieval to the supported embedding model; validates query vectors and thresholds; returns page/section citation metadata; and uses one transactional RPC for replacement. It uses `SECURITY INVOKER`, fixed SQL, RLS, explicit service-role ACLs, schema-qualified vector operators, and no vector index for the initial small corpus. The owner confirms migrations 001–018 were applied successfully. Do not edit or reapply migration 018; any future database change must use migration 019 or later and receive owner approval before application.

```sql
BEGIN;

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

DO $check_vector_extension$
DECLARE
  v_schema TEXT;
  v_version TEXT;
BEGIN
  SELECT n.nspname, e.extversion
  INTO v_schema, v_version
  FROM pg_catalog.pg_extension AS e
  JOIN pg_catalog.pg_namespace AS n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';

  IF v_schema IS DISTINCT FROM 'extensions' THEN
    RAISE EXCEPTION
      'pgvector must be installed in schema extensions; found schema %',
      COALESCE(v_schema, '<not installed>');
  END IF;

  IF string_to_array(v_version, '.')::INTEGER[] < ARRAY[0, 5, 0] THEN
    RAISE EXCEPTION 'pgvector 0.5.0 or newer is required for vector operators';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_opclass AS opclass
    JOIN pg_catalog.pg_namespace AS namespace
      ON namespace.oid = opclass.opcnamespace
    JOIN pg_catalog.pg_am AS access_method
      ON access_method.oid = opclass.opcmethod
    WHERE namespace.nspname = 'extensions'
      AND opclass.opcname = 'vector_cosine_ops'
      AND access_method.amname = 'hnsw'
  ) THEN
    RAISE EXCEPTION
      'pgvector HNSW cosine operator class is unavailable in schema extensions';
  END IF;
END;
$check_vector_extension$;

CREATE TABLE public.rag_knowledge_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_identifier TEXT NOT NULL UNIQUE
    CHECK (document_identifier ~ '^[a-z0-9][a-z0-9-]*$'),
  title TEXT NOT NULL CHECK (length(btrim(title)) > 0),
  source_organization TEXT NOT NULL CHECK (length(btrim(source_organization)) > 0),
  source_url TEXT CHECK (source_url IS NULL OR source_url ~ '^https?://'),
  local_file_path TEXT NOT NULL CHECK (
    local_file_path !~ '(^/|(^|/)\.\.(/|$)|\\|^[A-Za-z]:)'
  ),
  publication_date DATE,
  language TEXT NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'),
  category TEXT NOT NULL CHECK (
    category IN (
      'vegetable_cultivation',
      'post_harvest_management',
      'produce_storage_transportation',
      'agricultural_quality_grading',
      'agricultural_marketing',
      'agribridge_platform_workflows'
    )
  ),
  document_version TEXT,
  content_sha256 TEXT NOT NULL UNIQUE CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  embedding_model TEXT NOT NULL CHECK (embedding_model = 'gemini-embedding-001'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.rag_knowledge_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL
    REFERENCES public.rag_knowledge_documents(id) ON DELETE CASCADE,
  chunk_identifier TEXT NOT NULL,
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  content TEXT NOT NULL CHECK (length(btrim(content)) > 0),
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  embedding_model TEXT NOT NULL CHECK (embedding_model = 'gemini-embedding-001'),
  embedding extensions.vector(768) NOT NULL,
  page_number INTEGER CHECK (page_number IS NULL OR page_number > 0),
  section_heading TEXT CHECK (
    section_heading IS NULL OR length(btrim(section_heading)) BETWEEN 1 AND 500
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rag_knowledge_chunks_nonzero_embedding
    CHECK (embedding OPERATOR(extensions.<#>) embedding <> 0),
  CONSTRAINT rag_knowledge_chunks_unique_identifier
    UNIQUE (document_id, chunk_identifier),
  CONSTRAINT rag_knowledge_chunks_unique_index
    UNIQUE (document_id, chunk_index),
  CONSTRAINT rag_knowledge_chunks_unique_content
    UNIQUE (document_id, content_sha256)
);

CREATE INDEX rag_knowledge_documents_category_idx
  ON public.rag_knowledge_documents (category, id);

ALTER TABLE public.rag_knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_knowledge_chunks ENABLE ROW LEVEL SECURITY;

CREATE POLICY rag_knowledge_documents_service_role_only
  ON public.rag_knowledge_documents
  FOR ALL TO service_role
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

CREATE POLICY rag_knowledge_chunks_service_role_only
  ON public.rag_knowledge_chunks
  FOR ALL TO service_role
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

REVOKE ALL ON TABLE public.rag_knowledge_documents
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.rag_knowledge_chunks
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.rag_knowledge_documents, public.rag_knowledge_chunks
  TO service_role;
GRANT USAGE ON SCHEMA extensions TO service_role;

CREATE OR REPLACE FUNCTION public.ingest_rag_knowledge_document(
  p_document_identifier TEXT,
  p_title TEXT,
  p_source_organization TEXT,
  p_source_url TEXT,
  p_local_file_path TEXT,
  p_publication_date DATE,
  p_language TEXT,
  p_category TEXT,
  p_document_version TEXT,
  p_content_sha256 TEXT,
  p_embedding_model TEXT,
  p_chunks JSONB
)
RETURNS TABLE (document_id UUID, chunk_count INTEGER)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, public, auth, extensions, pg_temp
AS $function$
DECLARE
  v_document_id UUID;
  v_chunk_count INTEGER;
  v_zero_count INTEGER;
BEGIN
  IF p_document_identifier IS NULL
    OR p_document_identifier !~ '^[a-z0-9][a-z0-9-]*$'
    OR p_title IS NULL OR length(btrim(p_title)) = 0
    OR p_source_organization IS NULL OR length(btrim(p_source_organization)) = 0
    OR (p_source_url IS NOT NULL AND p_source_url !~ '^https?://')
    OR p_local_file_path IS NULL
    OR p_local_file_path ~ '(^/|(^|/)\.\.(/|$)|\\|^[A-Za-z]:)'
    OR p_language IS NULL OR p_language !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'
    OR p_category IS NULL OR p_category NOT IN (
      'vegetable_cultivation',
      'post_harvest_management',
      'produce_storage_transportation',
      'agricultural_quality_grading',
      'agricultural_marketing',
      'agribridge_platform_workflows'
    )
    OR p_content_sha256 IS NULL OR p_content_sha256 !~ '^[a-f0-9]{64}$'
    OR p_embedding_model IS DISTINCT FROM 'gemini-embedding-001'
    OR p_chunks IS NULL OR jsonb_typeof(p_chunks) <> 'array'
    OR jsonb_array_length(p_chunks) = 0
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid knowledge document input';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_to_recordset(p_chunks) AS chunk(
      chunk_identifier TEXT,
      chunk_index INTEGER,
      content TEXT,
      content_sha256 TEXT,
      embedding_model TEXT,
      embedding TEXT,
      page_number INTEGER,
      section_heading TEXT
    )
    WHERE chunk.chunk_identifier IS NULL
      OR chunk.chunk_identifier !~ '^[a-f0-9]{64}$'
      OR chunk.chunk_index IS NULL OR chunk.chunk_index < 0
      OR chunk.content IS NULL OR length(btrim(chunk.content)) = 0
      OR chunk.content_sha256 IS NULL OR chunk.content_sha256 !~ '^[a-f0-9]{64}$'
      OR chunk.embedding_model IS DISTINCT FROM p_embedding_model
      OR chunk.embedding IS NULL
      OR (chunk.page_number IS NOT NULL AND chunk.page_number < 1)
      OR (chunk.section_heading IS NOT NULL AND length(btrim(chunk.section_heading)) NOT BETWEEN 1 AND 500)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid knowledge chunk input';
  END IF;

  SELECT count(*)::INTEGER
  INTO v_zero_count
  FROM pg_catalog.jsonb_to_recordset(p_chunks) AS chunk(
    embedding TEXT
  )
  WHERE (chunk.embedding::extensions.vector(768)
    OPERATOR(extensions.<#>)
    chunk.embedding::extensions.vector(768)) = 0;
  IF v_zero_count > 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'zero knowledge embeddings are not allowed';
  END IF;

  SELECT count(*)::INTEGER INTO v_chunk_count
  FROM pg_catalog.jsonb_to_recordset(p_chunks) AS chunk(
    chunk_identifier TEXT,
    chunk_index INTEGER,
    content TEXT,
    content_sha256 TEXT,
    embedding_model TEXT,
    embedding TEXT,
    page_number INTEGER,
    section_heading TEXT
  );
  IF v_chunk_count <> jsonb_array_length(p_chunks) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid knowledge chunk count';
  END IF;

  INSERT INTO public.rag_knowledge_documents AS current_document (
    document_identifier, title, source_organization, source_url, local_file_path,
    publication_date, language, category, document_version, content_sha256,
    embedding_model, updated_at
  )
  VALUES (
    p_document_identifier, p_title, p_source_organization, p_source_url, p_local_file_path,
    p_publication_date, p_language, p_category, p_document_version, p_content_sha256,
    p_embedding_model, now()
  )
  ON CONFLICT (document_identifier) DO UPDATE SET
    title = EXCLUDED.title,
    source_organization = EXCLUDED.source_organization,
    source_url = EXCLUDED.source_url,
    local_file_path = EXCLUDED.local_file_path,
    publication_date = EXCLUDED.publication_date,
    language = EXCLUDED.language,
    category = EXCLUDED.category,
    document_version = EXCLUDED.document_version,
    content_sha256 = EXCLUDED.content_sha256,
    embedding_model = EXCLUDED.embedding_model,
    updated_at = now()
  RETURNING current_document.id INTO v_document_id;

  DELETE FROM public.rag_knowledge_chunks
  WHERE rag_knowledge_chunks.document_id = v_document_id;

  INSERT INTO public.rag_knowledge_chunks (
    document_id, chunk_identifier, chunk_index, content, content_sha256,
    embedding_model, embedding, page_number, section_heading
  )
  SELECT
    v_document_id,
    chunk.chunk_identifier,
    chunk.chunk_index,
    chunk.content,
    chunk.content_sha256,
    chunk.embedding_model,
    chunk.embedding::extensions.vector(768),
    chunk.page_number,
    chunk.section_heading
  FROM pg_catalog.jsonb_to_recordset(p_chunks) AS chunk(
    chunk_identifier TEXT,
    chunk_index INTEGER,
    content TEXT,
    content_sha256 TEXT,
    embedding_model TEXT,
    embedding TEXT,
    page_number INTEGER,
    section_heading TEXT
  );

  RETURN QUERY SELECT v_document_id, v_chunk_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.match_rag_knowledge_chunks(
  p_query_embedding extensions.vector(768),
  p_embedding_model TEXT,
  p_match_count INTEGER DEFAULT 8,
  p_category TEXT DEFAULT NULL,
  p_min_similarity DOUBLE PRECISION DEFAULT 0.30
)
RETURNS TABLE (
  chunk_id UUID,
  chunk_identifier TEXT,
  document_id UUID,
  document_identifier TEXT,
  chunk_index INTEGER,
  content TEXT,
  document_title TEXT,
  source_organization TEXT,
  source_url TEXT,
  local_file_path TEXT,
  publication_date DATE,
  language TEXT,
  category TEXT,
  page_number INTEGER,
  section_heading TEXT,
  similarity DOUBLE PRECISION
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, auth, extensions, pg_temp
AS $function$
BEGIN
  IF p_query_embedding IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'query embedding is required';
  END IF;
  IF extensions.vector_dims(p_query_embedding) <> 768 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'query embedding must contain exactly 768 dimensions';
  END IF;
  IF (p_query_embedding OPERATOR(extensions.<#>) p_query_embedding) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'query embedding must not be a zero vector';
  END IF;
  IF p_embedding_model IS DISTINCT FROM 'gemini-embedding-001' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'embedding model is not supported';
  END IF;
  IF p_match_count IS NULL OR p_match_count < 1 OR p_match_count > 20 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'match count must be between 1 and 20';
  END IF;
  IF p_min_similarity IS NULL
    OR p_min_similarity < -1
    OR p_min_similarity > 1
    OR p_min_similarity <> p_min_similarity
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'minimum similarity must be between -1 and 1';
  END IF;
  IF p_category IS NOT NULL AND p_category NOT IN (
    'vegetable_cultivation',
    'post_harvest_management',
    'produce_storage_transportation',
    'agricultural_quality_grading',
    'agricultural_marketing',
    'agribridge_platform_workflows'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'unknown knowledge category';
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.chunk_identifier,
    d.id,
    d.document_identifier,
    c.chunk_index,
    c.content,
    d.title,
    d.source_organization,
    d.source_url,
    d.local_file_path,
    d.publication_date,
    d.language,
    d.category,
    c.page_number,
    c.section_heading,
    (1.0 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding))::DOUBLE PRECISION
  FROM public.rag_knowledge_chunks AS c
  JOIN public.rag_knowledge_documents AS d ON d.id = c.document_id
  WHERE c.embedding_model = p_embedding_model
    AND d.embedding_model = p_embedding_model
    AND (p_category IS NULL OR d.category = p_category)
    AND (1.0 - (c.embedding OPERATOR(extensions.<=>) p_query_embedding)) >= p_min_similarity
  ORDER BY c.embedding OPERATOR(extensions.<=>) p_query_embedding, c.document_id, c.chunk_index
  LIMIT p_match_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.ingest_rag_knowledge_document(
  TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ingest_rag_knowledge_document(
  TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB
) FROM service_role;
GRANT EXECUTE ON FUNCTION public.ingest_rag_knowledge_document(
  TEXT, TEXT, TEXT, TEXT, TEXT, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB
) TO service_role;

REVOKE ALL ON FUNCTION public.match_rag_knowledge_chunks(
  extensions.vector, TEXT, INTEGER, TEXT, DOUBLE PRECISION
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.match_rag_knowledge_chunks(
  extensions.vector, TEXT, INTEGER, TEXT, DOUBLE PRECISION
) FROM service_role;
GRANT EXECUTE ON FUNCTION public.match_rag_knowledge_chunks(
  extensions.vector, TEXT, INTEGER, TEXT, DOUBLE PRECISION
) TO service_role;

COMMIT;
```

### Read-only hosted pgvector inspection before migration 018

A pre-deployment, read-only catalog inspection found:

- The `extensions` schema exists.
- `vector` is **not installed** (`pg_extension` has no installed vector row). The extension catalog reports default version `0.8.2`; it is relocatable and installation is privileged.
- There was no installed `vector_cosine_ops` HNSW operator class while the extension was absent. Migration 018 installed pgvector in `extensions` and completed successfully, as confirmed by the owner. This phase did not repeat a post-deployment catalog query.
- The migration qualifies the vector type, functions and `<=>`/`<#>` operators with `extensions`. It deliberately creates no HNSW index, avoiding small-corpus index complexity.
- No migration, application table, or business data was changed or queried for this inspection.

The initial similarity threshold remains `0.30`, configurable through `RAG_MIN_SIMILARITY` and validated to the inclusive range `[-1, 1]`. It is not calibrated. The earlier hosted run's per-query scores were not retained, and the temporary evaluation flag has been removed. This phase prepares an observed-score sweep and holdout evaluation, but no new hosted retrieval call was made; tune the threshold only after an owner-approved read-only evaluation.

## Knowledge sources and reuse status

The source of truth is [knowledge-base/manifest.json](./knowledge-base/manifest.json), validated by [knowledge-base/manifest.schema.json](./knowledge-base/manifest.schema.json). Each entry records a stable identifier, actual or explicitly unverified title, organization, source URL, date/edition where known, language, category, local path, SHA-256, license/reuse conditions and approval status.

- **Approved initial corpus:** only the three original local platform guides below. They have local paths and verified SHA-256 hashes in the manifest; the owner confirms these were hosted-ingested as 24 chunks.
- **External candidates:** 19 remain `permission_pending`; none is eligible for ingestion. A further CGIAR tomato post-harvest presentation is tracked as `candidate`: its official item metadata lists CC BY 4.0, an issue date, a 2.34 MB PDF and an item-specific license file, but the file-download endpoint returned an HTML error/401 in this environment, so no local copy/hash or source approval was created. Other pending sources include FAO tomato post-harvest and field-to-market publications; ICAR/CIPHET material; NHB storage; TNAU; DMI grading/marketing and onion sources; World Vegetable Center guides; and Vikaspedia crop pages.
- **Reuse findings:** FAO's tomato publication is available, but its exact publication license and third-party material have not been verified; the candidate may be non-commercial. The older FAO manual has no verified document-level open grant. ICAR asks for permission; CIPHET/DMI website policies allow certain attributed reproduction but do not explicitly resolve RAG indexing; NHB terms are non-commercial unless permission is obtained; TNAU and WorldVeg document-level grants are unverified; Vikaspedia reuse requires permission. One CGIAR item's full record confirms CC BY 4.0 but its downloadable file is not retrievable here; the item is recorded as a candidate, not approved. Do not copy or embed sources until exact document availability, license and third-party rights are verified.
- The pending crop candidates cover tomato, onion, potato, brinjal, capsicum and bitter gourd. No pointed-gourd publication with a verified compatible license and accessible document was confirmed; this remains a documented sourcing gap. Pending candidates also cover produce handling, storage, transport, grading and marketing.
- The official CGIAR item record for [Postharvest Research: Progress on assessment of post-harvest losses along the tomato value chain in Southern Benin](https://cgspace.cgiar.org/items/ea3dfcce-a027-4ffb-96de-c0e270f3b529/full) identifies author Nicodeme, Ir. Fassinou Hotegni V.; issuer CGIAR; 2023-11-01; English; CC BY 4.0; internal review; a 2.34 MB `presentation.pdf`; and an item-specific `license.txt`. Required attribution includes the author/title/repository, CC BY 4.0 link, indication of adaptations, and no implied endorsement. Its file endpoint was not retrievable here, so it remains a non-approved candidate. The [FAO terms page](https://www.fao.org/contact-us/terms/en/) says repository publications are governed by FAO's Open Access policy and third-party rights remain separate; this does not establish a license for any individual FAO item. India's [Government Open Data License](https://up.data.gov.in/Godl) applies to shareable data actually published under that license, not to every government PDF.
- No external content was downloaded into the corpus. Further source intake instructions are in [knowledge-base/README.md](./knowledge-base/README.md).

## Original AgriBridge guides

Created in `knowledge-base/documents/agribridge_platform_workflows/` from existing application functionality, with stable manifest identifiers and no invented deployed URLs, personal records, credentials or internal security details:

1. `agribridge-farmer-user-guide`: registration/verification, product listings and inventory, quality assessment, incoming orders and fulfilment.
2. `agribridge-buyer-user-guide`: marketplace, supplier matching, GPS-based procurement location, multi-supplier orders, order tracking, estimated delivery and receipt confirmation.
3. `agribridge-administrator-user-guide`: farmer approval, physical consignment verification, verification-point management, rejection/resolution, dispatch and historical route records.

Each original guide is approved for the AgriBridge corpus; its path and SHA-256 are in the manifest. The user reports that the original editions were ingested as eight chunks each. These local revisions are edition 1.1 and have not been re-ingested: the safe dry run now produces 6 farmer, 7 buyer, and 7 administrator chunks. Source URLs are null rather than fabricated. Retrieved citations use the stable document identifier and preserve the source URL when one exists.

## Extraction, chunking and embedding

- [src/lib/ai/document-extraction.ts](./src/lib/ai/document-extraction.ts) handles Markdown, plain text, HTML and text-based PDF. HTML scripts/styles are excluded; PDF page boundaries and Markdown/HTML headings are retained. Empty/scanned PDFs, malformed input, unsupported content and oversized files fail explicitly. `pdf-parse` is the lightweight PDF dependency.
- [src/lib/ai/knowledge-base.ts](./src/lib/ai/knowledge-base.ts) validates the manifest, identifiers/categories/status, resolves safe relative file paths, normalizes text, hashes content, creates deterministic chunk identifiers, preserves section/page metadata and deduplicates identical chunks.
- [src/lib/ai/knowledge-ingestion.ts](./src/lib/ai/knowledge-ingestion.ts) filters to approved sources; resolves symlinks and rejects paths outside the knowledge base; enforces a 20 MiB file limit and SHA-256 match; skips unchanged documents with matching embedding model; batches embeddings with bounded concurrency; and invokes the atomic replacement RPC only after all chunks are prepared. Partial DB replacement is prevented by the single transaction-scoped RPC.
- Initial chunking targets 500 approximate tokens and 80-token overlap, configurable within validated bounds. Paragraph and heading boundaries are preferred.
- [src/lib/ai/embeddings.ts](./src/lib/ai/embeddings.ts) reuses the official Gemini client with `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`, fixed model/dimension configuration, bounded retry behavior and finite/dimension/non-zero vector validation. Ingestion uses batches of 16 with concurrency capped at four; no unlimited retry loop is used.
- [scripts/ingest-knowledge.ts](./scripts/ingest-knowledge.ts) supports manifest validation, approved selection, dry-run preview, request estimation and gated actual ingestion. Dry-run reads and hashes approved local documents but makes no embedding or database calls. Actual hosted ingestion requires both `RAG_MIGRATION_018_APPROVED=true` and `RAG_ALLOW_HOSTED_INGESTION=true`.

## Semantic retrieval and evaluation

- [src/lib/ai/retrieval.ts](./src/lib/ai/retrieval.ts) remains server-only, uses the service-role client only for the existing RAG RPC, and now supports one or multiple validated categories while embedding a query once. [src/lib/ai/retrieval-core.ts](./src/lib/ai/retrieval-core.ts) filters at the configured threshold, caps results per document, reduces redundant passages and bounds context.
- Deterministic English/Hindi scope detection rejects unrelated requests and explicit requests for other users' private data before retrieval. The assistant passes only category-matched passages that clear the configured similarity threshold to Gemini; no evidence results in an explicit insufficient-evidence response.
- The prior hosted evaluation covered 19 cases: overall Precision@5 12.5%, Recall@5 50%, reported citation correctness 20%, and irrelevant rejection 0%. Platform questions had Recall@5 100% and mean Precision@5 25%; English/Hindi platform cases succeeded. Those historic aggregates do not include saved per-query similarities, and the previous citation-correctness denominator is unavailable, so neither the threshold nor that citation metric can be recalibrated from the historical output.
- [knowledge-base/retrieval-evaluation.json](./knowledge-base/retrieval-evaluation.json) now has 28 labelled cases: the original calibration set, the four earlier adversarial/paraphrased holdouts, and five additional holdouts covering held-listing release, buyer-location paraphrase, Hindi administrator quantity mismatch, unsupported pesticide-residue proof, and an unrelated image/weather request. Section labels were updated to match the edition 1.1 guides. The evaluator obtains raw candidates with threshold `-1`, emits score distributions, separates corpus coverage from retrieval precision/recall on covered questions, validates citation metadata against the manifest separately from label relevance, and reserves answer-support review as a separate task. Coverage is based on approved manifest sources; it is not an independent database inventory.
- [src/lib/ai/retrieval-evaluation-core.ts](./src/lib/ai/retrieval-evaluation-core.ts) sweeps observed scores and between-score thresholds against labelled covered and irrelevant cases. It selects a threshold by balanced supported-query acceptance and irrelevant rejection, with recall as a tie-breaker. This evaluation code is tested with mock scores; the `0.30` production threshold remains uncalibrated until an owner-approved read-only hosted evaluation records actual scores. No new hosted retrieval or Gemini call was run.

## Dry-run and test results

Latest approved-source dry-run:

- 3 approved guides, each with a matching SHA-256; 6 farmer, 7 buyer, and 7 administrator chunks (20 total).
- Estimated embedding requests if changed: **20**.
- No embeddings were generated and no database was accessed or written.

Focused validation results for the multimodal/page-guidance follow-up:

- `npm run test:rag-knowledge`: **12/12 passed** (including PDF/HTML extraction, manifest approval filtering, path/chunk/hash checks, vector/config/retrieval mocks, SQL static regressions, evaluation labels, dry-run and ingestion approval gates).
- `npm run test:assistant`: **15/15 passed**, including JPEG/PNG/WebP normalization, metadata removal, MIME/malformed/oversized/dimension rejection, bounded multipart parsing, image-only Hindi prompt, multimodal rate limits, role-and-route-bound page context, inline Gemini image payload construction, ownership checks, prompt-injection safeguards, and safe UI rendering.
- `npm run knowledge:ingest -- --dry-run`: passed for 3 approved guides; 20 chunks and 20 estimated embedding requests, with no embeddings or database access.
- `npm run test:ai-foundation`: **4/4 passed**.
- Existing marketplace/order/logistics/auth regression suites: **73/73 passed** across `test:marketplace`, `test:farmer-workflow`, `test:supplier-matching`, `test:order-lifecycle`, `test:logistics`, `test:auth-login`, and `test:order-sql`.
- `npx tsc --noEmit`: passed; `npm run build`: passed; targeted ESLint on changed assistant/test files: passed.
- `git diff --check`: passed (Git emitted only existing LF-to-CRLF working-copy warnings).
- `npm audit --omit=dev`: **4 findings (1 critical, 3 high)** in Next.js, Sharp, source-map-js, and Zod. No dependency upgrade or auto-fix was performed; see the separate compatibility plan above.
- No source download, Gemini request, hosted retrieval, migration execution, hosted write, external ingestion, or hosted guide re-ingestion was performed in this phase.

## R4–R7 assistant implementation

### R4: role-aware, read-only platform intelligence

All tools are explicit fixed query paths in [src/lib/ai/platform-tools.ts](./src/lib/ai/platform-tools.ts). The server derives the role from `auth.getUser()` and the caller-scoped `users` row; the request schema accepts no client-supplied user ID or role. Farmer and buyer queries use the caller-scoped Supabase client, resolve their current profile through existing authorized RPCs, add explicit ownership filters, select only allowlisted columns, validate returned rows with bounded Zod schemas, and cap results. There are no write-capable tools or model-generated SQL.

| Authenticated role | Read-only assistant capability | Authorization/data boundary |
|---|---|---|
| Farmer | Own product listings and inventory; own incoming order status and fulfilment; own visual quality summaries; limited delivered-subtotal sales summary | Uses `current_farmer_profile_id` and filters by the resolved `farmer_id`; sales examines at most the latest 100 visible order-item rows and is not represented as a payout ledger. |
| Buyer | Currently available products, live price/stock/MOQ; own recent orders; authorized historical dispatch snapshot; supplier-matching explanation | Uses `current_buyer_profile_id`; orders filter by resolved `buyer_id`. Dispatch is limited to the buyer's recent shipped/delivered orders and the existing buyer/admin-authorized route RPC. Matching explanations describe existing code, not a new live search. |
| Administrator | Pending farmer summaries, pending consignment verification, dispatch readiness and DB-backed counts | Requires migration 019 to be applied. The user reports it is applied, but hosted state and RPC behavior were not independently verified. The bounded RPC checks `auth.uid()` and the database role, uses a fixed search path and explicit function grants, and returns summaries only. |

Migration 019, [supabase/migrations/019_assistant_admin_read_summary.sql](./supabase/migrations/019_assistant_admin_read_summary.sql), is additive. Its dispatch-ready total is counted independently from its bounded list. The user reports that migration 019 is applied; this was not independently verified. Migration 018 was not modified. The knowledge retrieval path continues to use the service-role client only for the existing RAG RPC; live platform tools do not use that client. Hosted RLS behavior has not been re-tested in this phase.

### R5: grounded assistant orchestration

[src/lib/ai/assistant.ts](./src/lib/ai/assistant.ts) classifies supported knowledge/live/combined questions, fetches only category-relevant knowledge, optionally calls one role-specific read tool, and sends bounded evidence to the existing Gemini utility. The system instruction treats the question, history, retrieved passages and DB output as untrusted evidence. Gemini output is schema-validated; citation IDs must map to server-created evidence, and returned citation metadata is never model-authored. Missing evidence yields explicit insufficient-evidence behavior; unrelated topics and cross-user/private-data requests are rejected before retrieval. The output follows the selected English/Hindi language and distinguishes platform records from document guidance.

[src/lib/ai/assistant-request.ts](./src/lib/ai/assistant-request.ts) and [src/app/api/assistant/route.ts](./src/app/api/assistant/route.ts) enforce a 12 KiB request body, 1,600-character question, at most six history messages, per-message and total history limits, authenticated server-derived role, and eight requests per user per process per minute. Gemini output is capped at 512 tokens; the existing SDK timeout defaults to 20 seconds, retries are bounded, and quota failures are not retried. The in-memory limiter is not shared across instances; production-wide rate enforcement still requires approved shared infrastructure.

### R6: assistant UI

[src/components/assistant/assistant-panel.tsx](./src/components/assistant/assistant-panel.tsx) adds a compact responsive panel to the existing farmer, buyer and administrator portal layouts without changing landing-page or portal workflows. It uses existing theme tokens, role-specific suggested prompts, the selected English/Hindi language, loading/error/empty/insufficient states, and readable source citations. It renders text only, validates response shape and link protocols, bounds in-memory messages, and does not persist chat history.

### Multimodal image input and contextual page guidance

- [src/lib/ai/assistant-image.ts](./src/lib/ai/assistant-image.ts) validates one JPEG, PNG, or WebP upload, enforces a 5 MiB file limit, checks decoded dimensions (maximum 8,192 pixels per side and 25 million pixels total), rejects malformed/animated or mismatched content, and normalizes it to a metadata-stripped JPEG no larger than 2,048 pixels per side. The normalized bytes are included inline in the existing Gemini generation request; no storage bucket or database record is used.
- [src/lib/ai/assistant-page-context.ts](./src/lib/ai/assistant-page-context.ts) defines 15 fixed farmer, buyer, and admin portal page entries with verified routes, actual controls, field/prerequisite guidance, limitations, and English/Hindi suggestions. The browser sends only a canonical page ID and route. The endpoint resolves that reference against the fixed registry and authenticated server-derived role; arbitrary routes, client identity, client role, and page DOM content are not accepted as guidance.
- [src/lib/ai/assistant-request.ts](./src/lib/ai/assistant-request.ts), [src/lib/ai/assistant-rate-limit.ts](./src/lib/ai/assistant-rate-limit.ts), [src/lib/ai/generation.ts](./src/lib/ai/generation.ts), [src/lib/ai/assistant.ts](./src/lib/ai/assistant.ts), and [src/app/api/assistant/route.ts](./src/app/api/assistant/route.ts) add strict bounded multipart parsing, a separate limit of three multimodal requests per authenticated user per minute, in-memory image normalization, inline Gemini transport, role-bound page checks, and prompt instructions treating uploaded images, visible text, page references, retrieved passages, and live records as untrusted evidence. Existing eight-request/user/minute limits still apply. The limiter remains process-local.
- The portal panel shows image preview/removal and discloses that an attached image is sent to Gemini and is not permanently stored by AgriBridge. Image observations are explicitly labelled as AI observations, never as the separate trained quality workflow or a formal quality/safety result. User chat remains in-memory only, with no new history table.
- The guides in [knowledge-base/documents/agribridge_platform_workflows/](./knowledge-base/documents/agribridge_platform_workflows/) were updated to edition 1.1 from verified portal functionality. Their manifest SHA-256 values match the local files, but local chunks differ from the user-reported hosted edition and were not uploaded. [knowledge-base/retrieval-evaluation.json](./knowledge-base/retrieval-evaluation.json) now has updated section labels and five additional holdouts; [scripts/assistant-core.test.mjs](./scripts/assistant-core.test.mjs) adds mocked image, request, role-context and safe-rendering tests. [package.json](./package.json) and [package-lock.json](./package-lock.json) declare the already-used `sharp@0.35.4` directly; this is not a version upgrade. No further migration was needed; migrations 001–019 were not modified.

**Hosted-state limitation:** the user reports migrations 001–019 are applied and the previous 23-case retrieval evaluation completed. Neither claim was rechecked against Supabase here. No actual Gemini image or text generation was run; inline payload construction and output-safety rules were tested locally only.

### R7: validation status and hosted checks

Automated tests use mocks for Gemini, the Supabase caller client, ownership filters and tool-result validation; static SQL checks inspect the un-applied admin RPC. They do **not** prove hosted RLS or admin RPC grants. No new live Gemini generation, hosted retrieval, RPC access-denial test, invalid-vector call, hosted idempotency run or rollback test was performed.

Current readiness is **implementation complete with hosted-verification blockers**: verify the user-reported migration 019 state and RPC grants; run an owner-approved read-only evaluation to collect actual scores and calibrate the threshold; acquire a retrievable approved agricultural corpus; remediate production dependency advisories; and replace process-local limits before relying on them across multiple instances. No new migration is needed for the multimodal or page-guidance features.

## Production dependency security assessment

`npm audit --omit=dev` reports **4 vulnerable production dependency entries: 1 critical and 3 high**. No remediation or forced upgrade was performed.

| Severity | Package and dependency type | Production exposure / available fix | Compatibility consideration |
|---|---|---|---|
| Critical | `next@16.3.5`, direct production dependency | Multiple Next.js advisories include `next/og` remote code execution and image optimization, cache and information disclosure issues. Audit suggests `16.5.0`. | Project pins `16.3.5`; `16.5.0` remains major 16 but is outside the exact pin. Review changelog and run compatibility/regression checks before updating. |
| High | `sharp@0.35.4`, direct production dependency and optional transitive dependency of Next | Vulnerability in its librsvg dependency; current audit reports a fix at `0.35.6`. The assistant now uses Sharp to decode and normalize uploaded images; exposure depends on that image-processing path and supplied content. | Patch update appears compatible; verify image workflows and production lockfile. No upgrade was made in this implementation phase. |
| High | `source-map-js@1.2.1`, transitive through Next's PostCSS and also dev Tailwind | Indexed source-map offset DoS advisory; present in the production graph through Next's nested PostCSS. Reachability depends on whether untrusted source maps are parsed in production. Audit fix is `>=1.2.2`. | Patch update; verify build/runtime dependency tree. |
| High | `zod@3.25.76`, direct production dependency | Oversized constrained-collection validation can exhaust memory when attacker-controlled input reaches affected validation. Audit fix is `4.6.7`. | Zod 4 is a major version change and may require schema/type/API migration and compatibility tests. |

`npm explain` confirmed the direct/transitive paths. No `npm audit fix --force` or unrelated major upgrade was run. Re-run the production audit after a separately reviewed remediation.

## Exact gated commands

Run from the application directory. Migrations 018 and 019 are reported applied by the user; migration 018 is immutable and must not be changed. Verify remote history before any hosted checks:

```powershell
npx supabase migration list --remote
```

Do not run `supabase db push` for migrations 001–019 in this phase. Any future schema change requires a new migration and separate owner approval.

Do not run the following hosted checks until their explicit owner-approval gate is satisfied. The retrieval evaluation generates query embeddings and reads the hosted RAG RPC but performs no database writes:

```powershell
$env:RAG_MIGRATION_018_APPROVED = 'true'
$env:RAG_ALLOW_HOSTED_RETRIEVAL = 'true'
npm run knowledge:eval
Remove-Item Env:RAG_MIGRATION_018_APPROVED
Remove-Item Env:RAG_ALLOW_HOSTED_RETRIEVAL
```

Actual Gemini text/image answer verification should use a signed-in staging account and the assistant panel. Test a known workflow question from its matching portal page, one clear produce image with an in-scope prompt, and one unrelated image/question; verify selected-language output, insufficient/unsupported states, and citations. Do not make repeated quota-consuming calls or copy cookies, tokens or API keys into source or the report. Admin live tools require migration 019; verify its reported hosted application and grants before testing.

After an owner authorizes read-only hosted verification, and migration history confirms 018 and 019 are present, these privilege checks can be run in the hosted SQL editor:

```sql
SELECT
  has_function_privilege('anon', 'public.match_rag_knowledge_chunks(extensions.vector,text,integer,text,double precision)', 'EXECUTE') AS anon_can_retrieve,
  has_function_privilege('authenticated', 'public.match_rag_knowledge_chunks(extensions.vector,text,integer,text,double precision)', 'EXECUTE') AS authenticated_can_retrieve,
  has_function_privilege('anon', 'public.ingest_rag_knowledge_document(text,text,text,text,text,date,text,text,text,text,text,jsonb)', 'EXECUTE') AS anon_can_ingest,
  has_function_privilege('authenticated', 'public.ingest_rag_knowledge_document(text,text,text,text,text,date,text,text,text,text,text,jsonb)', 'EXECUTE') AS authenticated_can_ingest,
  has_function_privilege('anon', 'public.assistant_admin_operational_overview(integer)', 'EXECUTE') AS anon_can_call_admin_summary,
  has_function_privilege('authenticated', 'public.assistant_admin_operational_overview(integer)', 'EXECUTE') AS authenticated_can_call_admin_summary;
```

Expected: retrieval/ingestion are false for `anon` and `authenticated`; admin-summary execution is false for `anon` and true for `authenticated`, with its internal role check rejecting non-admin callers. The following is a read-only RPC validation: it reads no corpus rows after rejecting the zero query vector and rolls back its transaction.

```sql
BEGIN;
SET LOCAL ROLE service_role;
DO $zero_vector_test$
BEGIN
  PERFORM 1
  FROM public.match_rag_knowledge_chunks(
    ARRAY_FILL(0::REAL, ARRAY[768])::extensions.vector(768),
    'gemini-embedding-001',
    5,
    NULL,
    0.30
  );
  RAISE EXCEPTION 'zero vector was unexpectedly accepted';
EXCEPTION
  WHEN SQLSTATE '22023' THEN
    RAISE NOTICE 'zero vector rejected as expected';
END;
$zero_vector_test$;
ROLLBACK;
```

A wrong-dimension vector should fail while casting to `vector(768)`. Run data-isolation checks only with two owner-authorized staging accounts; ask each through the existing UI for its own orders and confirm the other account's references never appear.

Idempotency can be checked after explicit owner approval by running ingestion twice for one unchanged approved guide; the second run should report it unchanged and make no embedding requests:

```powershell
npx supabase migration list --remote
$env:RAG_MIGRATION_018_APPROVED = 'true'
$env:RAG_ALLOW_HOSTED_INGESTION = 'true'
npm run knowledge:ingest -- --ingest --id agribridge-farmer-user-guide
npm run knowledge:ingest -- --ingest --id agribridge-farmer-user-guide
Remove-Item Env:RAG_MIGRATION_018_APPROVED
Remove-Item Env:RAG_ALLOW_HOSTED_INGESTION
```

Do not test failed replacement against the production corpus. The ingestion CLI has no safe failure-injection option; a rollback test needs a disposable staging Supabase project and a test-only canary document, followed by transaction rollback and a before/after chunk comparison. No such hosted test was run or claimed.

Normal safe local verification (no hosted writes or Gemini calls):

```powershell
npm run knowledge:ingest -- --dry-run
npm run test:rag-knowledge
npm run test:assistant
npm run test:ai-foundation
npx eslint src/app/api/assistant/route.ts src/components/assistant/assistant-panel.tsx src/lib/ai/assistant-image.ts src/lib/ai/assistant-page-context.ts src/lib/ai/assistant-request.ts src/lib/ai/assistant-rate-limit.ts src/lib/ai/assistant.ts src/lib/ai/generation.ts scripts/assistant-core.test.mjs
npx tsc --noEmit
npm run build
npm run test:marketplace
npm run test:farmer-workflow
npm run test:supplier-matching
npm run test:order-lifecycle
npm run test:logistics
npm run test:auth-login
npm run test:order-sql
```

## Remaining gates

1. Verify the user-reported migration 019 application and hosted RLS/RPC behavior before relying on administrator live summaries.
2. Obtain owner approval for read-only hosted retrieval evaluation to collect new similarity scores, assess the updated 28-case labels, calibrate the threshold, and review irrelevant rejection, English/Hindi quality, and citation metadata/relevance separately.
3. Retrieve and inspect licensed agricultural source files, including the candidate CGIAR presentation; keep them out of the corpus until availability, local hashes, document contents, and reuse rights are verified. Pointed gourd remains uncovered.
4. Run hosted privilege/vector/idempotency checks only with owner approval; run failed-replacement rollback only against disposable staging data. Do not ingest the edition 1.1 guides until separately approved.
5. Address the reported critical/high production dependency issues in a separate compatibility-tested remediation; public deployment remains blocked until appropriately fixed or assessed.
6. Replace the process-local rate limiter with an approved shared rate-limit mechanism before relying on request limits across multiple deployment instances.