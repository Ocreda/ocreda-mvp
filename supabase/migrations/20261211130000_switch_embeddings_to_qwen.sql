/*
  Embeddings move to Qwen3 Embedding 8B on OpenRouter
  (supabase/functions/_shared/embeddings.ts), version
  qwen:qwen3-embedding-8b:768:instruct-v1. Vectors from the old model
  (Gemini Embedding 2) cannot be compared with the new ones, so every note not
  on the new version goes back in the queue; the app's background sweep embeds
  pending notes when their owner opens the app. This also takes in the 3,061
  notes that failed when Google's free key ran out of quota.

  The dimension stays 768, so the column and its HNSW index are unchanged.
  Deploy the edge functions first, so nothing embeds a queued note with the
  old model.
*/

-- The embedding trigger stamps updated_at on every update; queuing notes is
-- not an edit, so it is switched off for this one statement.
alter table public.notes disable trigger prepare_note_semantic_embedding_trigger;

update public.notes
set
  semantic_embedding = null,
  embedding_status = 'pending',
  embedding_error = null,
  embedding_attempts = 0,
  embedding_started_at = null,
  embedded_at = null,
  embedding_source_hash = null
where embedding_version is distinct from 'qwen:qwen3-embedding-8b:768:instruct-v1'
  and not (embedding_status = 'pending' and semantic_embedding is null and embedding_attempts = 0);

alter table public.notes enable trigger prepare_note_semantic_embedding_trigger;

drop index if exists public.notes_embedding_backfill_idx;
create index notes_embedding_backfill_idx
  on public.notes (user_id, embedding_status, embedding_version, created_at)
  where embedding_status <> 'ready'
     or embedding_version is distinct from 'qwen:qwen3-embedding-8b:768:instruct-v1';

/*
  Semantic search, as in 20261124120000_shared_note_vaults.sql, reading only
  embeddings made by the new model.
*/
create or replace function public.match_notes_semantic(
  query_embedding extensions.vector(768),
  candidate_limit integer default 60,
  similarity_floor double precision default 0,
  duplicate_threshold double precision default 0.95,
  include_samples boolean default false
)
returns table (
  note_id uuid,
  similarity double precision,
  raw_rank bigint,
  note_length integer,
  token_count integer,
  raw_text text,
  embedding_text text,
  is_near_duplicate boolean
)
language plpgsql
security invoker
set search_path = public, extensions
as $$
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if candidate_limit < 1 or candidate_limit > 60 then
    raise exception 'candidate_limit must be between 1 and 60';
  end if;
  if similarity_floor < -1 or similarity_floor > 1 then
    raise exception 'similarity_floor must be between -1 and 1';
  end if;
  if duplicate_threshold < 0.8 or duplicate_threshold > 1 then
    raise exception 'duplicate_threshold must be between 0.8 and 1';
  end if;

  return query
  with eligible as materialized (
    select
      note.id as note_id,
      1 - (note.semantic_embedding <=> query_embedding) as similarity,
      note.semantic_embedding <=> query_embedding as distance,
      note.character_count as note_length,
      note.token_count,
      note.raw_text,
      note.semantic_embedding::text as embedding_text
    from public.notes note
    where note.user_id = auth.uid()
      and note.is_sample = coalesce(include_samples, false)
      and (
        note.vault_id is null
        or exists (select 1 from public.vaults vault where vault.id = note.vault_id and vault.use_in_retrieval)
      )
      and note.embedding_status = 'ready'
      and note.embedding_version =
        'qwen:qwen3-embedding-8b:768:instruct-v1'
      and note.semantic_embedding is not null
      and 1 - (note.semantic_embedding <=> query_embedding) >= similarity_floor
  ),
  duplicate_total as (
    select count(*)::bigint as total
    from eligible
    where eligible.similarity >= duplicate_threshold
  ),
  near_duplicates as (
    select
      duplicate.note_id,
      duplicate.similarity,
      row_number() over (order by duplicate.distance, duplicate.note_id) as raw_rank,
      duplicate.note_length,
      duplicate.token_count,
      duplicate.raw_text,
      duplicate.embedding_text,
      true as is_near_duplicate
    from eligible duplicate
    where duplicate.similarity >= duplicate_threshold
    order by duplicate.distance, duplicate.note_id
    limit candidate_limit
  ),
  normal_candidates as (
    select
      candidate.note_id,
      candidate.similarity,
      duplicate_total.total +
        row_number() over (order by candidate.distance, candidate.note_id) as raw_rank,
      candidate.note_length,
      candidate.token_count,
      candidate.raw_text,
      candidate.embedding_text,
      false as is_near_duplicate
    from eligible candidate
    cross join duplicate_total
    where candidate.similarity < duplicate_threshold
    order by candidate.distance, candidate.note_id
    limit candidate_limit
  )
  select combined.*
  from (
    select * from near_duplicates
    union all
    select * from normal_candidates
  ) as combined
  order by combined.raw_rank, combined.note_id;
end;
$$;
