# NOAN wizard

One command from nothing to a grounded agent.

```bash
npx -y @getnoan/wizard@latest
```

It takes your NOAN API key, points your coding assistants at the NOAN MCP server, installs the
NOAN skill, checks whether your fact layer has anything in it, and, if you want, sets up the seven
open-source agents on your own GitHub account and gets the two web agents — booking pages and a
site chat — ready to deploy. Then it tells you what it did and what to do next.
Run it again any time; every write is a merge, and nothing you have is overwritten.

## What it does

1. **Your key.** Create your own at app.getnoan.com → Settings → API → New key and paste it in (it is
   not echoed). This is *your* key, for you and your coding assistant. The wizard checks it with `GET /me`, writes it to `.env` as `NOAN_API_KEY` and
   `NOAN_PERSONAL_API_KEY`, and makes sure `.env` is gitignored. Already have `NOAN_API_KEY` in
   your environment? It uses that and never asks.
2. **Your coding assistants.** Whatever is installed gets the MCP address `https://mcp.getnoan.com/mcp`
   merged into its config: Claude Code (`.mcp.json`), Cursor (`.cursor/mcp.json`), VS Code
   (`.vscode/mcp.json`), Gemini CLI, Windsurf, and Codex (`~/.codex/config.toml`, which reads the
   key from your environment by name; no secret is written into any config file). Clients that
   sign you in themselves get the address only. Claude and ChatGPT have no file to write; the
   report tells you what to click.
3. **The skill.** The `noan-fact-layer` and `noan-fact-candidate-capture` skills from
   [getnoan/skills](https://github.com/getnoan/skills) are copied into `.claude/skills/` (and
   `~/.codex/skills/` if Codex is installed), and a short pointer is appended to `CLAUDE.md` and
   `AGENTS.md` so an assistant knows where the key and the skill are.
4. **Your fact layer.** If NOAN reports the workspace as new, the wizard does not guess
   facts for you. It hands the seeding to your assistant, which has the procedure from the skill:
   read your website, repo and docs, propose a structure, and write only after you say yes.
