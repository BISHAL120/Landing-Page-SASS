-- First publication of the catalogue: one entry per compiled section variant.
--
-- The grouping is one item per **(component, variant)** pair, with
-- `marketplace_variants` holding its versions. That choice is load-bearing: the
-- entitlement function treats ownership of any variant of an item as ownership
-- of the whole item, which is how a v1 -> v2 release avoids un-owning a paying
-- workspace. Grouping by component instead would make owning hero/split grant
-- the unrelated hero/centered.
--
-- The slug is derived, not hand-picked: `component-variant`, via
-- `itemSlugFor()` in lib/marketplace/catalog.ts. This list mirrors
-- lib/sections/registry.ts, which the database cannot read —
-- `tests/isolation/marketplace.ts` fails if the two ever disagree, and
-- `admin_sync_marketplace_catalog()` is the ongoing reconciliation.
--
-- **Everything is seeded FREE, and that is deliberate.** The seeded entitlement
-- `sections.plan_included` is 0 on Free and Standard and unlimited on Premium, so
-- promoting one of these variants to PLAN would lock a section that every current
-- merchant already has on their page. Premium sections arrive by an operator
-- promoting a variant from /admin/marketplace, which is a decision with its own
-- timing — not a side effect of a migration.
--
-- A free entry gets a price row with amount 0 rather than no row at all: the
-- price row is where the entitlement type lives, so "free" is a published
-- decision rather than the absence of one. A variant with no price row is *also*
-- treated as free by the gate, which is what keeps a not-yet-synced section
-- usable.

-- Idempotent even though migrations run once, so it is safe to replay by hand.
insert into public.marketplace_items (slug, name, description, category, tags, sort_order)
values
  ('hero-split', 'Hero — split',
   'Product image beside your headline and call to action.',
   'HERO', array['hero', 'headline', 'above the fold'], 10),
  ('hero-centered', 'Hero — centred',
   'Headline and button centred, with an optional image below.',
   'HERO', array['hero', 'headline', 'centred'], 20),
  ('product-details-standard', 'Product details',
   'Name, price, availability and description, read live from your product.',
   'PRODUCT', array['product', 'price', 'details'], 30),
  ('gallery-grid', 'Gallery',
   'Your product images in a grid.',
   'GALLERY', array['gallery', 'images', 'photos'], 40),
  ('features-grid', 'Benefits',
   'A grid of short benefits, each with a title and a line of detail.',
   'FEATURES', array['benefits', 'features', 'grid'], 50),
  ('testimonials-grid', 'Testimonials',
   'Quotes from customers, in a grid.',
   'SOCIAL_PROOF', array['testimonials', 'reviews', 'social proof'], 60),
  ('faq-accordion', 'FAQ',
   'Common questions, collapsed until opened.',
   'FAQ', array['faq', 'questions', 'support'], 70),
  ('call-to-action-banner', 'Call to action',
   'A closing prompt with a single button.',
   'CTA', array['cta', 'button', 'closing'], 80),
  ('checkout-form', 'Checkout — order form',
   'Takes the order: name, email, quantity and the pay button.',
   'CHECKOUT', array['checkout', 'order', 'buy', 'payment', 'form'], 90),
  ('footer-simple', 'Footer',
   'Contact details, a short link list and a copyright line.',
   'FOOTER', array['footer', 'contact', 'legal'], 100)
on conflict (slug) do nothing;

insert into public.marketplace_variants (item_id, component, variant, version)
select i.id, v.component, v.variant, v.version
from (
  values
    ('hero-split', 'hero', 'split', 1),
    ('hero-centered', 'hero', 'centered', 1),
    ('product-details-standard', 'product-details', 'standard', 1),
    ('gallery-grid', 'gallery', 'grid', 1),
    ('features-grid', 'features', 'grid', 1),
    ('testimonials-grid', 'testimonials', 'grid', 1),
    ('faq-accordion', 'faq', 'accordion', 1),
    ('call-to-action-banner', 'call-to-action', 'banner', 1),
    ('checkout-form', 'checkout', 'form', 1),
    ('footer-simple', 'footer', 'simple', 1)
) as v(item_slug, component, variant, version)
join public.marketplace_items i on i.slug = v.item_slug
on conflict (component, variant, version) do nothing;

insert into public.marketplace_prices (variant_id, entitlement_type, currency, amount_minor)
select mv.id, 'FREE', 'USD', 0
from public.marketplace_variants mv
where not exists (
  select 1 from public.marketplace_prices p where p.variant_id = mv.id
);
