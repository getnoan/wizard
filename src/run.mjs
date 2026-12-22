/** The wizard, step by step. Each step reports a row; the report at the end is built from the rows. */
import { existsSync } from "node:fs";
import path from "node:path";
import { makeUI } from "./ui.mjs";
import { whoAmI, factCount, classifyWorkspace, looksLikeKey, APP_URL, KEY_PAGE_HINT, MCP_URL, isAgentIdentity, agentRoles, AGENT_KEY_PAGE_HINT } from "./noan.mjs";
import { writeEnv, ensureGitignored } from "./env-file.mjs";
import { wireClients, MANUAL_CLIENTS } from "./clients.mjs";
import { fetchSkillFiles, skillTargets, installSkill, writePointers } from "./skill.mjs";
import * as pack from "./agents.mjs";
import * as web from "./web.mjs";
import { capture } from "./telemetry.mjs";
import { renderReport } from "./report.mjs";

export async function run(args) {
  const ui = makeUI(args);
  const dir = path.resolve(args.dir);
  const report = { version: 1, dir, dryRun: args.dryRun, steps: {}, next: [] };
  const t0 = Date.now();
  await capture(args, "started");
  const finish = async (code, event = code === 0 ? "completed" : "cancelled") => {
    await capture(args, event, { exit: code, ms: Date.now() - t0, empty: report.steps.workspace?.empty });
    report.exit = code;
    process.stdout.write(renderReport(report, { json: args.json }));
    return code;
  };
  if (!existsSync(dir)) { ui.warn(`no such directory: ${dir}`); return finish(1, "cancelled"); }
  ui.say(`NOAN wizard${args.dryRun ? " (dry run: nothing is written)" : ""} — ${dir}`);

  /* 1. auth */
  ui.step(1, "Your NOAN key");
  let key = (args.apiKey || process.env.NOAN_API_KEY || process.env.NOAN_PERSONAL_API_KEY || "").trim();
  if (key) ui.info("using the key from " + (args.apiKey ? "--api-key" : "the environment"));
  if (!key) {
    if (!ui.interactive) { ui.warn("no key: set NOAN_API_KEY or pass --api-key"); report.steps.auth = { ok: false, reason: "no key" }; return finish(2, "cancelled"); }
    ui.info(`Create one at ${KEY_PAGE_HINT} (opening ${APP_URL} is up to you), then paste it here. It is not echoed.`);
    key = await ask(ui, "NOAN API key", { secret: true, required: true });
  }
  if (!looksLikeKey(key)) ui.warn("that does not look like a NOAN key (they start with npak_) — checking anyway");
  const me = await whoAmI(key);
  if (!me.ok) { ui.warn(me.reason); report.steps.auth = { ok: false, reason: me.reason }; return finish(2, "cancelled"); }
  if (isAgentIdentity(me.identity)) {
    ui.ok(`key accepted: your NOAN agent "${me.identity?.name || "?"}" (role bot) in workspace "${me.project?.name || "?"}"`);
    ui.warn("this key belongs to the agent, not to you: your coding assistant will write as the agent too. For your own use, a personal key (" + KEY_PAGE_HINT + ") is the better fit.");
  } else ui.ok(`key accepted: ${me.identity?.email || "?"} in workspace "${me.project?.name || "?"}"`);
  const env = writeEnv(dir, { NOAN_API_KEY: key, NOAN_PERSONAL_API_KEY: key }, { dryRun: args.dryRun });
  const gi = ensureGitignored(dir, { dryRun: args.dryRun });
  ui.ok(`${env.created ? "wrote" : env.changed ? "updated" : "kept"} ${env.path} (NOAN_API_KEY, NOAN_PERSONAL_API_KEY); .gitignore: ${gi.action}`);
  report.steps.auth = { ok: true, email: me.identity?.email, workspace: me.project?.name, env: env.path, envAction: env.created ? "created" : env.changed ? "updated" : "unchanged", gitignore: gi.action };

  /* 2. clients */
  ui.step(2, "Your coding assistants");
  if (args.mcp) {
    const rows = wireClients({ dir, global: args.global, dryRun: args.dryRun });
    for (const r of rows) {
      if (!r.detected) continue;
      ui.ok(`${r.label}: ${r.action}${r.file ? ` (${r.scope} scope, ${r.file})` : ""}`);
    }
    if (!rows.some(r => r.detected)) ui.info("no coding assistant found on this machine; the MCP address is " + MCP_URL);
    report.steps.clients = { rows, manual: MANUAL_CLIENTS };
    for (const m of MANUAL_CLIENTS) ui.info(`${m.label}: ${m.how}`);
  } else { ui.info("skipped (--no-mcp)"); report.steps.clients = { skipped: true }; }

  /* 3. skill */
  ui.step(3, "The NOAN skill");
  if (args.skill) {
    try {
      const { files, missing } = await fetchSkillFiles();
      const rows = installSkill(files, skillTargets({ dir, global: args.global }), { dryRun: args.dryRun });
      for (const m of missing) ui.info(`${m} is not published yet; skipped`);
      for (const r of rows) ui.ok(`${r.id}: ${r.written} file(s) ${args.dryRun ? "to write" : "written"}, ${r.unchanged} unchanged → ${r.root}`);
      const pointers = writePointers(dir, { dryRun: args.dryRun });
      for (const p of pointers) ui.ok(`${path.basename(p.file)}: ${p.action}`);
      report.steps.skill = { rows, pointers, missing };
    } catch (e) { ui.warn(`skill install failed: ${e.message}`); report.steps.skill = { error: e.message }; }
  } else { ui.info("skipped (--no-skill)"); report.steps.skill = { skipped: true }; }

  /* 4. workspace */
  ui.step(4, "Your fact layer");
  const count = await factCount(key);
  const ws = classifyWorkspace(me.isNewProject, count);
  report.steps.workspace = ws;
  if (ws.state === "empty") {
    ui.warn(`${count} fact(s): the workspace is empty or nearly so. The wizard does not guess facts.`);
    ui.info("Ask your assistant to set up the workspace: it has the first-connect procedure from the skill and will propose a structure from your website, repo or docs before writing anything.");
    report.next.push({ id: "first-connect", say: "Set up my NOAN workspace from our website and this repo. Propose the structure first and wait for my yes before writing.", why: "the fact layer is empty" });
  } else if (ws.state === "populated") ui.ok(`${count} facts in the workspace`);
  else ui.warn("could not tell whether the workspace is new (the key may not read facts); carrying on");

  /* 5. agents */
  ui.step(5, "The agent pack");
  let wantAgents = args.agents;
  if (wantAgents == null) wantAgents = ui.interactive ? await ui.confirm("Set up the seven open-source agents on your GitHub account too?", false) : false;
  // Carries the model key and the agent's name from the pack step to the web step, so a run that
  // does both asks once. Never put in the report: the report is printed, and --json is parsed.
  const shared = {};
  if (wantAgents) report.steps.agents = await setupAgents({ args, ui, dir, key, me, report, shared });
  else { ui.info("skipped" + (args.yes && args.agents == null ? " (pass --agents to include it)" : "")); report.steps.agents = { skipped: true }; }

  /* 6. web agents */
  ui.step(6, "The web agents");
  const wantWeb = [];
  for (const [id, agent] of Object.entries(web.WEB_AGENTS)) {
    let want = args[id];
    if (want == null) want = ui.interactive ? await ui.confirm(`Set up ${agent.label} — ${agent.what}?`, false) : false;
    if (want) wantWeb.push(id);
  }
  if (!wantWeb.length) {
    ui.info("skipped" + (args.yes && args.meetings == null && args.chat == null ? " (pass --meetings and/or --chat to include them)" : ""));
    report.steps.web = { skipped: true };
  } else {
    report.steps.web = {};
    for (const id of wantWeb) report.steps.web[id] = await setupWeb({ id, args, ui, dir, key, me, report, shared });
  }

  /* 7. report */
  report.next.push({ id: "open", say: `Open ${APP_URL} to see the workspace your assistant is grounded in.` });
  return finish(0);
}

