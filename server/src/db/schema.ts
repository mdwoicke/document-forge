// SQLite schema for the tables the core area owns (SPEC section 5), plus empty jira_links,
// test_runs and test_results tables so trace and coverage can read them before the jira and
// testing areas fill them. Foreign keys cascade from projects only: other areas insert graph
// rows in orders core cannot predict, so nodes, edges, citations and runs are not chained.

export const SCHEMA = `
create table if not exists users (
  id text primary key,
  username text not null unique collate nocase,
  display_name text not null,
  role text not null check (role in ('admin','author','reviewer','viewer')),
  password_hash text not null,
  created_at text not null,
  disabled integer not null default 0
);

create table if not exists sessions (
  id text primary key,            -- sha256 of the cookie token
  user_id text not null references users(id) on delete cascade,
  created_at text not null,
  expires_at integer not null      -- epoch ms
);
create index if not exists sessions_user on sessions(user_id);

create table if not exists secrets (
  name text primary key,
  iv text not null,
  tag text not null,
  ciphertext text not null,
  updated_at text not null
);

create table if not exists settings (
  key text primary key,
  value text not null
);

create table if not exists projects (
  id text primary key,
  key text not null unique collate nocase,
  name text not null,
  description text not null default '',
  created_at text not null,
  updated_at text not null,
  created_by text not null,
  settings text not null,
  sample integer not null default 0
);

create table if not exists source_docs (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  name text not null,
  doc_type text not null,
  doc_type_confidence real not null default 0,
  format text not null,
  current_version integer not null default 0,
  created_at text not null,
  is_primary integer not null default 0
);
create index if not exists source_docs_project on source_docs(project_id);

create table if not exists source_doc_versions (
  id text primary key,
  doc_id text not null,
  version integer not null,
  file_name text not null,
  sha256 text not null,
  bytes integer not null,
  uploaded_by text not null,
  uploaded_at text not null,
  outline text not null,
  sentence_count integer not null,
  scrub text not null,
  parse_warnings text not null,
  raw_path text,
  unique (doc_id, version)
);

create table if not exists sentences (
  id text primary key,
  doc_id text not null,
  doc_version_id text not null,
  idx integer not null,
  section_path text not null,
  kind text not null,
  text text not null,
  hash text not null,
  table_json text
);
create index if not exists sentences_version on sentences(doc_version_id, idx);

create table if not exists nodes (
  project_id text not null references projects(id) on delete cascade,
  id text not null,
  kind text not null,
  title text not null,
  data text not null,
  status text not null default 'draft',
  origin text not null default 'generated',
  confidence text not null default 'medium',
  assumption integer not null default 0,
  human_edited integer not null default 0,
  stale_reason text,
  stage text not null,
  run_id text,
  rev integer not null default 1,
  created_at text not null,
  updated_at text not null,
  updated_by text not null,
  primary key (project_id, id)
);
create index if not exists nodes_kind on nodes(project_id, kind);

create table if not exists node_history (
  project_id text not null references projects(id) on delete cascade,
  id text not null,
  rev integer not null,
  snapshot text not null,
  at text not null,
  by text not null,
  primary key (project_id, id, rev)
);

-- An item removed for good by deleteNode, as it last stood (Project rewind). Numbers are reused, so one id can have several
-- rows; revisions keeps this holder's own history, which a later holder of the same number would overwrite.
create table if not exists node_tombstones (
  seq integer primary key,
  project_id text not null references projects(id) on delete cascade,
  id text not null,
  snapshot text not null,
  revisions text not null default '[]',
  created_at text not null,
  deleted_at text not null
);
create index if not exists node_tombstones_project on node_tombstones(project_id, id);

create table if not exists citations (
  project_id text not null references projects(id) on delete cascade,
  node_id text not null,
  sentence_id text not null,
  quote text,
  ord integer not null default 0
);
create index if not exists citations_node on citations(project_id, node_id);

create table if not exists edges (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  from_id text not null,
  to_id text not null,
  type text not null,
  note text,
  created_at text not null,
  unique (project_id, from_id, to_id, type)
);
create index if not exists edges_from on edges(project_id, from_id);
create index if not exists edges_to on edges(project_id, to_id);

-- One row when a link is made and one when it is removed (Project rewind). created_at is when the link itself was made.
create table if not exists edge_history (
  seq integer primary key,
  project_id text not null references projects(id) on delete cascade,
  edge_id text not null,
  from_id text not null,
  to_id text not null,
  type text not null,
  op text not null check (op in ('add','remove')),
  created_at text not null,
  at text not null
);
create index if not exists edge_history_project on edge_history(project_id, edge_id);

create table if not exists stages (
  project_id text not null references projects(id) on delete cascade,
  stage text not null,
  state text not null,
  approved_by text,
  approved_at text,
  error text,
  last_run_id text,
  primary key (project_id, stage)
);

create table if not exists runs (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  stage text not null,
  status text not null,
  started_at text not null,
  data text not null
);
create index if not exists runs_project on runs(project_id, stage);

create table if not exists audit (
  id text primary key,
  at text not null,
  user_id text not null,
  user_name text not null,
  project_id text,
  action text not null,
  target text,
  detail text,
  model text,
  prompt_version text
);
create index if not exists audit_project on audit(project_id, at);

create table if not exists jira_links (
  project_id text not null references projects(id) on delete cascade,
  node_id text not null,
  jira_key text not null,
  jira_id text,
  pushed_hash text,
  primary key (project_id, node_id)
);

create table if not exists test_runs (
  id text primary key,
  project_id text not null references projects(id) on delete cascade,
  source text not null default 'upload',
  format text not null default 'junit',
  label text not null default '',
  ran_at text not null,
  total integer not null default 0,
  passed integer not null default 0,
  failed integer not null default 0,
  skipped integer not null default 0,
  blocked integer not null default 0,
  unmatched integer not null default 0,
  data text
);

create table if not exists test_results (
  id text primary key,
  run_id text not null,
  project_id text,                 -- optional: the results area resolves the project through test_runs
  test_id text,
  name text not null,
  status text not null,
  duration_ms integer not null default 0,
  message text,
  ran_at text not null
);
create index if not exists test_results_test on test_results(test_id, ran_at);
create index if not exists test_results_run on test_results(run_id);
`;
