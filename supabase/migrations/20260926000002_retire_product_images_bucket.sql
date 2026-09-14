-- Retires the Supabase Storage bucket that held product images.
--
-- The objects live in the R2 media bucket (`MEDIA_BUCKET`) as of
-- `20260926000001_media_storage_bytes.sql` plus `scripts/backfill-media-to-r2.ts`,
-- so this is the half that can only run afterwards - it deletes them, and the
-- bucket with them. Order of operations at cutover:
--
--   1. `pnpm wrangler r2 bucket create bikry-media`
--   2. apply the schema half (`20260926000001`), which is additive:
--      `pnpm supabase migration up --include-all` against a linked project, or
--      the same statement through the Management API
--   3. `pnpm media:backfill`              (copies the objects, records their sizes)
--   4. `pnpm cf:deploy`                   (the app stops writing to Supabase Storage)
--   5. verify an upload and a storefront render
--   6. `pnpm db:push`                     (this file)
--
-- Step 2 is deliberately not `pnpm db:push`. `supabase db push` applies *every*
-- pending migration in filename order, so a single push would run this file in the
-- same breath as the schema half - deleting the objects before the copy that was
-- supposed to precede it. The guard below is what makes that mistake loud instead
-- of silent; it is a speed bump rather than a proof, because nothing inside
-- Postgres can see the R2 bucket.

-- Refuses to run while any referenced object has no recorded size.
--
-- Size is what the backfill leaves behind: it measures every object it copies and
-- writes `byte_size`, so a referenced row still at zero is one whose object has
-- only ever existed in this bucket. An object with no row at all is left alone -
-- nothing refers to it, so nothing is lost by deleting it.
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
-- what it remembers about a bucket it can no longer see. Kept alive until the
-- application that still calls it is replaced - dropping it before step 4 is
-- what breaks `saveProduct` on the running deployment.
drop function if exists public.image_object_bytes(uuid, text[]);

-- Objects first, then the bucket. The object rows are what the Storage API lists
-- and what the quota used to be summed from; deleting the bucket first would
-- leave them orphaned in the table rather than gone.
delete from storage.objects where bucket_id = 'product-images';
delete from storage.buckets where id = 'product-images';