async function ask(ui, q, o) { return ui.ask(q, o); }

async function setupAgents({ args, ui, dir, key, me, report, shared = {} }) {
  const ready = pack.ghReady();
  if (!ready.ok) { ui.warn(ready.reason); return { ok: false, reason: ready.reason }; }
  const fork = pack.forkAndClone(dir, { dryRun: args.dryRun });
  ui.ok(`${fork.action}: ${fork.dest}${fork.error ? ` — ${fork.error}` : ""}`);
  if (fork.error) return { ok: false, reason: fork.error };
  const out = { ok: true, dest: fork.dest, secrets: [], variables: [], seeds: [], skipped: [] };

  // Keys: from the environment (an agent's run) or a prompt (a person's). Verified before they are stored.
  const need = async (name, verify, prompt, { optional = false, from = [] } = {}) => {
    // `from` is other env names that may carry the same value. The model key has two accepted
    // spellings and a user who set the one we are not storing under has still configured it.
    let v = "";
    for (const n of [name, ...from]) { v = (process.env[n] || "").trim(); if (v) break; }
    if (!v && ui.interactive) v = await ui.ask(prompt, { secret: true });
    if (!v) { out.skipped.push({ name, why: optional ? "not provided" : "required, not provided" }); return null; }
    if (verify) {
      // A verdict of "unknown" means the endpoint could not answer, not that the key is bad —
      // see verifyModelKey. Discarding on that would throw away a working key.
      const verdict = await verify(v);
      if (verdict === "unknown") ui.warn(`${name} could not be confirmed by ${prompt.replace(/^.*for /, "").replace(/ \(.*$/, "")}; storing it anyway`);
      else if (!verdict) { ui.warn(`${name} was not accepted by its service; not stored`); out.skipped.push({ name, why: "rejected" }); return null; }
    }
    return v;
  };
  /* The model endpoint is configuration in the pack (ANTHROPIC_BASE_URL), so it is here too.
   * With one set, the key is verified against THAT endpoint and stored under the neutral name —
   * verifying a gateway key against the vendor's own host returns 401, and the wizard used to
   * discard a perfectly good key on the strength of it. Either spelling is accepted as a source. */
  /* A bad ANTHROPIC_BASE_URL stops the agents step and says why, rather than being treated as
   * "unset". Falling back would put the key in under the vendor's name and verify it against the
   * vendor's host — the discarded-key failure this change exists to fix, reached by a typo.
   *
   * The fork and clone have already happened by here, so the message says what is and is not
   * true: no secret, variable or .env has been written, and re-running is safe because
   * forkAndClone reuses an existing clone. */
  let mBase;
  try { mBase = pack.modelBase(); }
  catch (e) {
    ui.warn(`${e.message}\n  Fix it (or unset it to use the default) and run again — no secret or variable was written, and the clone is reused.`);
    return { ok: false, reason: e.message };
  }
  const mName = pack.modelKeyName();
  const mHost = mBase ? new URL(mBase).host : "Anthropic";
  const anthropic = await need(mName, (k) => pack.verifyModelKey(k, mBase),
    `API key for ${mHost} (the agents' model)`,
    { from: [mName === "LLM_API_KEY" ? "ANTHROPIC_API_KEY" : "LLM_API_KEY"] });
  const resend = await need("RESEND_API_KEY", pack.verifyResend, "Resend API key (the agents' email)");
  const db = await need("DATABASE_URL", null, "Postgres URL for the agents' state ledger (blank to skip; then only market research runs)", { optional: true });
  const firecrawl = await need("FIRECRAWL_API_KEY", pack.verifyFirecrawl, "Firecrawl API key (market research; blank to skip)", { optional: true });
  const mailFrom = process.env.MAIL_FROM || (ui.interactive ? await ui.ask("Sender for the agents' mail, e.g. Agent <agent@yourdomain.com> (a domain verified in Resend)") : "");
  const replyTo = process.env.REPLY_TO || (ui.interactive ? await ui.ask("Reply-to address (a mailbox someone reads)", { dflt: mailFrom.replace(/^.*<|>.*$/g, "") }) : "");
  const escalateTo = process.env.ESCALATE_TO || (ui.interactive ? await ui.ask("Where the support agent escalates when it cannot answer") : "");
  const askedName = process.env.AGENT_NAME || (ui.interactive ? await ui.ask("What should your agent be called?", { dflt: "Verity" }) : "");
  const identity = pack.agentIdentity({ name: askedName, pronouns: process.env.AGENT_PRONOUNS
    || (ui.interactive && askedName && askedName.toLowerCase() !== "verity"
        ? await ui.ask(`Pronouns for ${askedName}, in ${askedName}'s own prose (blank for they/them)`)
        : "") });

  /* Who the agents run as, and who steers them (NOAN's agent role). The agents should run on an
   * AGENT-owned key, so what they write is the agent's and its id is what they answer to; the
   * people who steer them are humans. Step 1's key is normally the user's own, which stays for
   * seeding and the coding assistant. See agentRoles in noan.mjs. */
  let agentKey = null, agentMe = null;
  if (isAgentIdentity(me.identity)) { agentKey = key; agentMe = me.identity; }
  else {
    const given = (args.agentKey || process.env.NOAN_AGENT_API_KEY || "").trim()
      || (ui.interactive ? await ui.ask(`Agent key, so the agents run as your NOAN agent rather than as you (${AGENT_KEY_PAGE_HINT}; blank to skip)`, { secret: true }) : "");
    if (given) {
      const am = await whoAmI(given);
      if (!am.ok) ui.warn(`agent key not accepted (${am.reason}); continuing without one`);
      else if (am.project?.id && me.project?.id && am.project.id !== me.project.id) ui.warn(`that agent key is for workspace "${am.project?.name}", not "${me.project?.name}"; continuing without one`);
      else if (!isAgentIdentity(am.identity)) ui.warn(`that key belongs to ${am.identity?.email || "a person"}, not the agent; continuing without one`);
      else { agentKey = given; agentMe = am.identity; ui.ok(`agent key accepted: "${am.identity?.name || "agent"}" (role bot)`); }
    }
  }
  const commandersIn = (process.env.COMMANDERS || "").trim()
    || (isAgentIdentity(me.identity) && ui.interactive ? await ui.ask("Email(s) of the people who steer and approve the agents, comma-separated") : "");
  const roles = agentRoles({ person: isAgentIdentity(me.identity) ? null : me.identity, agent: agentMe, commanders: commandersIn });
  for (const w of roles.warnings) ui.warn(w);
  out.identity = { runAs: roles.runAs, agentIds: roles.agentIds, commanders: roles.commanders };
  // The pack reads its NOAN key from this secret name; under the agent role it holds the agent's key.
  const runKey = roles.runAs === "agent" ? agentKey : key;

  const secrets = { NOAN_PERSONAL_API_KEY: runKey, ...(anthropic && { [mName]: anthropic }), ...(resend && { RESEND_API_KEY: resend }),
                    ...(db && { DATABASE_URL: db }), ...(firecrawl && { FIRECRAWL_API_KEY: firecrawl }) };
  const unsub = pack.unsubSecret(fork.dest, pack.existingSecrets(fork.dest, args.dryRun), { dryRun: args.dryRun });
  if (unsub.setOnFork) secrets[pack.UNSUB_SECRET] = unsub.value;
  for (const [n, v] of Object.entries(secrets)) { const r = pack.setSecret(fork.dest, n, v, args.dryRun); out.secrets.push(r); ui.ok(`secret ${n}: ${r.action}${r.error ? ` — ${r.error}` : ""}`); }
  if (!unsub.setOnFork) { out.secrets.push({ name: pack.UNSUB_SECRET, action: unsub.action }); ui.ok(`secret ${pack.UNSUB_SECRET}: ${unsub.action}`); }
  if (unsub.action === "kept, not in .env") {
    ui.warn(`${pack.UNSUB_SECRET} is on the fork but not in ${fork.dest}/.env, so your site can't check newsletter unsubscribe links with it`);
    report.next.push({ id: "unsub-secret", say: `Before sending a newsletter, pick a new ${pack.UNSUB_SECRET} and set it in ${fork.dest}/.env, as the fork's secret, and on your site.`, why: "the site checks unsubscribe links with the same value the agents sign them with" });
  }
  // The endpoint is a repository VARIABLE, not a secret: without it the fork holds a gateway key
  // and still calls the default vendor, which is the same "documented is not delivered" trap the
  // pack's own workflows had.
  const have = pack.existingVariables(fork.dest, args.dryRun);
  const forkState = pack.forkStateVars(have, { db });
  const newsletter = pack.newsletterVars(process.env, have);
  if (newsletter.missing.length) ui.warn(`not turning on the newsletter's hourly check: ${newsletter.missing.join(" and ")} not set, and every check fails without them`);
  if (newsletter.set.NEWSLETTER_POLL) ui.ok("newsletter: the hourly check is on, so a tested issue sends once it is published in NOAN and DRY_RUN is 0");
  const vars = { ...forkState.set, ...newsletter.set, ...(mBase && { ANTHROPIC_BASE_URL: mBase }), ...(mailFrom && { MAIL_FROM: mailFrom }), ...(replyTo && { REPLY_TO: replyTo }), ...(escalateTo && { ESCALATE_TO: escalateTo }),
                 ...identity,
                 COMPANY_NAME: me.project?.name || "", ...(roles.agentIds && { AGENT_IDENTITY_IDS: roles.agentIds }), ...(roles.commanders && { COMMANDERS: roles.commanders }) };
  // The seeds need the key in the clone's .env; the pack's own .env.example documents the rest.
  pack.writePackEnv(fork.dest, { NOAN_PERSONAL_API_KEY: key, ...(anthropic && { [mName]: anthropic }), ...(mBase && { ANTHROPIC_BASE_URL: mBase }), ...(resend && { RESEND_API_KEY: resend }) }, args.dryRun);
  const seeds = pack.runSeeds(fork.dest, { NOAN_PERSONAL_API_KEY: key, ...(db && { STATE_BACKEND: "postgres", DATABASE_URL: db }) }, { dryRun: args.dryRun });
  out.seeds = seeds.rows;
  // A missing or failed seed is a warning, not a tick: its agent has no Config fact and no slug variable.
  for (const r of seeds.rows) (/^(missing|failed)$/.test(r.action) ? ui.warn : ui.ok)(`${r.seed}: ${r.action}${r.slugs != null ? ` (${r.slugs} slug(s))` : ""}${r.error ? ` — ${r.error}` : ""}`);
  Object.assign(vars, seeds.slugs);
  // The blocks the agents read that hold no fact: one task each on the user's board, and a line in the report.
  const grounding = args.dryRun ? { available: false } : pack.runGroundingCheck(fork.dest, { NOAN_PERSONAL_API_KEY: key });
  out.grounding = grounding;
  if (grounding.available) {
    if (grounding.gaps.length) {
      ui.warn(`${grounding.gaps.length} block(s) the agents read hold no fact — ${grounding.filed.filter(f => f.action === "filed").length} task(s) filed on your NOAN board`);
      for (const g of grounding.gaps) ui.info(`  ${g.title}: needed by ${g.agents.join(", ")}`);
      report.next.push({ id: "grounding", say: `Fill the ${grounding.gaps.length} block(s) the agents read (tasks are on your NOAN board): ${grounding.gaps.map(g => g.title).join(", ")}.`, why: "an agent grounded in an empty block fails quietly" });
    } else ui.ok("every block the agents read holds a fact");
  }
  // Who gets work handed back (agent role only, see agentRoles). An env value wins; one already
  // set on the fork is kept, since it is a list a person may have extended with teammates.
  const handBackKept = [], handBackToYou = [];
  for (const [n, v] of Object.entries(roles.handBack)) {
    const given = (process.env[n] || "").trim();
    if (given) vars[n] = given;
    else if (have.has(n)) handBackKept.push(n);
    else { vars[n] = v; handBackToYou.push(n); }
  }
  out.handBack = { toYou: handBackToYou, kept: handBackKept };
  for (const [n, v] of Object.entries(vars)) { if (!v) continue; const r = pack.setVariable(fork.dest, n, v, args.dryRun); out.variables.push(r); }
  if (handBackToYou.length) ui.ok(`work the agents hand back goes to ${me.identity?.email || "you"} (fact review, parked tasks, support follow-ups)`);
  if (handBackKept.length) ui.ok(`kept the fork's own ${handBackKept.join(", ")}`);
  ui.ok(`${out.variables.length} repository variable(s) ${args.dryRun ? "to set" : "set"}${forkState.set.DRY_RUN ? " (DRY_RUN=1: every agent stays in safe mode)" : ""}${forkState.kept.length ? `; kept the fork's own ${forkState.kept.join(", ")}` : ""}`);
  // No point dispatching a run that will only fail for a missing key: say what is missing instead.
  if (!anthropic || !resend) {
    const missing = [!anthropic && mName, !resend && "RESEND_API_KEY"].filter(Boolean);
    out.incomplete = missing;
    ui.warn(`not dispatching a run: ${missing.join(" and ")} still missing. Add them as repository secrets (or re-run with them in the environment), then run any agent workflow with dry_run=1.`);
  } else {
    const wf = firecrawl ? "market-research-refresh.yml" : "weekly-activity-report.yml";
    const d = pack.dispatchDryRun(fork.dest, wf, args.dryRun);
    out.dryRunDispatch = d;
    ui.ok(`${wf}: ${d.action}${d.error ? ` — ${d.error}` : ""} — read it under Actions, then set DRY_RUN=0 for the agents you trust`);
  }
  out.repo = pack.repoSlug(fork.dest);
  out.agentName = identity.AGENT_NAME;
  Object.assign(shared, { modelKey: anthropic, modelKeyName: mName, modelBase: mBase, agentName: identity.AGENT_NAME });
  return out;
}

/** One web agent: fork, seed, prove it boots, write its .env, hand the deploy to the assistant.
 *  What it returns goes in the report, so it carries names and outcomes — never a key. */
async function setupWeb({ id, args, ui, dir, key, me, report, shared }) {
  const agent = web.WEB_AGENTS[id];
  ui.info(`${agent.label}:`);
  const ready = pack.ghReady();
  if (!ready.ok) { ui.warn(ready.reason); return { ok: false, reason: ready.reason }; }
  const fork = web.forkAndCloneWeb(dir, agent, { dryRun: args.dryRun });
  ui.ok(`${fork.action}: ${fork.dest}${fork.error ? ` — ${fork.error}` : ""}`);
  if (fork.error) return { ok: false, reason: fork.error };
  const out = { ok: true, dest: fork.dest, seeds: [], skipped: [] };

  // Seeds run under the person's own key: setting up their workspace is theirs to do.
  const seeds = web.runWebSeeds(fork.dest, agent, { NOAN_PERSONAL_API_KEY: key }, { dryRun: args.dryRun });
  out.seeds = seeds.rows;
  for (const r of seeds.rows) (r.action === "failed" || r.action === "missing" ? ui.warn : ui.ok)(`${r.seed}: ${r.action}${r.slugs != null ? ` (${r.slugs} slug(s))` : ""}${r.error ? ` — ${r.error}` : ""}`);

  // INSTALL.md step 0, for them: the service boots with no keys at all.
  if (args.dryRun) out.local = { ok: null, reason: "dry run" };
  else if (existsSync(fork.dest)) {
    out.local = await web.proveLocally(fork.dest, agent);
    if (out.local.ok) ui.ok(`boots locally with no keys (${out.local.probes.join(", ")} answered)`);
    else ui.warn(`did not boot locally: ${out.local.reason} — INSTALL.md step 0 runs the same thing by hand`);
  }

  // The chat needs a model key; reuse the pack step's if this run had one, else env, else ask.
  let modelKey = null, modelKeyName = "ANTHROPIC_API_KEY", modelBase = "";
  if (agent.needsModelKey) {
    if (shared.modelKey) ({ modelKey, modelKeyName, modelBase } = shared);
    else {
      try { modelBase = pack.modelBase(); } catch (e) { ui.warn(e.message); out.skipped.push({ name: "model key", why: e.message }); modelBase = null; }
      if (modelBase !== null) {
        modelKeyName = pack.modelKeyName();
        modelKey = (process.env[modelKeyName] || process.env[modelKeyName === "LLM_API_KEY" ? "ANTHROPIC_API_KEY" : "LLM_API_KEY"] || "").trim()
          || (ui.interactive ? await ui.ask(`API key for ${modelBase ? new URL(modelBase).host : "Anthropic"} (the chat's model; blank to add it later)`, { secret: true }) : "");
        if (modelKey) {
          const verdict = await pack.verifyModelKey(modelKey, modelBase);
          if (verdict === false) { ui.warn(`${modelKeyName} was not accepted by its service; not written`); out.skipped.push({ name: modelKeyName, why: "rejected" }); modelKey = null; }
        } else out.skipped.push({ name: modelKeyName, why: "not provided" });
      }
    }
  }

  const agentName = shared.agentName || pack.agentIdentity({ name: process.env.AGENT_NAME }).AGENT_NAME;
  const pairs = web.webEnv(agent, { slugs: seeds.slugs, company: me.project?.name || "", agentName, modelKey, modelKeyName, modelBase: modelBase || "" });
  const env = web.writeWebEnv(fork.dest, pairs, { dryRun: args.dryRun });
  ui.ok(`${args.dryRun ? "would write" : env.created ? "wrote" : env.changed ? "updated" : "kept"} ${env.path} (${env.keys.join(", ") || "nothing new"}); .gitignore: ${env.gitignore}`);
  out.env = { path: env.path, keys: env.keys, gitignore: env.gitignore };
  const missingModelKey = agent.needsModelKey && !modelKey ? modelKeyName : null;
  if (missingModelKey) { ui.warn(`no ${missingModelKey} written: the chat cannot answer until it has one`); out.missing = [missingModelKey]; }

  out.repo = args.dryRun ? null : pack.repoSlug(fork.dest);
  out.deployUrl = web.renderDeployUrl(out.repo);
  report.next.push(web.webNext(agent, { dest: fork.dest, deployUrl: out.deployUrl, missingModelKey }));
  return out;
}
