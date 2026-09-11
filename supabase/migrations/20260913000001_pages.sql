-- Pages, drafts, revisions and publications.
--
-- A store has exactly one page ('main'). That page has one mutable draft and any
-- number of immutable revisions; a publication is a pointer to one revision and
-- is what the public storefront renders.
--
-- The separation exists so a merchant can edit freely without any of it being
-- visible to shoppers until they publish, and so a previously published page can
-- be restored without reconstructing it.

create type public.publication_kind as enum ('PUBLISH', 'ROLLBACK');

create table public.pages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  -- Only 'main' exists today. Named so a future multi-page store needs no
  -- migration to the rows that already exist.
  key text not null default 'main',
  -- The single pointer the storefront read path follows. Set atomically by
  -- publish_page(), never by a client.
  current_publication_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint pages_store_key_unique unique (store_id, key),
  constraint pages_key_format check (key ~ '^[a-z][a-z0-9_-]{0,31}$')
);

create index pages_workspace_idx on public.pages (workspace_id);
create index pages_store_idx on public.pages (store_id);

create trigger pages_set_updated_at
  before update on public.pages
  for each row
  execute function public.set_updated_at();

create table public.page_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  page_id uuid not null references public.pages (id) on delete cascade,
  -- The page document: { schemaVersion, sections: [...] }.
  --
  -- Deliberately unvalidated here. The section registry is compiled code, so the
  -- database cannot tell a real component key from a fabricated one — that check
  -- belongs in TypeScript. See lib/sections/validate.ts. What the database does
  -- enforce is structural (below) and that only admins write it.
  document jsonb not null default '{"schemaVersion": 1, "sections": []}'::jsonb,
  schema_version integer not null default 1,
  -- Bumped on every save. Clients send the revision they last saw, which is how
  -- two browser sessions cannot silently overwrite each other.
  revision integer not null default 0,
  updated_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint page_drafts_one_per_page unique (page_id),
  constraint page_drafts_revision_non_negative check (revision >= 0),
  constraint page_drafts_schema_version_positive check (schema_version >= 1),
  constraint page_drafts_document_is_object check (jsonb_typeof(document) = 'object'),
  constraint page_drafts_document_has_sections check (
    jsonb_typeof(document -> 'sections') = 'array'
  ),
  -- A ceiling on document size and section count. Not a product rule so much as
  -- a blast radius limit: an unbounded document would be stored, revalidated and
  -- rendered on every request.
  constraint page_drafts_section_count check (
    jsonb_array_length(document -> 'sections') <= 100
  ),
  constraint page_drafts_document_size check (pg_column_size(document) <= 1048576)
);

create index page_drafts_workspace_idx on public.page_drafts (workspace_id);
create index page_drafts_store_idx on public.page_drafts (store_id);

create trigger page_drafts_set_updated_at
  before update on public.page_drafts
  for each row
  execute function public.set_updated_at();

create table public.page_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  page_id uuid not null references public.pages (id) on delete cascade,
  document jsonb not null,
  schema_version integer not null,
  -- md5 of the document, so publishing an unchanged draft is recognisable as a
  -- no-op instead of piling up identical revisions. jsonb orders keys
  -- canonically, which is what makes the text form stable.
  content_hash text not null,
  -- The draft revision this snapshot came from, for support and history. Null
  -- for a revision created by rollback, which copies an existing one.
  source_draft_revision integer,
  created_by uuid references public.profiles (id) on delete set null,
  -- No updated_at: a revision is never edited.
  created_at timestamptz not null default now(),

  constraint page_revisions_document_is_object check (jsonb_typeof(document) = 'object'),
  constraint page_revisions_schema_version_positive check (schema_version >= 1)
);

create index page_revisions_page_idx
  on public.page_revisions (page_id, created_at desc);
create index page_revisions_workspace_idx on public.page_revisions (workspace_id);

-- Published revisions never change (plan/architecture.md, invariant 3). A
-- trigger rather than a convention, so a future code path, an operator query or
-- a bug cannot rewrite what a shopper was served.
--
-- UPDATE only. DELETE is deliberately left permitted because revisions are
-- removed by cascade when their store or workspace is deleted, and blocking it
-- would make deleting a workspace fail. A client still cannot delete a revision:
-- the only grant on this table is SELECT.
create or replace function public.prevent_revision_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception 'Page revisions are immutable and cannot be edited'
    using errcode = 'P0012',
          hint = 'Publish a new revision instead of changing this one.';
end;
$$;

create trigger page_revisions_immutable
  before update on public.page_revisions
  for each row
  execute function public.prevent_revision_mutation();

create table public.publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  store_id uuid not null references public.stores (id) on delete cascade,
  page_id uuid not null references public.pages (id) on delete cascade,
  -- NO ACTION rather than RESTRICT: a revision that has been published must not
  -- be deleted out from under its publication, but deleting a whole store has to
  -- succeed. NO ACTION checks at the end of the statement, so the sibling
  -- cascade that removes the publications lets the delete through; RESTRICT
  -- would fire immediately and fail the whole operation.
  revision_id uuid not null references public.page_revisions (id) on delete no action,
  -- Monotonic per page. Gives history a stable order and makes "the previous
  -- publication" well defined for rollback.
  sequence integer not null,
  kind public.publication_kind not null default 'PUBLISH',
  published_by uuid references public.profiles (id) on delete set null,
  published_at timestamptz not null default now(),
  retired_at timestamptz,

  constraint publications_sequence_positive check (sequence >= 1),
  constraint publications_page_sequence_unique unique (page_id, sequence)
);

create index publications_page_idx
  on public.publications (page_id, sequence desc);
create index publications_store_idx on public.publications (store_id);
create index publications_revision_idx on public.publications (revision_id);

-- At most one live publication per page. Retiring the previous one and
-- inserting the next happen in the same transaction, and this index is what
-- makes a mistake in that ordering fail loudly instead of leaving two pages
-- live at once.
create unique index publications_one_active_per_page
  on public.publications (page_id)
  where retired_at is null;

-- The forward reference: pages points at its current publication, which is
-- created after the page exists. Added here because pages.current_publication_id
-- and publications.page_id are mutually referential.
alter table public.pages
  add constraint pages_current_publication_fk
  foreign key (current_publication_id) references public.publications (id)
  on delete set null;
