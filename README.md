# Gap Engine — questionnaire and gap assessment

Implements the three-layer design in `../gap-assessment.md`:

| Layer | What it does | Where |
|---|---|---|
| A. Applicability | ~26 branching questions → a cited determination per framework (status, basis, triggers, derived values, confidence, review flag) | `src/catalog/questions.ts`, `src/engine/applicability.ts` |
| B. Modulation | Per-framework questions → each requirement set to mandatory / conditional_active / conditional_inactive / optional; PCI SAQ selector; RBI (entity type, tier) lookup | `src/catalog/modulators.ts`, `src/engine/modulation.ts`, `src/catalog/rbi.ts` |
| C. Tailoring | C1 overrides (original kept), C2 exclusions (tier-enforced, named approver, dates), C3 custom requirements | `src/engine/tailoring.ts`, `src/server.ts` |
| Gap assessment | Per live requirement: current practice + evidence → design / operating scores, maturity, gaps, actions | `src/llm/tasks.ts`, UI "Gap assessment" tab |

Catalogs included: ISO/IEC 27001:2022 (clauses 4–10 + 93 Annex A), SOC 2 TSC, PCI DSS 4.0.1 (principal requirements with indicative SAQ coverage), DPDP Act 2023, GDPR (key obligations). Other frameworks (RBI, SEBI, PMLA, DORA, HIPAA…) have applicability rules only.

## Where Claude is used

Rules make every decision; Claude reviews, interprets and scores, and a human confirms.

1. **Pre-fill** — business description → suggested Layer A answers (tagged `inferred`, accepted one by one).
2. **Applicability review** — second opinion on each determination, follow-up questions, possibly missed obligations. Never changes status; use an override.
3. **Scoping review** — flags risky requirement statuses and over/under-scoping per framework.
4. **Exclusion check** — rejects weak SoA justifications, spots contradictions with answers, drafts a better one.
5. **Gap scoring** — design/operating scores, maturity, gaps, actions, evidence to request.

Model: `claude-sonnet-5` by default, with adaptive thinking and structured outputs. Override with `GAP_MODEL` (e.g. `claude-opus-5`, which also enables server-side refusal fallbacks).

Rough cost per full assessment (~165 requirements gap-scored across 4 frameworks): **~$1.80 on Sonnet 5**, ~$4.40 on Opus 5. Gap scoring dominates because it runs once per requirement.

## Run

### What you need

