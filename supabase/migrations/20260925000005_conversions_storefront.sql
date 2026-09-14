-- The storefront's view of conversion tracking.
--
-- The storefront runs as `anon`, and `store_conversion_integrations` is not
-- readable by that role - correctly, because the same row holds the token. This
-- function is the one slice of it a storefront needs: the Pixel id, which is
-- public by design (it ships in the page), and the store's consent mode.
--
-- It resolves the store through the same `resolve_storefront` the page uses, so
-- an unpublished, suspended or unknown host returns nothing here exactly as it
-- returns nothing there.

create or replace function public.resolve_storefront_conversion(request_hostname text)
returns table (
  pixel_id text,
  consent_mode public.analytics_consent_mode
)
language sql
security definer
set search_path = ''
stable
as $$
  select i.pixel_id, coalesce(ss.analytics_consent_mode, 'OPTIONAL')
  from public.resolve_storefront(request_hostname) r
  join public.store_conversion_integrations i
    on i.store_id = r.store_id
   and i.provider = 'META'
   and i.enabled
   and i.pixel_id is not null
  left join public.store_settings ss on ss.store_id = r.store_id;
$$;

-- Public: the storefront is anonymous. Only the Pixel id and the consent mode
-- are returned, neither of which is a secret.
revoke execute on function public.resolve_storefront_conversion(text) from public;
grant execute on function public.resolve_storefront_conversion(text) to anon, authenticated, service_role;
