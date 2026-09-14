-- The storefront's consent mode, readable by the banner.
--
-- `store_settings.analytics_consent_mode` decides whether an advertising event
-- may be recorded or dispatched, but until now nothing served it to the browser -
-- so a store set to REQUIRED would have silently recorded nothing, with no banner
-- to ask the visitor. This is the read the banner needs.
--
-- Separate from `resolve_storefront_conversion`, which returns the same field
-- only when a Meta integration is enabled: consent governs the analytics beacon
-- too, so it cannot be gated behind the ad integration.
--
-- A bare type rather than a table, because it is one enum. Resolved through the
-- same `resolve_storefront` the page uses, so an unpublished or suspended store
-- answers with nothing here as well.

create or replace function public.resolve_storefront_consent(request_hostname text)
returns public.analytics_consent_mode
language sql
security definer
set search_path = ''
stable
as $$
  select coalesce(ss.analytics_consent_mode, 'OPTIONAL')
  from public.resolve_storefront(request_hostname) r
  left join public.store_settings ss on ss.store_id = r.store_id;
$$;

-- Public: the storefront is anonymous, and the mode is not a secret.
revoke execute on function public.resolve_storefront_consent(text) from public;
grant execute on function public.resolve_storefront_consent(text)
  to anon, authenticated, service_role;
