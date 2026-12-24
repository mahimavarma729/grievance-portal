# PROJECT BRIEF - Agentic AI Grievance Redressal (HackFusion 4.0)

Read this file fully before every task. Follow the rules exactly.

## Goal

A web app where citizens submit and track grievances by chat (text + voice; Marathi, Hindi, English),
an AI agent pipeline structures, checks, routes and monitors them, and human officers review risky cases.
All data is SYNTHETIC demo data (Nanded district scenario). Show a "Demo / synthetic data" banner.
Never use the Indian national emblem or real government logos.

## Tech stack (free tier only)

- Next.js (App Router, TypeScript, Tailwind). There is no src folder: pages and API routes are in app/, shared code in lib/. Frontend and API routes in one project.
- Supabase Postgres (+ pgvector). The DATABASE IS ONLY ACCESSED FROM SERVER CODE (API routes) with SUPABASE_SECRET_KEY.
  The browser never talks to the database directly. Tables have RLS on with no policies.
- Gemini API (@google/genai) for: structured extraction, sentiment, summaries, embeddings (768 dimensions), function calling.
- Langfuse for tracing every agent step. Keys are in .env.local. NEVER hard-code or print keys.
- Mock webhooks: our own route /api/mock-webhook that stores the call. Notifications are SIMULATED (database rows + on-screen panel). Never send real email/WhatsApp.

## Users and roles (demo accounts in table app_users)

- citizen: mobile + demo OTP 123456. Sees only own grievances.
- department_staff: email + password. Sees grievances assigned to own department, marks In Progress / Completed with remarks.
- officer (grievance inspector): sees all, reviews human-queue cases, confirms duplicate groups, can close as invalid WITH a written reason.
- supervisor: officer rights + SLA alerts, escalation, department bottleneck view, full audit log.
  Check the role on the SERVER in every API route, not only in the UI.

## Status flow

SUBMITTED -> (HUMAN_REVIEW or ASSIGNED) -> IN_PROGRESS -> RESOLVED_PENDING_CONFIRMATION -> CLOSED
Citizen says "not fixed" -> REOPENED (reopen_count + 1, priority raised, goes to human review).

## Agent pipeline (every step is traced in Langfuse and written to audit_logs)

1. Intake Agent: text/voice complaint in mr/hi/en -> JSON {category_id suggestion, description, taluka, locality, urgency, sentiment, missing_details, language, confidence}.
   The citizen sees this DRAFT and must press Confirm before the grievance is created.
2. RAG retrieval: embed complaint, call SQL function match_history(embedding, 5). Results are SUPPORTING EVIDENCE only.
3. Policy Gate (PLAIN CODE, not the AI): read the row from `categories` for the category_id.
   - If sensitive = true OR identity_hiding = true OR auto_resolution_allowed = false OR ai_confidence < 0.80
     -> gate_decision = HUMAN_REVIEW, status HUMAN_REVIEW.
   - Otherwise AUTO_ALLOWED.
   - Always store the exact rule text in gate_reason. Never hard-code a list of sensitive categories; always read the flags from the table.
4. Duplicate detection: same-meaning (embedding similarity) + same taluka/locality + within 48 hours -> create an incident_groups row with status SUGGESTED.
   NEVER merge silently. Every grievance keeps its own ref_no, status and notifications. A human officer confirms the group.
5. SLA risk: expected_days = avg_days from view category_duration_stats (or the nearest similar cases). Compare with sla_days.
   If expected_days > sla_days -> risk HIGH; raise an alert when elapsed time >= 40% of sla_days. Show the reason.
6. Tools (server functions the agent may call): assign_department, update_status, send_webhook (work order), send_notification (simulated), create_incident_group, escalate.
   Safety checks live INSIDE the tool code: close/resolve tools must REFUSE sensitive cases and cases not allowed for auto-resolution.
   (The database also has a constraint that blocks an AI close of a sensitive case.)

## Hard rules (non-negotiable)

- NEVER auto-close or auto-resolve a sensitive grievance.
- NEVER auto-reject a grievance and never decide legal liability. Possible spam/invalid is only a FLAG (possible_invalid) for a human officer.
- AI summaries, risk scores and retrieved cases are RECOMMENDATIONS, not verified facts. Label them so in the UI.
- Priority reflects severity, urgency and affected population, not just the number of reports.
- Every AI action writes an audit_logs row: actor 'AI_SYSTEM', model, confidence, timestamp, action, tool, policy_rule, short reasoning. No personal data in reasoning.
- Public dashboards show anonymised aggregates only: no names, mobile numbers or precise locations.
- Identity-hiding cases: hide the citizen's name and mobile from everyone except the assigned human officer.
- Citizen can confirm or dispute a resolution; a dispute reopens the case automatically.
- The system must not depend on the sample data: read categories/departments from the database tables, so the CSVs can be swapped (e.g. a college version).

## UI to build

1. Citizen portal: landing (language switch EN/MR/HI, MahaDBT-style clean government look), chat to submit, track by ref_no, status timeline, Confirm/Dispute buttons, larger-text toggle.
2. Officer/Supervisor portal: queue table (AI summary, sentiment, confidence, gate reason, SLA badge), detail page (similar cases, duplicate group, audit log), duplicate groups page, SLA/escalation alerts, bottleneck chart.
3. Department desk: assigned list, Start work, Mark completed (remarks required).
4. (Optional, last) Public anonymised dashboard.

## Code style

TypeScript, small files, one feature at a time, clear comments for a beginner, no unused libraries. After each task, tell me exactly which files you created or changed and how to test.
