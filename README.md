# ReachInbox Email Scheduler

A TypeScript email scheduling app with a React dashboard, an Express API, PostgreSQL, BullMQ on Redis, and Ethereal Email for safe SMTP testing. Elasticsearch can index email content for search; PostgreSQL search remains available as a fallback.

## Requirements

- Node.js 20 or newer and npm
- PostgreSQL
- Redis
- Elasticsearch (optional; PostgreSQL fallback search is used when it is not configured)
- Docker Desktop is a convenient way to run the local data services, but it is not required if PostgreSQL and Redis are already running locally or remotely

## Local setup

1. Copy `.env.example` to `.env` in the repository root. On PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Set the database and Redis URLs in `.env`. The sample values match the services in `docker-compose.yml`.
3. Start PostgreSQL, Redis, and optionally Elasticsearch. With Docker Desktop:

   ```sh
   docker compose up -d postgres redis elasticsearch
   ```

   If Docker is unavailable, start equivalent services yourself and update `DATABASE_URL`, `REDIS_URL`, and `ELASTICSEARCH_URL` as needed. PostgreSQL and Redis are required; Elasticsearch is optional.

4. From the repository root, install dependencies and prepare the database:

   ```sh
   npm install
   npm run db:generate
   npm run db:migrate
   ```

   `db:migrate` uses Prisma's development migration flow. If Prisma detects schema drift, it may offer to reset the development database; reset deletes its data. For a production database, use `prisma migrate deploy` and never use `migrate reset`.

5. Run the complete app, or run each part in its own terminal:

   ```sh
   # One command starts the API, worker, and frontend
   npm run dev

   # Or use separate terminals from the repository root
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```

6. Open the frontend at <http://localhost:5173>. The Express API listens at <http://localhost:4000>. If queue dashboard credentials are set, Bull Board is at <http://localhost:4000/admin/queues>.

## Environment variables

`.env.example` documents every supported variable. The main settings are:

| Variable | Purpose | Local example/default |
| --- | --- | --- |
| `NODE_ENV` | Runtime mode; enables secure session cookies in production | `development` |
| `PORT` | Express API port | `4000` |
| `WEB_ORIGIN` | Exact frontend origin allowed by credentialed CORS and used after OAuth | `http://localhost:5173` |
| `API_ORIGIN` | Public API origin | `http://localhost:4000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://reachinbox:reachinbox@localhost:5432/reachinbox?schema=public` |
| `REDIS_URL` | Redis connection used by BullMQ and shared rate counters | `redis://localhost:6379` |
| `ELASTICSEARCH_URL` | Elasticsearch endpoint for indexing/search; omit to use PostgreSQL search fallback | `http://localhost:9200` |
| `SESSION_SECRET` | Secret used to sign login cookies; use a long, random value | Set your own |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth web client credentials | Empty until configured |
| `GOOGLE_CALLBACK_URL` | Exact Google OAuth callback URL | `http://localhost:4000/auth/google/callback` |
| `EMAIL_MIN_DELAY_MS` | Minimum spacing between sends | `2000` (2 seconds) |
| `MAX_EMAILS_PER_HOUR_PER_SENDER` | Default hourly cap for each sender | `200` |
| `WORKER_CONCURRENCY` | Number of jobs one worker process can handle concurrently | `10` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Optional explicit SMTP settings; leave host/user/pass empty for automatic Ethereal setup | See Ethereal section |
| `QUEUE_DASHBOARD_USER`, `QUEUE_DASHBOARD_PASSWORD` | Optional Basic Auth credentials for Bull Board | Set both to enable it |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_CALLBACK_URL` | Optional Slack OAuth backend configuration | Empty unless used |

Do not commit `.env`. The repository `.gitignore` excludes it. In hosted environments, add secrets through the host's environment-variable settings.

## Ethereal Email setup

The worker uses Nodemailer and Ethereal, a fake SMTP service. Messages are captured for preview and are **not delivered to real recipients**. See [Nodemailer's Ethereal testing guide](https://nodemailer.com/guides/testing-with-ethereal).

### Automatic setup

For local development, leave `SMTP_HOST`, `SMTP_USER`, and `SMTP_PASS` blank. When the worker first sends an email, it creates an Ethereal test account automatically. The worker logs the Ethereal preview URL after each send. Open that URL to inspect the message, HTML body, and attachments.

Each new worker process may create a new temporary test account. To keep messages in the same Ethereal mailbox across restarts, create or use a saved Ethereal account and configure all of these variables:

```dotenv
SMTP_HOST=smtp.ethereal.email
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-ethereal-username
SMTP_PASS=your-ethereal-password
```

Use the SMTP credentials issued by Ethereal for `SMTP_USER` and `SMTP_PASS`. Keep them private. The `From` sender chosen in the compose screen is the message's visible sender; it does not turn Ethereal into a real delivery provider.

## Architecture overview

```mermaid
flowchart LR
  UI[React dashboard] -->|REST, session cookie| API[Express API]
  API -->|transaction: emails + outbox| DB[(PostgreSQL)]
  DB -->|unpublished outbox rows| Dispatcher[Outbox dispatcher]
  Dispatcher -->|delayed jobs, job ID = email ID| Redis[(Redis / BullMQ)]
  Redis --> Worker[BullMQ worker]
  Worker -->|status updates| DB
  Worker -->|atomic rate counters and send slots| Redis
  Worker --> SMTP[Ethereal SMTP]
  Worker --> ES[(Elasticsearch, optional)]
  API -->|search; PostgreSQL fallback| ES
