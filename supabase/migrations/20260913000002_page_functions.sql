-- Page draft, publishing and storefront-resolution functions.
--
-- Every write here is one transaction. Publishing in particular must never leave
-- a revision without a publication or a publication without a pointer, so it is
-- a single function rather than a sequence of client calls.
--
-- On validation: these functions enforce structure, authorization and
-- concurrency. They cannot enforce that a section key exists, because the
-- registry is compiled TypeScript. That check lives in lib/sections/validate.ts
-- and is applied again by the renderer, which skips anything it cannot resolve.

-- ---------------------------------------------------------------------------
-- save_page_draft
-- ---------------------------------------------------------------------------
-- Optimistic concurrency. The caller sends the revision it last saw; a mismatch
-- means another session wrote in between and the caller must reload rather than
-- overwrite work it never saw.
create or replace function public.save_page_draft(
  target_workspace_id uuid,
  target_store_id uuid,
  page_document jsonb,
  expected_revision integer,
  document_schema_version integer default 1
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  current_revision integer;
  new_revision integer;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to edit this page' using errcode = '42501';
  end if;

  if page_document is null or jsonb_typeof(page_document) <> 'object' then
    raise exception 'The page document must be an object' using errcode = '22023';
  end if;

  if jsonb_typeof(page_document -> 'sections') <> 'array' then
    raise exception 'The page document must have a sections array'
      using errcode = '22023';
  end if;

  if jsonb_array_length(page_document -> 'sections') > 100 then
    raise exception 'A page can hold at most 100 sections' using errcode = '22023';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  -- Lock the draft before reading its revision, so two concurrent saves cannot
  -- both read the same value and both conclude they are up to date.
  select d.revision into current_revision
  from public.page_drafts d
  where d.page_id = target_page_id
  for update;

  if current_revision is null then
    -- A page with no draft yet. Only a client that knows the page is empty
    -- (revision 0 or null) may create it.
    if expected_revision is not null and expected_revision <> 0 then
      raise exception 'The page changed elsewhere. Reload before saving.'
        using errcode = 'P0011';
    end if;

    insert into public.page_drafts (
      workspace_id, store_id, page_id, document, schema_version, revision, updated_by
    )
    values (
      target_workspace_id,
      target_store_id,
      target_page_id,
      page_document,
      greatest(coalesce(document_schema_version, 1), 1),
      1,
      current_user_id
    )
    returning revision into new_revision;

    return new_revision;
  end if;

  if expected_revision is not null and expected_revision <> current_revision then
    raise exception 'The page changed elsewhere (expected revision %, current %)',
      expected_revision, current_revision
      using errcode = 'P0011',
            hint = 'Reload the page to get the latest revision.';
  end if;

  new_revision := current_revision + 1;

  update public.page_drafts
  set document = page_document,
      schema_version = greatest(coalesce(document_schema_version, 1), 1),
      revision = new_revision,
      updated_by = current_user_id
  where page_id = target_page_id;

  return new_revision;
end;
$$;

-- ---------------------------------------------------------------------------
-- publish_page
-- ---------------------------------------------------------------------------
-- Snapshots the draft into an immutable revision and points the page at it.
create or replace function public.publish_page(
  target_workspace_id uuid,
  target_store_id uuid
)
returns public.publications
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  -- Scalar rather than a record: a record variable that matches no row cannot be
  -- inspected without raising, and "no draft" is an ordinary case here.
  draft_document jsonb;
  draft_schema_version integer;
  draft_revision integer;
  document_hash text;
  existing_revision_id uuid;
  created_revision_id uuid;
  next_sequence integer;
  created public.publications;
  store_status public.store_status;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to publish this store' using errcode = '42501';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  select d.document, d.schema_version, d.revision
  into draft_document, draft_schema_version, draft_revision
  from public.page_drafts d
  where d.page_id = target_page_id;

  if draft_document is null then
    raise exception 'This page has no draft to publish' using errcode = '22023';
  end if;

  -- Structural floor only. Whether the sections are real is a TypeScript
  -- question answered before the call.
  if jsonb_array_length(draft_document -> 'sections') = 0 then
    raise exception 'Add at least one section before publishing'
      using errcode = '22023';
  end if;

  document_hash := md5(draft_document::text);

  -- Publishing an unchanged draft should not create a second identical
  -- revision or churn the public cache. If the live publication already holds
  -- this exact content, leave everything as it is.
  select rev.id into existing_revision_id
  from public.publications pub
  join public.page_revisions rev on rev.id = pub.revision_id
  where pub.page_id = target_page_id
    and pub.retired_at is null
    and rev.content_hash = document_hash;

  if existing_revision_id is not null then
    select * into created
    from public.publications pub
    where pub.page_id = target_page_id
      and pub.retired_at is null
    limit 1;

    return created;
  end if;

  insert into public.page_revisions (
    workspace_id, store_id, page_id, document, schema_version, content_hash,
    source_draft_revision, created_by
  )
  values (
    target_workspace_id, target_store_id, target_page_id, draft_document,
    draft_schema_version, document_hash, draft_revision, current_user_id
  )
  returning id into created_revision_id;

  select coalesce(max(pub.sequence), 0) + 1 into next_sequence
  from public.publications pub
  where pub.page_id = target_page_id;

  -- Retire first: the partial unique index allows only one live publication
  -- per page, so the insert below would fail in the other order.
  update public.publications
  set retired_at = now()
  where page_id = target_page_id
    and retired_at is null;

  insert into public.publications (
    workspace_id, store_id, page_id, revision_id, sequence, kind, published_by
  )
  values (
    target_workspace_id, target_store_id, target_page_id, created_revision_id,
    next_sequence, 'PUBLISH', current_user_id
  )
  returning * into created;

  update public.pages
  set current_publication_id = created.id
  where id = target_page_id;

  -- A platform suspension outranks a merchant publishing. Without this check,
  -- publishing would quietly lift a suspension an operator applied.
  select s.status into store_status from public.stores s where s.id = target_store_id;

  if store_status in ('DRAFT', 'UNPUBLISHED') then
    update public.stores set status = 'PUBLISHED' where id = target_store_id;
  end if;

  return created;
end;
$$;

-- ---------------------------------------------------------------------------
-- rollback_page
-- ---------------------------------------------------------------------------
-- Restores an earlier revision by publishing a new pointer to it. The revision
-- itself is never rewritten, so history stays intact and the rollback is itself
-- visible in the history.
create or replace function public.rollback_page(
  target_workspace_id uuid,
  target_store_id uuid,
  target_revision_id uuid
)
returns public.publications
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  next_sequence integer;
  live_revision_id uuid;
  created public.publications;
  store_status public.store_status;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to publish this store' using errcode = '42501';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  -- The revision must belong to this page. Checked by lookup rather than by
  -- trusting the id, so a revision from another tenant cannot be published.
  if not exists (
    select 1
    from public.page_revisions rev
    where rev.id = target_revision_id
      and rev.page_id = target_page_id
      and rev.workspace_id = target_workspace_id
  ) then
    raise exception 'That revision does not belong to this page'
      using errcode = '22023';
  end if;

  -- Rolling back to what is already live is a no-op rather than a new
  -- publication that says nothing changed.
  select pub.revision_id into live_revision_id
  from public.publications pub
  where pub.page_id = target_page_id
    and pub.retired_at is null;

  if live_revision_id = target_revision_id then
    select * into created
    from public.publications pub
    where pub.page_id = target_page_id
      and pub.retired_at is null
    limit 1;

    return created;
  end if;

  select coalesce(max(pub.sequence), 0) + 1 into next_sequence
  from public.publications pub
  where pub.page_id = target_page_id;

  update public.publications
  set retired_at = now()
  where page_id = target_page_id
    and retired_at is null;

  insert into public.publications (
    workspace_id, store_id, page_id, revision_id, sequence, kind, published_by
  )
  values (
    target_workspace_id, target_store_id, target_page_id, target_revision_id,
    next_sequence, 'ROLLBACK', current_user_id
  )
  returning * into created;

  update public.pages
  set current_publication_id = created.id
  where id = target_page_id;

  select s.status into store_status from public.stores s where s.id = target_store_id;

  if store_status in ('DRAFT', 'UNPUBLISHED') then
    update public.stores set status = 'PUBLISHED' where id = target_store_id;
  end if;

  return created;
end;
$$;

-- ---------------------------------------------------------------------------
-- unpublish_page
-- ---------------------------------------------------------------------------
-- Removes public access. Revisions, publications and the draft are all kept, so
-- publishing again is immediate and nothing is lost.
create or replace function public.unpublish_page(
  target_workspace_id uuid,
  target_store_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  target_page_id uuid;
  store_status public.store_status;
begin
  if current_user_id is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  if not public.is_workspace_member(target_workspace_id, 'ADMIN') then
    raise exception 'Not authorized to unpublish this store' using errcode = '42501';
  end if;

  select p.id into target_page_id
  from public.pages p
  where p.store_id = target_store_id
    and p.workspace_id = target_workspace_id
    and p.key = 'main';

  if target_page_id is null then
    raise exception 'No page exists for this store' using errcode = '22023';
  end if;

  update public.publications
  set retired_at = now()
  where page_id = target_page_id
    and retired_at is null;

  update public.pages
  set current_publication_id = null
  where id = target_page_id;

  -- A suspended store stays suspended: unpublishing is a merchant action and
  -- must not become a way to launder an operator's suspension into UNPUBLISHED.
  select s.status into store_status from public.stores s where s.id = target_store_id;

  if store_status = 'PUBLISHED' then
    update public.stores set status = 'UNPUBLISHED' where id = target_store_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- resolve_storefront
-- ---------------------------------------------------------------------------
-- The only route a shopper has to store data, and the reason no anonymous table
-- read is granted anywhere in this schema.
--
-- Returns a single row for a hostname only when the domain is ACTIVE, the store
-- is PUBLISHED and there is a live publication. It reads page_revisions through
-- publications, never page_drafts — an unpublished or half-finished page cannot
-- be reached from here even if the caller knows the subdomain.
create or replace function public.resolve_storefront(request_hostname text)
returns table (
  store_id uuid,
  workspace_id uuid,
  store_name text,
  store_subdomain text,
  store_currency text,
  canonical_hostname text,
  publication_id uuid,
  document jsonb,
  schema_version integer,
  settings jsonb,
  product jsonb,
  images jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id as store_id,
    s.workspace_id,
    s.name as store_name,
    s.subdomain as store_subdomain,
    s.currency as store_currency,
    (
      select cd.hostname
      from public.domains cd
      where cd.store_id = s.id
        and cd.is_canonical
        and cd.status = 'ACTIVE'
      limit 1
    ) as canonical_hostname,
    pub.id as publication_id,
    rev.document,
    rev.schema_version,
    jsonb_build_object(
      'tagline', st.tagline,
      'description', st.description,
      'contactEmail', st.contact_email,
      'supportUrl', st.support_url,
      'seoTitle', st.seo_title,
      'seoDescription', st.seo_description
    ) as settings,
    case
      when pr.id is null then null
      else jsonb_build_object(
        'id', pr.id,
        'title', pr.title,
        'summary', pr.summary,
        'description', pr.description,
        'priceMinor', pr.price_minor,
        'compareAtPriceMinor', pr.compare_at_price_minor,
        'currency', pr.currency,
        'availability', pr.availability
      )
    end as product,
    coalesce(
      (
        select jsonb_agg(
                 jsonb_build_object(
                   'storagePath', pi.storage_path,
                   'altText', pi.alt_text,
                   'isPrimary', pi.is_primary
                 )
                 order by pi.is_primary desc, pi.position asc
               )
        from public.product_images pi
        where pi.product_id = pr.id
      ),
      '[]'::jsonb
    ) as images
  from public.domains d
  join public.stores s on s.id = d.store_id
  join public.pages pg on pg.store_id = s.id and pg.key = 'main'
  join public.publications pub
    on pub.id = pg.current_publication_id
   and pub.retired_at is null
  join public.page_revisions rev on rev.id = pub.revision_id
  left join public.store_settings st on st.store_id = s.id
  left join public.products pr on pr.store_id = s.id
  where d.hostname = lower(trim(request_hostname))
    and d.status = 'ACTIVE'
    and s.status = 'PUBLISHED'
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- Supabase grants EXECUTE to PUBLIC by default, so revoke from public and anon
-- first and grant back only what each audience needs.

revoke execute on function public.save_page_draft(uuid, uuid, jsonb, integer, integer) from public, anon;
grant execute on function public.save_page_draft(uuid, uuid, jsonb, integer, integer) to authenticated;

revoke execute on function public.publish_page(uuid, uuid) from public, anon;
grant execute on function public.publish_page(uuid, uuid) to authenticated;

revoke execute on function public.rollback_page(uuid, uuid, uuid) from public, anon;
grant execute on function public.rollback_page(uuid, uuid, uuid) to authenticated;

revoke execute on function public.unpublish_page(uuid, uuid) from public, anon;
grant execute on function public.unpublish_page(uuid, uuid) to authenticated;

-- The one deliberate anonymous grant in the schema. Without it a shopper could
-- not load a storefront at all; it returns published data only.
revoke execute on function public.resolve_storefront(text) from public;
grant execute on function public.resolve_storefront(text) to anon, authenticated;
