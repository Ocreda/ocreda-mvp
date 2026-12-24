/*
  # Related notes closed with the X

  A person can close a related note they don't find useful. It stays hidden on
  the note it was closed on, later searches included, and on every device. The
  related note itself is not changed and can still relate to other notes.

  One row per closed note. `related_note_id` may be a note shared with them, so
  only `note_id` has to be their own. Deleting either note deletes the row.
*/

create table if not exists public.note_hidden_related (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  note_id uuid not null references public.notes(id) on delete cascade,
  related_note_id uuid not null references public.notes(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, note_id, related_note_id)
);

alter table public.note_hidden_related enable row level security;

drop policy if exists "Users can select own hidden related notes" on public.note_hidden_related;
create policy "Users can select own hidden related notes" on public.note_hidden_related
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "Users can insert own hidden related notes" on public.note_hidden_related;
create policy "Users can insert own hidden related notes" on public.note_hidden_related
  for insert to authenticated with check (
    auth.uid() = user_id
    and exists (select 1 from public.notes note where note.id = note_id and note.user_id = auth.uid())
  );

drop policy if exists "Users can delete own hidden related notes" on public.note_hidden_related;
create policy "Users can delete own hidden related notes" on public.note_hidden_related
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, delete on public.note_hidden_related to authenticated;
