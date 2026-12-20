-- Homepage marketing content only. Existing banners retain the original slideshow.
alter table public.banners
  add column if not exists hero_media_mode text not null default 'slideshow'
    check (hero_media_mode in ('slideshow', 'image', 'video'));

-- Public marketing videos; no customer, payment or order content belongs here.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hero-videos', 'hero-videos', true, 20971520, array['video/mp4', 'video/webm'])
on conflict (id) do nothing;

-- Maintain the existing banner CMS authorization boundary.
-- Public buckets serve objects publicly via their URLs; enumeration stays admin-only.
drop policy if exists "hero_videos_admin_read" on storage.objects;
create policy "hero_videos_admin_read" on storage.objects for select to authenticated
  using (bucket_id = 'hero-videos' and public.is_admin());
drop policy if exists "hero_videos_admin_insert" on storage.objects;
create policy "hero_videos_admin_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'hero-videos' and public.is_admin());
drop policy if exists "hero_videos_admin_delete" on storage.objects;
create policy "hero_videos_admin_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'hero-videos' and public.is_admin());