```

The API stores email records and outbox rows in PostgreSQL. The dispatcher publishes outbox rows to BullMQ as delayed jobs in Redis. The worker consumes those jobs, enforces rate limits, sends through SMTP, and writes the final state back to PostgreSQL. Elasticsearch indexes email content for account-scoped search when configured. The API also exposes Bull Board for live queue visibility when credentials are configured.

## Scheduling and delivery

1. `POST /api/emails/schedule` validates the request and creates one PostgreSQL email record per recipient, plus outbox rows, in a transaction.
2. The outbox dispatcher polls for unpublished rows and adds BullMQ jobs with the requested start time as a delay. Jobs use the email record ID as their BullMQ job ID. Repeated requests can also send an `Idempotency-Key`; the dashboard creates one for each schedule action.
3. The worker checks the email state, atomically reserves send capacity in Redis, and sends the message through SMTP when allowed.
4. The worker updates the email to `sent` or, after retries are exhausted, `failed`. Queue jobs use up to five attempts with exponential backoff.

The compose screen supports one or many recipients. CSV and text lead lists are parsed in the browser. A schedule start time, delay between recipients, and optional batch hourly limit are sent to the API. Uploaded attachments are stored once per batch in PostgreSQL and reused for each recipient's message.

## Persistence across process restarts

- PostgreSQL is the source of truth for email data and send status. Scheduling records and outbox rows are committed together, so an API or worker restart does not erase the scheduled emails.
- Redis holds BullMQ delayed jobs and queue state. Keep Redis persistence enabled in local Docker or use a managed Redis service with persistence/backups for hosted use. The local Compose Redis service uses append-only persistence and a named volume.
- The API and worker start the outbox dispatcher. Unpublished outbox rows are retried after a restart. BullMQ job IDs use the email ID, which prevents two copies of the same job from being added while the existing job remains in Redis.
- The worker skips emails already marked sent/failed and emails moved to Trash. Routine API/worker restarts therefore resume pending work instead of recreating the schedule from scratch.

SMTP does not share a transaction with PostgreSQL. If SMTP accepts a message but the worker loses its connection before it records `sent`, a retry can send a duplicate. Strict exactly-once delivery needs provider idempotency or delivery reconciliation.

## Rate limiting and concurrency

- `WORKER_CONCURRENCY` sets the per-process BullMQ worker concurrency (default `10`). Multiple workers can process jobs in parallel.
- The worker uses a Redis Lua script to atomically reserve hourly counters and send-spacing slots across worker processes. It applies both a shared global minimum spacing and a per-sender spacing; `EMAIL_MIN_DELAY_MS` defaults to 2 seconds. The requested delay in a compose batch can increase that spacing.
- `MAX_EMAILS_PER_HOUR_PER_SENDER` sets the shared default hourly cap per sender (default `200`). A compose request's hourly limit is an additional per-batch cap and cannot exceed the configured per-sender cap.
- When a sender or batch reaches its cap, the worker moves the job to the next available hourly window in BullMQ. It does not discard the email. Redis-backed counters coordinate multiple workers and instances.
- With 1,000 emails scheduled together, PostgreSQL stores one row per recipient, Redis holds delayed queue jobs, worker concurrency bounds active processing, and spacing/hourly limits spread sends over time.

The hourly and spacing counters live in Redis; a Redis data loss without a usable persistence backup can lose queue/rate-limit state. Use persistent Redis storage for any shared or hosted environment.

## Implemented features

### Backend

- TypeScript Express API for scheduling, email lists/details, authentication, and health checks.
- PostgreSQL persistence with Prisma migrations and transactional email/outbox writes.
- BullMQ delayed scheduling backed by Redis, idempotent job IDs, retry/backoff, and a persisted outbox dispatcher.
- Configurable worker concurrency, shared minimum send spacing, per-sender hourly cap, and optional per-batch cap, coordinated with Redis.
- Ethereal test SMTP with per-send preview URLs; optional explicit SMTP credentials through environment variables.
- Elasticsearch indexing and search when configured, with PostgreSQL search fallback.
- Protected Bull Board queue dashboard when both queue dashboard credentials are set.
- Slack OAuth and rate-limit notification API code remains available, but the current dashboard does not expose a Slack connect control.

### Frontend

- React and TypeScript dashboard with Google sign-in and email/password login.
- Sidebar navigation for Scheduled, Sent, Archived, and Trash, with Scheduled/Sent counts.
- Compose form with sender, recipients, subject, rich-text body, CSV/text lead upload, recipient count, file attachments, start time, delay, and hourly cap.
- Scheduled and sent/failed email lists with loading and empty states, search, starred-only filter, and pagination.
- Email detail view with star, archive/unarchive, move-to-Trash, and restore actions.
- Account dropdown with user name, email, avatar, and logout; inline errors and success messages.

## Useful API routes

- `GET /health` — database health check.
- `GET /auth/google`, `GET /auth/google/callback` — Google OAuth flow.
- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` — email/password authentication and session.
- `POST /api/emails/schedule` — schedule emails and attachments.
- `GET /api/emails` — list and search emails; supports `status`, `folder`, `q`, `starred`, `limit`, and `cursor` query parameters.
- `GET /api/emails/:id`, `PATCH /api/emails/:id`, `POST /api/emails/:id/trash`, `POST /api/emails/:id/restore` — email details and actions.
- `GET /admin/queues` — Bull Board when configured with Basic Auth credentials.

## Google sign-in setup

Create an OAuth 2.0 **Web application** client in Google Cloud Console. Set the consent screen to external access. For local development, add this authorized redirect URI:

```text
http://localhost:4000/auth/google/callback
```

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` in `.env`. Google testing mode only permits listed test users; publish the consent screen to allow all Google accounts. For a hosted app, add the exact production callback URL to the Google OAuth client and update `GOOGLE_CALLBACK_URL`, `API_ORIGIN`, and `WEB_ORIGIN`.

## Queue dashboard

Set both `QUEUE_DASHBOARD_USER` and `QUEUE_DASHBOARD_PASSWORD` to mount the Bull Board route at `/admin/queues`. Protect it with HTTPS and restrict access before exposing it outside a development environment.
