-- `publish_page`'s optimistic-concurrency check was advisory.
--
-- It compared `expected_revision` against the draft it had just read, but the
-- read took no lock - unlike `save_page_draft`. Two publishes carrying the same
-- expected revision could therefore both pass the check and both create a
-- publication, so the guard did not actually serialize them.
--
-- The failure is benign in content (both publish the same document, and one
-- wins the partial unique index) but it is not benign in effect: a second
-- revision and a second publication row are written, the sequence advances, and
-- the public cache is invalidated twice. Locking the draft row makes the check
-- what it claims to be.
--
-- This is a corrected replacement, not an edit of a shipped migration.

create or replace function public.publish_page(
  target_workspace_id uuid,
  target_store_id uuid,
  expected_revision integer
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

  -- Locked, so the revision check below actually serializes two publishes (and a
  -- publish against a concurrent save). Without the lock, two callers carrying
  -- the same expected revision both read the same row, both pass, and both
  -- create a publication.
  select d.document, d.schema_version, d.revision
  into draft_document, draft_schema_version, draft_revision
  from public.page_drafts d
  where d.page_id = target_page_id
  for update;

  if draft_document is null then
    raise exception 'This page has no draft to publish' using errcode = '22023';
  end if;

  -- The revision the caller validated must still be the stored one.
  if expected_revision is distinct from draft_revision then
    raise exception 'The page changed elsewhere (expected revision %, current %)',
      expected_revision, draft_revision
      using errcode = 'P0011',
            hint = 'Reload the page to get the latest revision.';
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
