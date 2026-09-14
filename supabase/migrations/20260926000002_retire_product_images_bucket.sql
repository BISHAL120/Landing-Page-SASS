-- Retires the Supabase Storage bucket that held product images.
--
-- The objects live in the R2 media bucket (`MEDIA_BUCKET`) as of
-- `20260926000001_media_storage_bytes.sql` plus `scripts/backfill-media-to-r2.ts`,
-- so this half can only run afterwards. Order of operations at cutover:
--
--   1. `pnpm wrangler r2 bucket create bikry-media`
--   2. apply the schema half (`20260926000001`) on its own - `pnpm supabase
--      migration up --include-all`, or the statement through the Management API -
--      and record it: `pnpm supabase migration repair --status applied 20260926000001`
--   3. `pnpm media:backfill`   (copies the objects and records their sizes)
--   4. `pnpm cf:deploy`        (the app stops reading and writing Supabase Storage)
--   5. verify an upload and a storefront render
--   6. empty the bucket and delete it **through the Storage API**, then `pnpm db:push`
--      for this file
--
-- Step 2 is deliberately not `pnpm db:push`. `supabase db push` applies every
-- pending migration in filename order, so a single push would run this file in the
-- same breath as the schema half - retiring the bucket in the middle of the copy
-- that was supposed to precede it. The guard below is what makes that mistake loud
-- instead of silent; it is a speed bump rather than a proof, because nothing
-- inside Postgres can see the R2 bucket.
--
-- Step 6's two halves are separate for a reason that is not obvious: Supabase
-- refuses to delete rows from `storage.objects` (or a row from `storage.buckets`)
-- from SQL - `storage.protect_delete()` raises 42501 for both, so that a bucket
-- cannot be emptied by accident and left with orphaned rows. The Storage API is
-- the supported path:
--
--   curl -X DELETE "$SUPABASE_URL/storage/v1/object/product-images" \
--     -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
--     -H "Content-Type: application/json" \
--     -d '{"prefixes":["<workspace>/<store>/<file>", ...]}'
--   curl -X DELETE "$SUPABASE_URL/storage/v1/bucket/product-images" \
--     -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY"
--
-- On a fresh database replay (`pnpm db:reset`) step 6 is unnecessary and the
-- bucket created by `20260912000005` simply remains, empty and unused - which is
-- why this file does not insist on it.

-- Refuses to run while any referenced object has no recorded size.
--
-- Size is what the backfill leaves behind: it measures every object it copies and
-- writes `byte_size`, so a referenced row still at zero is one whose object has
-- only ever existed in the old bucket. An object with no row at all is not
-- counted - nothing refers to it, so nothing is lost by deleting it.
do $$
declare
  uncopied bigint;
begin
  select count(*) into uncopied
  from storage.objects o
  join public.product_images pi on pi.storage_path = o.name
  where o.bucket_id = 'product-images'
    and pi.byte_size = 0;

  if uncopied > 0 then
    raise exception
      '% referenced object(s) have no recorded size - run `pnpm media:backfill` before retiring the bucket',
      uncopied
      using errcode = 'P0001';
  end if;
end $$;

-- The bucket's access policies. They scoped `storage.objects` by workspace, and
-- with the bucket gone there is nothing left for them to govern - R2 has no
-- equivalent, because the app is the only writer and it authorizes before it
-- writes (`POST /api/v1/media/upload`) rather than after.
drop policy if exists "product_images_read_member" on storage.objects;
drop policy if exists "product_images_insert_admin" on storage.objects;
drop policy if exists "product_images_update_admin" on storage.objects;
drop policy if exists "product_images_delete_admin" on storage.objects;

-- Superseded by a measurement of the object itself: `saveProduct` HEADs every
-- path it is about to record (lib/media/r2.ts) rather than asking the database
-- what it remembers about a bucket it can no longer see. It was kept alive until
-- the application that called it was replaced - dropping it before the deploy
-- is what would have broken `saveProduct` on the running deployment.
drop function if exists public.image_object_bytes(uuid, text[]);
