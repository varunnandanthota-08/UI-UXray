# UI-UXray — Barabari Design Evaluation & LMS Platform

UI-UXray is an evidence-first, AI-assisted academic evaluation platform for UI/UX design cohorts. Facilitators manage courses, rubrics, assignments, batch AI pre-evaluations, manual grading, and re-evaluation appeals, while students submit Figma/FigJam deliverables, review feedback, and submit formal appeals.

## Architecture & Tech Stack
- **Frontend:** React 19, Vite 8, Tailwind CSS, React Router, Axios (`frontend/`), with route-level lazy loading (`React.lazy` + `Suspense`).
- **Backend API & Worker:** Node.js, Express 5, Mongoose 8, JWT (`HS256` with `jti` + `tokenVersion` revocation), built-in `zlib` gzip compression, and an in-process persistent `BatchWorker` backed by MongoDB `BatchJob` & `ProcessingLease` fencing (`backend/`).
- **Database:** MongoDB Atlas / MongoDB 8.0 (`autoIndex: false`; explicit migration via `backend/scripts/migrateIndexes.js`).
- **Evidence & AI:** Figma REST API (`figmaInspector.js`), custom Figma Desktop Evidence Plugin (`figma-evidence-plugin/`), and Google Gemini (`gemini-3.5-flash-lite` primary / `gemini-3.1-flash-lite` fallback) with deterministic rubric scoring (`rubricScorer.js` + `gradeValidationService.js`).

## Implemented Workflows
- **Authentication & RBAC:** Student public registration (`POST /api/auth/register`), role-isolated JWT login (`POST /api/auth/login`), account active checks, and `logout` / `logout-all` token revocation. Public facilitator registration is blocked (`HTTP 403`).
- **Assignments & Rubrics:** Course/unit/cohort-scoped assignments linked to rubrics with integer, half-mark, or decimal scoring precision and protection against breaking edits after approved evaluations.
- **Submissions & Evidence Acquisition:** Validated Figma Design / FigJam URLs, persistent REST evidence cache (4-image support, bounded in-memory + MongoDB TTL), `FigmaRateLimitState` cooldown persistence, and facilitator-uploaded `.json`/`.zip` plugin evidence packages with SHA-256 manifest, ZIP-bomb/PNG validation, and evidence revision tracking.
- **Evidence-First AI Evaluation & Grading:** Structured `VERIFIED_CONTENT` / `VERIFIED_EMPTY` / `INACCESSIBLE` / `INSPECTION_UNAVAILABLE` states, `null` vs `0` distinction, evidence ledger grounding, and mandatory human facilitator approval (`finalMarks` server-authoritative).
- **Persistent Batch Worker:** `BatchJob` queue with `BatchJob.bulkWrite` scheduling, atomic lease claiming (`1..3` bounded concurrency, default `1`), crash recovery, `POST /api/batches/:id/start|pause|resume|retry`, and `GET /api/batches/:id/progress` polling.
- **Re-Evaluation Appeals:** Anti-anchored AI reassessment, transactional resolution, immutable `Evaluation.versions` history, and `rubricSnapshot` preservation.

## Local Installation & Startup
```powershell
# Backend
cd backend
npm install
copy .env.example .env   # Configure MONGODB_URI, JWT_SECRET (>=32 bytes), GEMINI_API_KEY, FIGMA_ACCESS_TOKEN
node scripts/migrateIndexes.js --dry-run
node scripts/migrateIndexes.js --apply
npm start                # Starts API server (port 5000) + BatchWorker after index verification

# Frontend
cd frontend
npm install
copy .env.example .env   # Configure VITE_API_BASE_URL=http://localhost:5000/api
npm run dev              # Development server on http://localhost:5173
```

## Facilitator Account Provisioning
Public registration is strictly limited to `student` accounts. Provision facilitators directly via an authorized admin database script or MongoDB shell with a bcrypt-hashed password (`bcryptjs`, cost >= 10), `role: 'facilitator'`, `isActive: true`, and appropriate `courseId` / `cohort` / `enrolledCourseIds`.

## Environment Variables
See [`backend/.env.example`](backend/.env.example) and [`frontend/.env.example`](frontend/.env.example).
Required in production:
- `NODE_ENV=production`
- `MONGODB_URI`, `JWT_SECRET` (cryptographically random >= 32 bytes), `CORS_ALLOWED_ORIGINS` (explicit HTTPS origins)
- `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`
- `FIGMA_ACCESS_TOKEN`
- `BATCH_WORKER_ENABLED=true`, `BATCH_WORKER_CONCURRENCY=1`
- `TRUST_PROXY=1` (when behind a single reverse proxy / load balancer)

## Custom Figma Evidence Plugin
1. Open Figma Desktop -> **Plugins -> Development -> Import plugin from manifest...**
2. Select `figma-evidence-plugin/manifest.json` (`code.js` + `ui.html`).
3. Run the plugin on the target Figma Design / FigJam file, export the `.json` or `.zip` package, and upload it from the facilitator evaluation/batch view. Uploaded plugin evidence is marked explicitly as `figma_plugin_json` (never mislabelled as live Figma REST inspection).

## Testing & Verification Commands
```powershell
# Backend full regression suite (297 tests)
cd backend; npm test

# Offline AI evaluation benchmark (zero live API quota)
cd backend; node scripts/runBenchmark.js --report

# Index migration check
cd backend; node scripts/migrateIndexes.js --dry-run

# Frontend lint & production build
cd frontend; npm run lint; npm run build
```

## Production Deployment & Known Limitations
- **Recommended Topology:** Static CDN/host for `frontend/dist` (`SPA` fallback to `index.html`), continuously running Node.js host for `backend/server.js` (to keep `BatchWorker` active without serverless sleep), HTTPS/TLS termination, and MongoDB Atlas with automated backups/point-in-time recovery.
- **Known Limitations:**
  - Rate-limiting (`rateLimitMiddleware.js`), Figma in-flight deduplication, and `memoryCooldown` have process-local state; keep single-instance worker deployment or add shared store before scaling horizontally.
  - Independent human-labelled AI accuracy validation (`human-labelled` dataset) and live Chrome DevTools E2E UI acceptance remain pending.
  - Concurrent WAN load tests against remote MongoDB Atlas exceeded `500 ms` p95 read latency; deploy backend compute in the same cloud region as MongoDB Atlas and benchmark before production launch.
  - Remove or disable demo credential autofill banners prior to public production rollout.
