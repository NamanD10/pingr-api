# Pingr — API

Pingr is a hosted webhook and cron scheduler for developers. Give it a URL, an HTTP method and a schedule (run now, run once at a set time, or on a cron pattern), and it calls that URL reliably, retries when the request fails, and keeps a log of every execution.

This repo is the backend: the REST API, the BullMQ workers that make the HTTP calls, and the database layer. The dashboard lives in the [frontend repo](<https://github.com/NamanD10/job-scheduler-frontend>).

**Live:** [pingr.namandubey.in](https://pingr.namandubey.in) — use the **Demo sign in** button to look around without creating an account.

Pingr started life as TaskSmith, a BullMQ and Redis task queue, and grew into a multi-user hosted product with authentication, per-user dashboards, execution logging, failure alerts and SSRF protection.

![Pingr dashboard](docs/dashboard.png)

# Use Cases

- Delayed or scheduled webhook delivery
- Uptime and health-check pings against an API
- Cron-triggered calls such as nightly syncs, reports and cleanup jobs against your own services
- Any "hit this URL on a schedule, with retries and a log" workflow

# Features

- **Flexible scheduling**: immediate, delayed (`scheduledAt`) or recurring (cron pattern) HTTP calls. A task is one or the other, never both.
- **Full request control**: target URL, method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`), custom headers, and a JSON or raw string body.
- **Priority queues**: priority 1 to 3, where 1 is processed first.
- **Retries with exponential backoff**: calls that fail at the network level (DNS failure, timeout, connection error) are retried up to 3 times with exponential backoff.
- **Execution logging**: every call is recorded with status code, duration and timestamp. Non-2xx responses also keep a truncated body and the response headers; network failures keep the error code and message.
- **Failure alerts**: when a task fails for good, the owner gets an email (via Resend) with the task title, target URL and a link to its history.
- **Authentication**: email and password, plus GitHub and Google OAuth, handled by better-auth. Every task and execution is scoped to its owner.
- **Per-user stats**: task counts by type, success rate, average response time, executions in the last 24 hours, recent executions and upcoming runs.
- **SSRF protection**: targets that point at or resolve to localhost, private or other non-public addresses are blocked, and redirects are never followed.
- **Concurrent workers**: 4 BullMQ workers with a concurrency of 5 each, so up to 20 jobs run at once.
- **Persistent storage**: tasks, executions and auth data live in PostgreSQL.

# Tech Stack

- **Runtime and framework:** Node.js, Express, TypeScript
- **Database:** PostgreSQL with Drizzle ORM
- **Queue:** Redis with BullMQ
- **Auth:** better-auth (email and password, GitHub and Google OAuth)
- **Validation:** Zod
- **HTTP dispatch:** Axios
- **Cron parsing:** cron-parser
- **Email:** Resend
- **Hosting:** a single VPS for the API, workers, Redis and PostgreSQL; the frontend is on Vercel

# Architecture

## Code flow

```mermaid
flowchart TB
    Client["Client / Frontend"]

    subgraph API["Request path (Express)"]
        Auth["/api/auth/*<br/>better-auth<br/>email, GitHub, Google"]
        MW["requireAuth<br/>session check, 401 if missing"]
        Routes["/tasks, /stats, /queue routers"]
        Validate["validate with Zod taskSchema<br/>http/https only, private hosts rejected"]
        Create["createTaskHandler"]
        Insert["Insert task row<br/>PostgreSQL via Drizzle"]
        Type{"Task type?"}
        Imm["addImmediateJob"]
        Sch["addScheduledJob<br/>delay until scheduledAt"]
        Rep["addRepeatableJob<br/>cron pattern, nextRunAt via cron-parser"]
    end

    Queue[("BullMQ queue on Redis<br/>3 attempts, exponential backoff<br/>priority 1 to 3")]

    subgraph Worker["Worker path (4 workers, concurrency 5 each)"]
        W["Mark task PROCESSING"]
        Proc["processTask<br/>load task and user"]
        Guard["assertPublicTarget<br/>scheme and IP-literal check"]
        Call["axios call<br/>no redirects, 10 s timeout, 1 MB cap<br/>DNS result re-checked at connect time"]
        Log["insertResponse<br/>status, duration, body and headers<br/>or error code and message"]
        Outcome{"Outcome"}
        Blocked["BlockedTargetError<br/>task FAILED, no retry"]
        NetErr["Network or DNS error<br/>BullMQ retries with backoff"]
        Repeat["Repeatable task<br/>status PENDING, next nextRunAt"]
        OneTimeOk["One-time task, 2xx<br/>status COMPLETED"]
        OneTimeFail["One-time task, non-2xx<br/>status FAILED, failure email"]
        Exhausted["Retries exhausted<br/>status FAILED, failure email via Resend"]
    end

    Client --> Auth
    Client --> MW --> Routes --> Validate --> Create --> Insert --> Type
    Type -->|"immediate"| Imm
    Type -->|"scheduledAt set"| Sch
    Type -->|"isRepeatable"| Rep
    Imm --> Queue
    Sch --> Queue
    Rep --> Queue

    Queue --> W --> Proc --> Guard --> Call --> Log --> Outcome
    Outcome -->|"blocked target"| Blocked
    Outcome -->|"request threw"| NetErr
    Outcome -->|"repeatable, got a response"| Repeat
    Outcome -->|"one-time, 2xx"| OneTimeOk
    Outcome -->|"one-time, non-2xx"| OneTimeFail
    NetErr -->|"attempts used up"| Exhausted
```

## Database schema

```mermaid
erDiagram
    USER ||--o{ TASK : creates
    USER ||--o{ RESPONSE : owns
    TASK ||--o{ RESPONSE : generates
    USER ||--o{ SESSION : has
    USER ||--o{ ACCOUNT : links

    USER {
        text id PK
        text name
        text email UK
        boolean email_verified
        text image
        timestamp created_at
        timestamp updated_at
    }

    TASK {
        text id PK "uuid"
        text userId FK
        text title
        text targetUrl
        timestamp scheduledAt
        integer priority "1 to 3, 1 = highest"
        jsonb headers
        enum reqMethod "GET POST PUT PATCH DELETE"
        jsonb req_body
        integer attempts
        integer maxAttempts
        boolean isRepeatable
        text repeatPattern "cron"
        timestamp nextRunAt
        timestamp lastRunAt
        boolean repeatEnabled
        enum status "PENDING PROCESSING RETRYING COMPLETED FAILED"
        timestamp created_at
        timestamp updated_at
    }

    RESPONSE {
        text id PK "uuid"
        text taskId FK
        text userId FK
        timestamp executionDate
        integer statusCode "0 = no response"
        text statusMessage
        integer durationMs
        text responseBody
        jsonb responseHeaders
        varchar errorCode
        text errorMessage
    }

    SESSION {
        text id PK
        text user_id FK
        text token UK
        timestamp expires_at
        text ip_address
        text user_agent
        timestamp created_at
        timestamp updated_at
    }

    ACCOUNT {
        text id PK
        text user_id FK
        text account_id
        text provider_id "github, google, credential"
        text access_token
        text refresh_token
        text id_token
        timestamp access_token_expires_at
        timestamp refresh_token_expires_at
        text scope
        text password
        timestamp created_at
        timestamp updated_at
    }

    VERIFICATION {
        text id PK
        text identifier
        text value
        timestamp expires_at
        timestamp created_at
        timestamp updated_at
    }
```

- `SESSION`, `ACCOUNT` and `VERIFICATION` are better-auth's tables.
- Deleting a user cascades to their tasks, executions, sessions and accounts. Deleting a task cascades to its executions.
- `RESPONSE` stores `userId` alongside `taskId`, so per-user stats don't need a join. Two indexes back the dashboard queries: `(userId, executionDate)` and `(userId, taskId, executionDate DESC)`, the latter serving a task's paginated history.

## Deployment architecture

```mermaid
graph LR
    User["Browser"]

    subgraph Vercel
        FE["Next.js frontend<br/>pingr.namandubey.in"]
    end

    subgraph VPS["Single VPS"]
        subgraph PM2["PM2 process manager"]
            subgraph Node["Node.js process"]
                API["Express API<br/>better-auth + Drizzle ORM"]
                Workers["4 BullMQ workers<br/>concurrency 5 each"]
            end
        end
        Redis[("Redis<br/>BullMQ queue")]
        DB[("PostgreSQL")]
    end

    Targets["User target URLs<br/>(SSRF-guarded)"]
    Resend["Resend<br/>failure emails"]
    OAuth["GitHub / Google<br/>OAuth"]

    User -->|loads app| FE
    User -->|"HTTPS, session cookie<br/>(same-site subdomains)"| API
    API -->|enqueue jobs| Redis
    Redis -->|dispatch jobs| Workers
    API -->|tasks, users, sessions| DB
    Workers -->|status + execution logs| DB
    Workers -->|"HTTP call<br/>(no redirects, IP-checked)"| Targets
    Workers -->|on permanent failure| Resend
    API <-->|sign-in| OAuth
```

- The Express server and all 4 workers start in the same Node.js process, kept alive by PM2.
- PostgreSQL and Redis run on the same VPS as the API, so the API and workers reach both over the local network.
- The frontend and the API are subdomains of the same domain, so cookie sessions and CORS work without extra setup. The frontend origin is still listed in better-auth's `trustedOrigins` and in the CORS config.
- There is no reverse proxy. The API listens directly on an HTTPS-enabled port provided by the hosting provider, so there are no TLS certificates or proxy configs to maintain.
- Trade-off: with the API, workers, Redis and Postgres on one VPS, that machine is a single point of failure. That is a deliberate cost decision for an MVP.

# Key Design Decisions

**SSRF protection.** Since users supply the URLs Pingr calls, the worker must not be usable to reach internal services. Protection works in layers:
- At task creation, Zod rejects non-http(s) URLs and obvious internal hosts (`localhost`, `.local`, `.internal`, private and loopback IP literals).
- At call time, IP literals and schemes are checked again, because Node skips DNS for IP literals.
- A custom DNS `lookup` runs on every connection and rejects any resolved address in private, loopback, link-local (cloud metadata), CGNAT, multicast, NAT64, 6to4 and other reserved ranges. Because the checked address is the one actually connected to, DNS rebinding between check and connect is not possible.
- Redirects are disabled, since they could point anywhere, and proxy environment variables are ignored.
- A blocked target throws an unrecoverable error, so it is logged and failed immediately instead of retried.

**Bounded outbound calls.** Each call has a 10 second timeout, a 1 MB cap on request and response size, and stored response bodies are truncated to 2,000 characters.

**Per-user isolation.** Every task and execution query filters on the authenticated user's id, and executions carry their own `userId` so dashboard stats stay a single indexed query.

**Retry semantics.** Network-level failures are retried by BullMQ with exponential backoff (1 second base for immediate jobs, 5 seconds for scheduled and recurring ones). An HTTP response of any status counts as a completed call: it is logged, and a one-time task that got a non-2xx is marked `FAILED` and triggers an alert. Recurring tasks go back to `PENDING` and wait for their next run.

**Minimal failure emails.** Alerts contain only the task title, the target URL and a link to the task's history, where the full execution details live.

# Getting Started

You need Node.js 18 or newer, a PostgreSQL database and a Redis instance.

1. Clone the repository and install dependencies:

```bash
git clone https://github.com/NamanD10/pingr-api.git
cd pingr-api
npm install
```

2. Create a `.env` file:

```bash
DATABASE_URL="postgres://postgres:password@localhost:5432/pingr"
PORT=8000

REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_USERNAME=default
REDIS_PASSWORD=

# Origins allowed by CORS and better-auth (http://localhost:3000 is also allowed outside production)
FRONTEND_URL=http://localhost:3000
FRONTEND_CUSTOM_URL=https://your-frontend-domain.com

# OAuth apps
GITHUB_CLIENT_ID=your_github_client_id
GITHUB_CLIENT_SECRET=your_github_client_secret
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret

# Failure emails
RESEND_API_KEY=your_resend_api_key

# Read by better-auth
BETTER_AUTH_SECRET=a_long_random_string
BETTER_AUTH_URL=http://localhost:8000
```

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `PORT` | Port the API listens on |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_USERNAME`, `REDIS_PASSWORD` | Redis connection used by the BullMQ queue and workers |
| `FRONTEND_URL`, `FRONTEND_CUSTOM_URL` | Frontend origins allowed for CORS and cookie auth |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth app credentials |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth app credentials |
| `RESEND_API_KEY` | API key used to send failure alert emails |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Secret and base URL used by better-auth |

3. Create the database tables:

```bash
npx drizzle-kit push
```

4. Build and start:

```bash
npm run build
npm start
```

The API is now available at `http://localhost:8000`. Run the [frontend](<frontend-repo-url>) against it, or call the endpoints below directly using the session cookie issued by better-auth.

## Docker

.env for docker
```bash
PORT = 8008

#Database 
DATABASE_URL="connection_string"
DB_NAME="my-db"
DB_USER="my-user"
DB_PASSWORD="my-password"

#Redis 
REDIS_HOST="redis"
REDIS_PORT=6379

#Read by Better Auth
BETTER_AUTH_SECRET=secret
BETTER_AUTH_URL=http://localhost:3000 

#OAuth Apps
GITHUB_CLIENT_ID=client_id
GITHUB_CLIENT_SECRET=cleint_secret
GOOGLE_CLIENT_ID=cleint_id
GOOGLE_CLIENT_SECRET=client_secret

#Resend Email API Key
RESEND_API_KEY=re_api-key

#Origins allowed by CORS and Better Auth 
FRONTEND_URL=htpps://frontend.url.com
FRONTEND_CUSTOM_URL=https://custom.in

```

Docker command to run
```bash
docker compose up
```

This starts Redis, PostgreSQL local instance and the API. If you want to run PostgreSQL online you can just provide the Connection String in .env and comment out Postgres Service lines in the docker-compose.yaml file.

# API Endpoints

Everything except `/api/auth/*` requires a valid session and returns `401 Unauthorized` without one.

**Auth** (better-auth)

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/auth/sign-up/email` | Sign up with name, email and password |
| `POST` | `/api/auth/sign-in/email` | Sign in with email and password |
| `POST` | `/api/auth/sign-in/social` | Start GitHub or Google sign-in |
| `POST` | `/api/auth/sign-out` | Sign out |
| `GET` | `/api/auth/get-session` | Get the current session |

**Tasks**

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/tasks/create` | Create a task |
| `GET` | `/tasks` | List your tasks |
| `GET` | `/tasks/:id` | Get one task |
| `PUT` | `/tasks/:id` | Partially update a task's stored data (does not reschedule jobs already queued) |
| `DELETE` | `/tasks/:id` | Delete a task |
| `GET` | `/tasks/:id/responses` | Paginated execution history (`limit` up to 100, `cursor` for the next page) |

**Stats** (scoped to the signed-in user)

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/stats/task-type` | Task counts: immediate, scheduled, repeatable |
| `GET` | `/stats/success-rate` | Total and successful executions, success rate |
| `GET` | `/stats/last-24h` | Executions in the last 24 hours |
| `GET` | `/stats/avg-duration` | Average response time |
| `GET` | `/stats/recent-executions` | The 10 most recent executions |
| `GET` | `/stats/upcoming-runs` | The next 5 scheduled runs |

**Queue**

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/queue/stats` | Global BullMQ counts (pending, active, completed, failed, delayed) and recent throughput |

## Creating a task

```bash
POST /tasks/create
{
  "title": "Nightly sync",
  "targetUrl": "https://api.example.com/sync",
  "reqMethod": "POST",
  "isRepeatable": true,
  "repeatPattern": "0 12 * * *",
  "priority": 3,
  "headers": { "Content-Type": "application/json" },
  "reqBody": { "event": "sync" }
}
```

For a one-time delayed task, drop `repeatPattern`, set `"isRepeatable": false` and add `"scheduledAt": "2026-12-31T16:15:00Z"`. For an immediate task, send neither.

Field notes:
- `targetUrl` must be `http` or `https` and cannot point at localhost or a private or internal address.
- `priority` is 1 to 3, where 1 is the highest.
- `headers` and `reqBody` are optional. `reqBody` can be a JSON object or a raw string of up to 50,000 characters.
- A task cannot have both `scheduledAt` and `repeatPattern`.

Common cron patterns:
- `* * * * *` — every minute
- `*/5 * * * *` — every 5 minutes
- `0 * * * *` — every hour
- `0 9 * * *` — daily at 9 AM
- `0 9 * * 1` — every Monday at 9 AM
- `0 0 1 * *` — first day of every month

# Contact

Built by Naman Dubey.

- Email: namandubey10@gmail.com
- GitHub: [NamanD10](https://github.com/NamanD10)
- LinkedIn: [naman-dub10](https://www.linkedin.com/in/naman-dub10)