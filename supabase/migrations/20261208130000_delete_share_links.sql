/*
  # A link can be deleted, not only turned off

  Turning a link off keeps it in the list as a record. Deleting takes it away
  for good, which stops it working too: the frozen notes it shared go with it,
  and so does the record of who copied from it.

  A vault made from the link stays. Its holder already has the copy, and
  `vaults.link_id` is cleared rather than followed.
*/

drop policy if exists "Users can delete own share links" on public.share_links;
create policy "Users can delete own share links" on public.share_links
  for delete to authenticated using (auth.uid() = user_id);

grant delete on public.share_links to authenticated;