- **[Bun](https://bun.sh) 1.4 or later.** The server, the scanner and the database (Bun's built-in SQLite) all run on Bun.

  ```bash
  curl -fsSL https://bun.sh/install | bash   # macOS / Linux
  # Windows: powershell -c "irm bun.sh/install.ps1 | iex"
  bun --version                              # should print 1.4.x or later
  ```
- **Git**, to clone the repository.
- **An Anthropic API key**, for the AI features (pre-fill, reviews, justification checks, gap scoring, ROPA drafting). The rules engine, questionnaires and register all work without one.

### Start

```bash
git clone https://github.com/mk4urbusiness-rgb/gap-engine.git
cd gap-engine
bun install
cp .env.example .env          # then open .env and set ANTHROPIC_API_KEY
bun run create-admin -- --email you@example.com --name "Your Name"
bun run dev                   # http://localhost:3000
```

`create-admin` prints a temporary password. Open **http://localhost:3000**, sign in with that email and password, and choose a new password when asked. The database (`gap-engine.sqlite`) is created on first start. Every change is recorded in the audit log under the signed-in user.

| Command | What it does |
| :--- | :--- |
| `bun run dev` | Starts the server with hot reload. |
| `bun run start` | The same without hot reload. |
| `bun test` | Runs the tests (engine, evaluation, ROPA, and access control on every route). |
| `bun run typecheck` | Type-checks the project. |
| `bun run create-admin -- --email … --name …` | Creates a firm admin. `--email … --reset` issues a new temporary password for an existing account. |
| `bun run sample-data` | Writes fake personal data into `sample-data/` for trying the scanner. |
| `bun run scan -- …` | Runs the PII scanner (see *The scanner* below). |
| `bun run build:scanner` | Builds the scanner as a single binary at `dist/gap-scan`. |

### Settings (`.env`)

| Variable | Default | What it does |
| :--- | :--- | :--- |
| `ANTHROPIC_API_KEY` | none | Required for the AI features. |
| `GAP_MODEL` | `claude-sonnet-5` | The model for the AI features, e.g. `claude-opus-5`. |
| `GAP_DB` | `gap-engine.sqlite` | Where the database file is kept. |
| `PORT` | `3000` | The port to listen on. |

### Troubleshooting

| Problem | Fix |
| :--- | :--- |
| `bun: command not found` | Install Bun (above), then open a new terminal so your `PATH` picks it up. |
| `EADDRINUSE` / port already in use | Something else is on port 3000. Run `PORT=3001 bun run dev`. |
| AI buttons fail | Check that `ANTHROPIC_API_KEY` is set in `.env`, then restart the server. |
| Can't sign in / forgot the password | `bun run create-admin -- --email you@example.com --reset` |

`node_modules/`, `.env`, every `*.sqlite` file, scan reports (`*-report.json`, `report.json`) and `sample-data/` are git-ignored. A real scan report shows where a client's personal data lives, so never commit one.

## Accounts, roles and departments

Privacy staff sign in; department heads and process owners do not — they work through private links.

| Who | How they get in | What they can do |
|---|---|---|
| Firm admin | Account | Everything, every organisation; manages firm users |
| Firm user | Account, granted per organisation | Whatever role they were granted there |
| Privacy manager | Account (client staff) | Everything in their own organisation, including members and departments |
| Privacy analyst | Account (client staff) | Works the register, flows and assessments; cannot change members or departments |
| Auditor | Account (client staff) | Read-only, except raising and closing audit findings |
| Head of department | Link, scoped to one sub-department | Sees that sub-department's activities, allocates process owners, signs where they are the signing authority |
| Process owner | Link, scoped to one activity | Completes and submits that activity; answers audit findings |
| Signing authority | Link, scoped to one activity (or the HOD link) | Signs the approved record. Only the person named on the activity can |

**First run:** `bun run create-admin -- --email you@firm.com --name "Your Name"` prints a temporary password, which must be changed at first sign-in. `--reset` issues a new one for an existing account.

**How access is enforced:** every route passes through one guard (`src/auth/guard.ts`), applied to the whole route table in `src/app.ts`, so a new route is protected by default. Another organisation's data answers *not found* rather than *forbidden*, so ids cannot be probed. State-changing requests must be JSON, which blocks cross-site form posts. `test/auth.test.ts` walks every route and method to prove it.

**Departments** are a two-level tree managed per organisation. Activities and HODs belong to sub-departments. Upgrading converts existing free-text departments into tree nodes automatically.

## Module 2 — ROPA, data flows and PII discovery

An organisation owns its gap assessments *and* a living record of processing activities. The register outlives any single assessment, which is why `organisations` sits above `assessments` in the schema (migration 1 backfills existing data).

| Piece | What it does | Where |
|---|---|---|
| Register | Art. 30(1) and 30(2) records, completeness gated by record type | `src/catalog/ropa-questions.ts`, `src/engine/ropa.ts` |
| Customisation | Hide, reword or add questions per organisation; custom answers still export | `src/store/ropa.ts`, "Customise questions" |
| Workflow | draft → assigned → in progress → submitted → flow mapping → evaluation → approved → signed | `src/engine/workflow.ts` |
| DPIA screening | EDPB WP248 criteria plus GDPR Art. 35(3); regime-aware (DPDP only for an SDF) | `src/engine/dpia.ts` |
| Evaluation | DPIA decision, TIAs, risks on a 5×5 matrix, approval blockers | `src/engine/evaluation.ts`, `src/store/evaluation.ts` |
| Assignment links | One activity, one role, hashed token, expiring and revocable | `src/routes/token.ts`, `public/respond.ts` |
| Data flows | Source, destination, categories, mechanism, and the countries involved | "Data flows" |
| Residency and TIA | GDPR Chapter V, UK IDTA, DPDP s.16, RBI localisation, CERT-In | `src/catalog/residency.ts`, `src/engine/residency.ts` |
| Discovery | Import a scan report, cluster it, review, promote to assets and activities | `scanner/`, `src/routes/discovery.ts` |

Register output feeds the gap assessment: GDPR `Art. 30`, `Art. 35` and `Art. 44–49`, DPDP `s.16` and `s.8(4)`, ISO `A.5.34` and the SOC 2 P-series show a ROPA evidence badge on their requirement rows.

### Proposing the register itself

**Register (ROPA) → Propose activities** works out what processing the organisation performs from the assessment answers, the asset list and anything discovery found, and proposes the records to create. Each proposal carries the evidence behind it, a confidence, and a tier — *certainly applies*, *likely*, *worth asking about* — so the guesses are visibly separate from the safe bets.

Accepting one creates the activity with its answers pre-filled and marked `inferred`, ready for the department owner to correct rather than compose. Unanswerable fields are left blank on purpose: a retention period nobody can evidence is raised in the notes instead of invented, because a blank costs seconds to fix and a plausible wrong answer survives to the audit.

Nothing is created until you tick and press. Accepted refs drop out of the proposal list.

### Filling the inventory without typing it

Four routes into **Assets & people**, in rough order of yield:

1. **Discovery promotion** — import a scan, cluster it, promote each cluster. This is where file shares and databases come from.
2. **Suggested from the assessment** — starter assets derived from answers already given about infrastructure, hosting regions, premises and licences. Tick what is real; nothing is created without a click.
3. **Paste a spreadsheet** — assets as `name, kind, provider, country, description`; people as any export with a name and an email column. Comma, tab or semicolon, header row optional, column order worked out from the header. Duplicates and unparseable lines are reported rather than silently dropped.
4. **Task assignees** — anyone recorded against an "I don't know" task in the assessment is already a known contact, and can be pulled into the people list in one click.

Not built: identity-provider import (Okta, Entra, Google Workspace), cloud inventory APIs, and MDM/CMDB sync. Those are the natural next step for asset and people coverage.

### From creation to signature

1. **Create** — every activity is placed in a sub-department. Naming a process owner at creation mints their link immediately. The sub-department's HOD becomes the signing authority (changeable per activity).
2. **Fill in** — the process owner completes it through their link. "I don't know" is an allowed answer to *controller or processor?*: the record is then held to the stricter controller questions, shows *role unconfirmed*, and cannot be approved until someone confirms it (**Suggest role** asks Claude for a reasoned suggestion; a person confirms). Answering the department question moves the activity in the tree, so the department is stored once.
3. **Flow mapping** (privacy team) — **Map this activity with AI** reads the record and proposes the systems, third parties and flows between them, matched against the existing inventory. Answers that an earlier AI step inferred and nobody confirmed are flagged rather than trusted. Countries are never guessed: a flow cannot be created until both ends have one.
4. **Evaluation** (privacy team) — DPIA needs assessment, then TIAs for the flows that need one, then risks (manual, or **Suggest risks** — each AI risk is *proposed* until accepted or rejected), then approval. The privacy manager approves; it is refused while any blocker remains: role unconfirmed, required answers missing, no DPIA decision, a required TIA without a conclusion, unreviewed suggested risks, or an open audit finding.
5. **Sign** — the signing authority signs from their link, after seeing a summary of what was approved.

Each activity can be downloaded as CSV at any stage; anything unsigned is marked `DRAFT` in the file name and in an `export_status` column. **Review this activity** gives a per-activity AI review, marked out of date when the record, flows, risks or findings change. The **Overview** page (privacy team only) shows what is waiting where.

### How TIA works

A transfer impact assessment is not run on every flow. The decision is deterministic, in `src/engine/residency.ts`, and the model only drafts the document afterwards.

1. **Does the flow cross a border?** Origin and destination countries come from the flow (which is why mapping never guesses them). Domestic flows stop here.
2. **Which regimes engage**, based on the origin:
   - **EEA origin (GDPR Chapter V)** — destination in the EEA or with full EU adequacy: allowed, no TIA. Partial adequacy (e.g. US outside the Data Privacy Framework): safeguards *and* a TIA. No adequacy: an Art. 46 tool (SCCs/BCRs) *and* a TIA, per Schrems II.
   - **UK origin** — UK adequacy: no TIA. Otherwise the IDTA or UK Addendum, with a transfer risk assessment.
   - **India origin (DPDP s.16)** — allowed unless the destination is on the notified restricted list (then prohibited). DPDP has no TIA concept, so none is required.
   - **Sectoral localisation** (RBI payment data, CERT-In logs, IRDAI, SEBI) — keyed on the flow's data categories and the organisation's licences; these restrict or prohibit, they do not call for a TIA.
   - A flow recorded with **no transfer mechanism** is flagged as restricted and needing one.
3. **TIA required** if any engaged regime says so. The flow then shows *TIA required*, and the activity cannot be approved until that TIA has a written conclusion.
4. **Drafting** — on the Data flows page, **Draft with AI** writes a Schrems II-structured draft (the transfer, the destination's law on government access, whether the tool works in practice, supplementary measures, residual risk, open points). It is a draft: the conclusion field is written by a person, and that is what counts for approval.

Adequacy and restricted lists are dated by `SOURCES_LAST_VERIFIED` in `src/catalog/countries.ts` and need periodic checking.

### Sign-off that means something

A signature records who signed, when, and a SHA-256 hash of the exact record content. Edit the record afterwards and it is shown as **signed, then edited** — the signature no longer covers what is there now.

### Assignment links

Assigning an activity mints a random 32-byte token, stores only its hash, and returns the link once. It grants access to that one activity in that one role: a signing authority cannot edit answers, a process owner cannot sign, a signing link stops working for signing if someone else is made signing authority, and nothing else about the organisation is reachable. Links expire (30 days by default), can be revoked, and are rate limited. There is no email sending yet — copy the link when it is shown.

## The scanner

```bash
bun run scan -- --path /srv/share --out report.json          # files and mounted shares
bun run scan -- --db postgres://readonly@host/db --out db.json
bun run scan -- --db sqlite:/var/data/app.sqlite --out db.json
bun run scan -- --path /srv/share --baseline last.json --out report.json   # adds change frequency
bun run build:scanner                                         # single binary at dist/gap-scan
```

Detection is deterministic: regular expressions plus real checksums — Verhoeff for Aadhaar, Luhn for payment cards, the GSTIN and IBAN check characters, PAN holder-type rules — with a column-header lexicon for databases and spreadsheets. No model is involved and nothing leaves the machine.

**The report never contains personal data.** It records location, file name, format, identifier types, match counts, size, last-modified, owner and who can read the file. `--samples` adds samples masked to the last four characters; it is off by default, and the import endpoint rejects any report whose samples still look unmasked.

Two honest limits: a single scan cannot give you a frequency, only a last-modified date — pass `--baseline` to derive change cadence; and only text formats are parsed (CSV, TSV, JSON, TXT, LOG, SQL, XML, HTML, YAML). PDFs, spreadsheets and archives are recorded by metadata and filename evidence alone, flagged `not parsed` for a human to open.

### Where Claude helps here

Clustering aggregated findings into recognisable data stores and proposing the activity each one belongs to; drafting an activity from a department's description; reviewing the finished register; drafting a transfer impact assessment; and summarising what changed between versions. Calls scale with clusters and activities, not with files — a 500,000-file scan costs about what a 50-file scan costs, because the model only ever sees the aggregated groups.

## Known limits

- No authentication or multi-tenancy; run locally or behind your own auth.
- PCI SAQ coverage and RBI instrument names are indicative; verify against current publications.
- Control ↔ requirement cross-mapping (C4), evidence storage, and framework version diffing are not built yet.
- Discovery covers filesystems, mounted shares, Postgres and SQLite. SaaS/cloud connectors (S3, Drive, M365) and the resident agent with scheduled scans are not built yet; MySQL and SQL Server raise a clear error rather than pretending.
- Adequacy decisions, DPDP notifications and RBI instrument names are indicative and carry a "last verified" date — check them before relying on them.
