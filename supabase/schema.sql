-- ============================================================
-- Grievance Portal - database schema (run once in Supabase)
-- Supabase dashboard -> SQL Editor -> New query -> paste -> Run
-- All data is SYNTHETIC demo data (HackFusion 4.0).
-- ============================================================

create extension if not exists vector;

-- ---------- 1. Reference data (loaded from the 3 CSV files) ----------

create table if not exists departments (
  department_id        text primary key,
  department_name      text not null,
  service_scope        text,
  jurisdiction_type    text,
  jurisdiction_mapping text,
  contact_email_demo   text,
  contact_channel      text,
  mock_webhook_id      text,
  is_real_contact      boolean default false,
  notes                text
);

create table if not exists categories (
  category_id               text primary key,
  category                  text not null,
  subcategory               text not null,
  responsible_department_id text references departments(department_id),
  responsible_department    text,
  default_assignee          text,
  sla_days                  int  not null,
  sensitive                 boolean not null,
  identity_hiding           boolean not null,
  default_priority          text,
  auto_resolution_allowed   boolean not null,
  policy_note               text
);

create table if not exists grievance_history (
  grievance_id             text primary key,
  complaint_text           text not null,
  category_id              text references categories(category_id),
  category                 text,
  subcategory              text,
  department_id            text references departments(department_id),
  broad_location_taluka    text,
  broad_location_locality  text,
  submission_date          date,
  resolution_date          date,
  status                   text,
  resolution_text          text,
  citizen_feedback         text,
  priority                 text,
  sla_days                 int,
  sensitive                boolean,
  identity_hiding          boolean,
  resolution_actor         text,
  ai_auto_closed           boolean,
  data_origin              text,
  embedding                vector(768)      -- filled later by the embedding script
);

-- ---------- 2. Application tables ----------

create table if not exists app_users (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  role          text not null check (role in ('citizen','department_staff','officer','supervisor')),
  email         text unique,
  mobile        text unique,
  password_hash text,
  department_id text references departments(department_id),
  created_at    timestamptz default now()
);

create table if not exists incident_groups (
  id           uuid primary key default gen_random_uuid(),
  label        text,
  category_id  text references categories(category_id),
  taluka       text,
  locality     text,
  status       text not null default 'SUGGESTED'
               check (status in ('SUGGESTED','CONFIRMED','REJECTED')),
  confirmed_by uuid references app_users(id),
  created_at   timestamptz default now()
);

create sequence if not exists grievance_ref_seq start 1001;

create table if not exists grievances (
  id                    uuid primary key default gen_random_uuid(),
  ref_no                text unique not null
                        default ('GRV-' || to_char(now(),'YYYY') || '-' || lpad(nextval('grievance_ref_seq')::text, 5, '0')),
  citizen_id            uuid references app_users(id),
  complaint_text        text not null,
  original_language     text,                 -- mr / hi / en
  ai_summary            text,                 -- a recommendation, not a verified fact
  category_id           text references categories(category_id),
  department_id         text references departments(department_id),
  assigned_to           text,
  taluka                text,
  locality              text,
  urgency               text,
  priority              text check (priority in ('LOW','MEDIUM','HIGH','CRITICAL')),
  sentiment             text,
  ai_confidence         numeric(4,3),
  gate_decision         text check (gate_decision in ('AUTO_ALLOWED','HUMAN_REVIEW')),
  gate_reason           text,                 -- exact policy rule applied
  sensitive             boolean not null default false,
  identity_hiding       boolean not null default false,
  possible_invalid      boolean not null default false,  -- AI flag only, never auto-reject
  status                text not null default 'SUBMITTED'
                        check (status in ('SUBMITTED','HUMAN_REVIEW','ASSIGNED','IN_PROGRESS',
                                          'RESOLVED_PENDING_CONFIRMATION','CLOSED','REOPENED')),
  last_status_actor     text,                 -- AI_SYSTEM / officer id / citizen id / department id
  resolution_note       text,
  citizen_response      text check (citizen_response in ('CONFIRMED','DISPUTED')),
  dispute_reason        text,
  reopen_count          int not null default 0,
  incident_id           uuid references incident_groups(id),
  sla_days              int,
  due_at                timestamptz,
  risk_score            numeric(4,3),
  risk_level            text check (risk_level in ('LOW','MEDIUM','HIGH')),
  embedding             vector(768),
  submitted_at          timestamptz default now(),
  resolved_at           timestamptz,
  -- DEFENCE IN DEPTH: the database itself refuses an AI close/resolve of a sensitive case
  constraint no_ai_close_for_sensitive check (
    not (sensitive and status in ('RESOLVED_PENDING_CONFIRMATION','CLOSED')
         and last_status_actor = 'AI_SYSTEM')
  )
);

