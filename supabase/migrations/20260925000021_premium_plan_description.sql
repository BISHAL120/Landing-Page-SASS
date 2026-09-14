-- Premium no longer promises infrastructure the platform cannot deliver.
--
-- The plan description read "Highest limits, advanced analytics and dedicated
-- infrastructure." That last clause is rendered on the pricing page, and the
-- dedicated Supabase project it refers to is the one thing in this product with
-- no worker behind it: `tenant_operations` records a provisioning request and
-- performs nothing, because creating a project needs the Management API and a
-- master key for the connection reference.
--
-- So a merchant could pay ৳9,900 a month on the strength of a bullet the platform
-- cannot honour. Everything else the plan sells - the limits, advanced
-- analytics, custom domains, Meta conversions, included premium sections and
-- priority support - is deliverable today; only this one clause is not.
--
-- It returns when `tenant_operations` has a worker. Until then the plan says what
-- it does.
--
-- `plans.description` is not versioned - it lives on the plan, not the version -
-- so this takes effect immediately, for the pricing page and every plan card.

update public.plans
set description = 'Highest limits, advanced analytics and every premium section.'
where key = 'PREMIUM'
  and description like '%dedicated infrastructure%';