5. **The agent pack** (optional, `--agents`). The agents should run as **NOAN's agent identity**,
   not as you: an Owner creates it once under Settings → Team → Agent, and mints its keys under
   Settings → API → Agent API Keys. The wizard asks for that agent key (or takes `--agent-key` /
   `NOAN_AGENT_API_KEY`) and checks it is the agent's. The agents then run on it, answer to the
   agent's id (`AGENT_IDENTITY_IDS`), and take direction from you (`COMMANDERS`). Work they hand
   back to a person (the weekly fact review, parked tasks, support follow-ups) goes to you: the
   `PARK_ASSIGNEES_*`, `FACT_ALIGNMENT_REVIEW_ASSIGNEES`, `REPLY_HUMAN_ASSIGNEES` and
   `HUMAN_IDENTITIES` variables, which a re-run keeps if you have since changed them. Your own key stays
   for seeding and your assistant. Skip it and the agents run as you; the wizard warns that your own
   task comments will then read as the agent's, so steer them by email.

   It asks what to call your agent — Verity by default — then forks [getnoan/agent-pack](https://github.com/getnoan/agent-pack)
   to your account, verifies and stores your model and Resend keys (and optionally a Postgres URL
   and a Firecrawl key) as repository secrets, runs the pack's seed scripts so each agent's starting
   instructions are in your workspace, records the name and the block slugs as repository variables,
   and triggers one dry run. Safe mode stays on: the wizard never sets `DRY_RUN` to 0, and a re-run keeps the fork's `DRY_RUN`, and its `STATE_BACKEND` unless you give a Postgres URL. That switch is yours.

   The newsletter signs unsubscribe links with `NEWSLETTER_UNSUB_SECRET`, and your site has to check
   them with the same value. The wizard creates it once, stores it as a repository secret and in
   `noan-agent-pack/.env` so you can copy it to your site, and keeps it on every re-run.

   To send newsletters from NOAN, run the wizard with `NEWSLETTER_UNSUB_BASE` (the site that serves
   your unsubscribe page), `NEWSLETTER_TEST_RECIPIENT` (where test copies go) and `NEWSLETTER_POLL=1`
   in the environment. The pack then checks once an hour: an issue tagged `Test` gets a test copy,
   and a tested issue sends when you publish it in NOAN, now or scheduled. The wizard sets
   `NEWSLETTER_POLL` only when the fork has the other two, because every check fails without them.

   The model does not have to be Anthropic's. Set `ANTHROPIC_BASE_URL` in the environment before
   running — `https://openrouter.ai/api`, say, or your own gateway — and the wizard verifies your key
   against *that* endpoint, stores it as `LLM_API_KEY`, and records the endpoint as a repository
   variable so the fork actually uses it. Unset, nothing changes: it asks for an Anthropic key.
6. **The web agents** (optional, `--meetings`, `--chat`). Two agents run as always-on services on
   your own domain rather than as scheduled jobs, so they live in their own repos:
   [Verity Meetings](https://github.com/getnoan/verity-meetings) (booking pages) and
   [Verity Chat](https://github.com/getnoan/verity-chat) (a chat widget for your website). For each
   one you pick, the wizard forks the repo to your account, runs its seed scripts so its starting
   instructions are in your workspace (in a stack of their own, apart from any other agent's), boots
   it locally with no keys to prove it works, and writes a gitignored `.env` in the clone with the
   block slugs. Deploying needs accounts only you can create — a host, a Supabase project, and for
   Meetings, Google Calendar credentials — so the report hands your assistant the rest of the repo's
   `INSTALL.md` and a one-click Render deploy link.

   Your personal NOAN key is **not** written into either service's `.env`: these answer the open
   internet, so each gets a NOAN key made for it alone, minted under your NOAN agent
   (Settings → API → Agent API Keys). The report says so.
7. **The report.** What happened, and the one thing to do next.

## For a coding assistant

The wizard is meant to be run by an agent mid-session, so every prompt has a flag:

```bash
NOAN_API_KEY=npak_… npx -y @getnoan/wizard@latest --yes --json
```

`--yes` takes every default and never prompts; `--json` prints the report as one object on stdout
(progress goes to stderr) with a `next` list an agent can act on, including the first-connect
hand-off when the workspace is empty. `--agents` adds the pack step; it reads `ANTHROPIC_API_KEY`,
`RESEND_API_KEY`, `DATABASE_URL`, `FIRECRAWL_API_KEY`, `MAIL_FROM`, `REPLY_TO`, `ESCALATE_TO`,
`NEWSLETTER_UNSUB_BASE`, `NEWSLETTER_TEST_RECIPIENT` and `NEWSLETTER_POLL`
from the environment and skips what is missing, saying so. `--meetings` and `--chat` add the web
agents; the chat reads its model key from the same variables as the pack (or reuses the pack
step's in the same run), and a `next` item per service carries the deploy hand-off.

Exit codes: 0 done, 2 the key did not work, 3 cancelled, 1 anything else.

## Options

| Flag | Effect |
|---|---|
| `-y`, `--yes` | non-interactive |
| `--json` | machine-readable report (implies `--yes`) |
| `--api-key <key>` | the NOAN key (else `NOAN_API_KEY`, else a prompt) |
| `--agent-key <key>` | an agent-owned NOAN key the agent pack runs on (else `NOAN_AGENT_API_KEY`, else a prompt) |
| `--global` | user-scope client config instead of project scope |
| `--dir <path>` | the project directory (default: current) |
| `--agents` / `--no-agents` | include or skip the agent pack step |
| `--meetings` / `--no-meetings` | include or skip Verity Meetings (booking pages) |
| `--chat` / `--no-chat` | include or skip Verity Chat (a chat widget for your site) |
| `--no-mcp`, `--no-skill` | skip a step |
| `--dry-run` | show every write without making it |
| `--no-telemetry` | send nothing about this run (also `NOAN_WIZARD_NO_TELEMETRY`, `DO_NOT_TRACK`, or any `CI`) |

## Telemetry

Three events — a run started, and then completed or cancelled — carrying the Node version, the
platform, the exit code, how long the run took, whether it was non-interactive (`--yes`), whether
the report was JSON, and whether the workspace was empty. That is the whole payload. Never a key,
never a path, never a workspace name, never anything read out of your fact layer.

A run is identified by an id made up for that process and thrown away with it, so the events of one
run line up and nothing links one run to the next. The events ask PostHog for no person profile and
no geolocation. Like any HTTP request they arrive from your IP address.

Nothing is sent when any of these is true: `--no-telemetry`, `NOAN_WIZARD_NO_TELEMETRY` set to
anything but `0` or `false`, `DO_NOT_TRACK` likewise, or `CI` set — a pipeline running the wizard
is not a person trying it.

## Why a wizard and not a prompt

NOAN's published API description is wrong in a few places that a spec-generated client gets
confidently wrong (fields the spec marks nullable that the API rejects, create responses that nest
under the resource name, limits that reject rather than truncate). A short deterministic program
that makes the right calls beats asking a model to work it out from the spec. The wizard makes the
few calls it needs correctly and hands everything that needs judgement to your assistant.

## Licence

MIT.
