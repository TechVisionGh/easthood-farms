-- Public bucket that holds the newest app build and latest.json for in-app updates.
-- The APK contains no secrets; only the build server (through the app-release function) can write to it.
insert into storage.buckets (id, name, public, file_size_limit)
values ('apk', 'apk', true, 52428800)
on conflict (id) do update set public = true, file_size_limit = 52428800;
