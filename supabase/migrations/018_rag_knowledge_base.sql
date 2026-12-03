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
