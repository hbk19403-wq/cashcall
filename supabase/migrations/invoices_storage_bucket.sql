-- Invoice attachments: the app uploads to a bucket named "invoices" that did not exist.
-- Private bucket; a file path must start with a location id the signed-in user owns.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', false, 20971520,
        array['application/pdf','image/jpeg','image/png','image/webp','image/heic','image/heif'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists invoices_read   on storage.objects;
drop policy if exists invoices_upload on storage.objects;
drop policy if exists invoices_delete on storage.objects;

create policy invoices_read on storage.objects for select to authenticated
  using (bucket_id = 'invoices' and (storage.foldername(name))[1] in
         (select id::text from public.locations where user_id = (select auth.uid())));
create policy invoices_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'invoices' and (storage.foldername(name))[1] in
         (select id::text from public.locations where user_id = (select auth.uid())));
create policy invoices_delete on storage.objects for delete to authenticated
  using (bucket_id = 'invoices' and (storage.foldername(name))[1] in
         (select id::text from public.locations where user_id = (select auth.uid())));
