-- Plans are priced in BDT.
--
-- The catalogue was seeded in USD while the payment story was still undecided.
-- The platform now sells in Bangladesh, and a price is only meaningful next to
-- the money that actually moves: SSLCommerz settles in taka, so a $29 price
-- would be charged as whatever the gateway converts it to on the day.
--
-- Deactivating the USD rows rather than leaving both is not tidiness.
-- `create_subscription_invoice` picks the price for an interval with
-- `order by amount_minor desc` and takes *its* currency, so with two currencies
-- active the currency a subscriber is billed in would depend on which number
-- happened to be larger. One active currency makes that question unaskable, and
-- the marketing reader takes the currency from these same rows rather than
-- naming one itself.
--
-- It also fixes a latent bug in the yearly figures. The USD rows were seeded with
-- a *monthly equivalent* ($23 for Standard) while the invoicer charges
-- `amount_minor` for the whole period, so a yearly subscriber would have been
-- billed $23 for a year. YEARLY here is the amount charged for the year.

-- ---------------------------------------------------------------------------
-- 1. The prices
-- ---------------------------------------------------------------------------

-- Monthly and yearly for every plan. A plan with a price for one interval and
-- none for the other is a plan whose yearly switch silently disappears, which is
-- how the marketing section ended up hiding its own toggle.
--
-- Idempotent: a version that already has an active BDT price for an interval is
-- left alone, so re-running does not stack rows.
insert into public.plan_prices (
  plan_version_id,
  currency,
  interval,
  amount_minor,
  active
)
select
  pv.id,
  'BDT',
  price.interval,
  price.amount_minor,
  true
from public.plan_versions pv
join public.plans p on p.id = pv.plan_id
join (
  values
    ('FREE', 'MONTHLY'::public.plan_interval, 0),
    ('FREE', 'YEARLY'::public.plan_interval, 0),
    -- ৳2,900 / month, or ৳27,900 for the year (about 20% off).
    ('STANDARD', 'MONTHLY'::public.plan_interval, 290000),
    ('STANDARD', 'YEARLY'::public.plan_interval, 2790000),
    -- ৳9,900 / month, or ৳75,900 for the year (about 36% off).
    ('PREMIUM', 'MONTHLY'::public.plan_interval, 990000),
    ('PREMIUM', 'YEARLY'::public.plan_interval, 7590000)
) as price(plan_key, interval, amount_minor) on price.plan_key = p.key
where pv.lifecycle = 'PUBLISHED'
  and pv.version = (
    select max(v.version) from public.plan_versions v where v.plan_id = pv.plan_id
  )
  and not exists (
    select 1
    from public.plan_prices pp
    where pp.plan_version_id = pv.id
      and pp.currency = 'BDT'
      and pp.interval = price.interval
      and pp.active
  );

-- ---------------------------------------------------------------------------
-- 2. Retire the USD prices
-- ---------------------------------------------------------------------------

-- Deactivated rather than deleted: a price a subscriber was once quoted is
-- history, and `listPlans` already filters on `active`, so the operator editor
-- stops offering them without the rows disappearing from the record.
update public.plan_prices pp
set active = false
from public.plan_versions pv
where pp.plan_version_id = pv.id
  and pp.currency = 'USD'
  and pp.active;

-- ---------------------------------------------------------------------------
-- 3. The default, so a new row cannot reintroduce a second currency
-- ---------------------------------------------------------------------------

-- The column defaulted to USD from the original seed. An insert that omits the
-- currency - the operator's plan editor, a script - would have quietly created a
-- USD row beside the BDT ones, which is the situation this migration exists to
-- end.
alter table public.plan_prices
  alter column currency set default 'BDT';