create table if not exists work_orders (
  id            uuid primary key default gen_random_uuid(),
  grievance_id  uuid references grievances(id),
  department_id text references departments(department_id),
  type          text not null check (type in ('ASSIGNMENT','ESCALATION')),
  status        text not null default 'SENT',
  webhook_id    text,
  payload       jsonb,
  created_at    timestamptz default now()
);

create table if not exists notifications (
  id           uuid primary key default gen_random_uuid(),
  grievance_id uuid references grievances(id),
  channel      text check (channel in ('EMAIL','WHATSAPP','SMS','IN_APP')),
  message      text,
  simulated    boolean not null default true,   -- nothing real is ever sent
  created_at   timestamptz default now()
);

create table if not exists audit_logs (
  id           uuid primary key default gen_random_uuid(),
  grievance_id uuid references grievances(id),
  actor        text not null,          -- 'AI_SYSTEM' or a user id
  actor_type   text check (actor_type in ('AI','HUMAN','CITIZEN','SYSTEM')),
  model        text,
  confidence   numeric(4,3),
  action       text not null,          -- e.g. CLASSIFY, ROUTE, STATUS_CHANGE, DUPLICATE_SUGGESTED
  tool         text,
  policy_rule  text,
  reasoning    text,                   -- short decision summary, no personal data
  details      jsonb,
  created_at   timestamptz default now()
);

create index if not exists idx_grievances_status on grievances(status);
create index if not exists idx_grievances_dept   on grievances(department_id);
create index if not exists idx_audit_grievance   on audit_logs(grievance_id);

-- ---------- 3. Helper: similar past cases (RAG retrieval) ----------

create or replace function match_history(query_embedding vector(768), match_count int default 5)
returns table (
  grievance_id text, complaint_text text, category_id text, department_id text,
  resolution_text text, status text, days_to_resolve int, similarity float
)
language sql stable as $$
  select h.grievance_id, h.complaint_text, h.category_id, h.department_id,
         h.resolution_text, h.status,
         (h.resolution_date - h.submission_date) as days_to_resolve,
         1 - (h.embedding <=> query_embedding) as similarity
  from grievance_history h
  where h.embedding is not null
  order by h.embedding <=> query_embedding
  limit match_count;
$$;

-- ---------- 4. Helper: historical durations (SLA prediction) ----------

create or replace view category_duration_stats with (security_invoker = true) as
select category_id,
       count(*) filter (where resolution_date is not null)                    as resolved_count,
       round(avg(resolution_date - submission_date)::numeric, 1)              as avg_days
from grievance_history
group by category_id;

-- ---------- 5. Security: lock tables from the browser key ----------
-- RLS ON with no policies = the publishable key can read nothing.
-- Only our server code (secret key) touches the database.

alter table departments        enable row level security;
alter table categories         enable row level security;
alter table grievance_history  enable row level security;
alter table app_users          enable row level security;
alter table incident_groups    enable row level security;
alter table grievances         enable row level security;
alter table work_orders        enable row level security;
alter table notifications      enable row level security;
alter table audit_logs         enable row level security;
