-- Offers catalogue seed: the flash-sale countdown section (0030_offers)
-- was registered in code (lib/sections/definitions/flash-sale.ts) but never
-- seeded into the marketplace catalogue, so the catalogue did not cover the
-- published registry and merchants could not install the section.
--
-- Idempotent: safe to apply where an operator already synced the catalogue
-- through admin_sync_marketplace_catalog. Entitlement starts FREE like most
-- sections; an operator can reprice it in the catalogue afterwards.

insert into public.marketplace_items
  (id, slug, name, description, category, tags, lifecycle, sort_order)
values
  (
    'f1a50000-0000-4000-8000-000000000001',
    'flash-sale-countdown',
    'Flash sale — countdown',
    'A limited-time offer with a live countdown and a button to the order form.',
    'CTA',
    '{offer,countdown,flash-sale,sale,urgent}',
    'PUBLISHED',
    80
  )
on conflict (slug) do nothing;

insert into public.marketplace_variants
  (id, item_id, component, variant, version, lifecycle)
select
  'f1a50000-0000-4000-8000-000000000002',
  item.id,
  'flash-sale',
  'countdown',
  1,
  'PUBLISHED'
from public.marketplace_items item
where item.slug = 'flash-sale-countdown'
on conflict (registry_key) do nothing;

insert into public.marketplace_prices
  (id, variant_id, entitlement_type, currency, amount_minor, active, active_from)
select
  'f1a50000-0000-4000-8000-000000000003',
  variant.id,
  'FREE',
  'BDT',
  0,
  true,
  now()
from public.marketplace_variants variant
where variant.registry_key = 'flash-sale/countdown@1'
  and not exists (
    select 1
    from public.marketplace_prices price
    where price.variant_id = variant.id
      and price.active = true
      and price.active_to is null
  );
