-- Aligns the storage bucket's own ceiling with the platform image limit.
--
-- The application checks the size when it mints a signed upload URL, but the
-- browser then uploads straight to storage, so a client that understates a
-- file's size in that request would otherwise get through. Storage enforces
-- `file_size_limit` on the actual bytes, which closes that gap.
--
-- 1572864 = 1.5 * 1024 * 1024, matching MAX_PRODUCT_IMAGE_BYTES in
-- lib/stores/images.ts. If that constant is ever raised, this needs raising in
-- the same change or uploads will start failing at the storage layer with an
-- opaque error instead of the readable one the app produces.
update storage.buckets
set file_size_limit = 1572864
where id = 'product-images';

-- The plan entitlement can now only tighten that cap, never raise it. Saying so
-- in the catalogue keeps the admin screens from implying plans control it.
update public.feature_definitions
set description = 'Largest single upload in bytes. Plans can only tighten the platform cap of 1.5 MB.'
where key = 'media.max_file_bytes';
