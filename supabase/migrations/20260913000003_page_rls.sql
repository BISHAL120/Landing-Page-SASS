-- Row Level Security and privileges for pages, drafts, revisions and
-- publications.
--
-- Everyone in the workspace can read the page and its history; only ADMIN can
-- change anything, and only through the functions in the previous migration.
-- That is why no table here gets an INSERT or UPDATE policy: a direct write
-- would bypass the authorization, the concurrency check and the atomic pointer
-- swap that publishing depends on.
--
-- `anon` is granted nothing at all. A shopper reaches a published store through
-- public.resolve_storefront(), which reads revisions through a live publication
-- and can never see a draft.

alter table public.pages enable row level security;
alter table public.page_drafts enable row level security;
alter table public.page_revisions enable row level security;
alter table public.publications enable row level security;

-- ---------------------------------------------------------------------------
-- pages
-- ---------------------------------------------------------------------------

create policy "pages_select_member"
  on public.pages
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- page_drafts
-- ---------------------------------------------------------------------------
-- The draft is the merchant's unpublished work, so it is readable by the whole
-- workspace (a STAFF member may need to see what the page says) but writable
-- only by ADMIN, and only via save_page_draft().

create policy "page_drafts_select_member"
  on public.page_drafts
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- page_revisions
-- ---------------------------------------------------------------------------
-- Read-only to clients in every sense: the immutability trigger refuses updates
-- and deletes even from an owner, and only publish_page() inserts.

create policy "page_revisions_select_member"
  on public.page_revisions
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- publications
-- ---------------------------------------------------------------------------

create policy "publications_select_member"
  on public.publications
  for select
  to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
-- Supabase grants ALL on new public tables by default, so revoke first and grant
-- back narrowly. Order matters: a later narrow grant cannot restrict an existing
-- table-wide one.

revoke all on table public.pages from anon, authenticated;
revoke all on table public.page_drafts from anon, authenticated;
revoke all on table public.page_revisions from anon, authenticated;
revoke all on table public.publications from anon, authenticated;

-- select only, on all four. Every write is an RPC.
grant select on table public.pages to authenticated;
grant select on table public.page_drafts to authenticated;
grant select on table public.page_revisions to authenticated;
grant select on table public.publications to authenticated;

-- The trigger function is never called directly; only the trigger engine invokes
-- it, and that does not require an execute grant.
revoke execute on function public.prevent_revision_mutation() from public, anon, authenticated;
