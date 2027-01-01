# Shahkelid release review

## Local acceptance review for the Director

This build targets one operator with multiple businesses. The [operating guide](operations.md) covers setup, provider choices and daily use. The checks below use synthetic businesses. No client credentials belong in the repository.

| Area | Acceptance check | Still requires an operator account |
| --- | --- | --- |
| Director | Select two of three businesses, ask for status without inference, keep the third business out of history and delegation, reject invalid scope and show pending decisions. | Confirm that each selected provider may receive the summaries used for comparisons. |
| Recurring work | Check daily advertising alerts, multi-day optimisation proposals, weekly SEO and CMO routing, per-business confirmation, duplicate events and interruption recovery. | Run a read-only check on each target account, check currency and conversion definitions, and enable the desired routines. |
| Advertising | Exercise approval, execution and read-back guards using fixtures. Preserve individual decisions and paused creation. | Verify actual connector permissions with a staging account. Google campaign edits require workspace Composio, an explicit switch and successful read-back. Builds use Editor. |
| SEO | Check property isolation, refresh failure handling and recovery. | Verify the correct Search Console property, data dates and any GA4 events. |
| Models | Exercise tier selection, independent business rankings, a mock Codex process, structured results, compacted history and access restrictions. | Verify a representative end-to-end job and compare measured usage on each chosen plan. Catalogue visibility alone cannot establish entitlement, tool support or answer quality. |
| Interface | Use `npm run smoke:panel` after building. The 28 routes include the Director, departments, reports, automations, connections, settings, team and approvals. The test exercises English desktop and Persian mobile layouts plus schedule confirmation, dismissal, model forms, workspace goals, CRM setup in chat, aggregate import, agent reports and an edited ad budget. A stale approval must fail, the saved budget must match the connector amount, and approving must leave execution idle. Provider identity checks are simulated in module tests. | Check hardware speech, permission dialogs and actual sign-in redirects on the operator's machine. |

The interface review used [Unslop by Damir Sokolovsky](https://github.com/heydamir/unslop) as a reference for reducing duplicate controls and giving the conversation more space. The acceptance checks use the requirements-to-tests approach of [Spec Kit](https://github.com/github/spec-kit). Neither project is a runtime dependency.

Use `npm run smoke:hosted` to test protected access and workspace paths on the current OS.

## What established assistants do

| Product | Observed behavior | Shahkelid implementation |
| --- | --- | --- |
| ChatGPT Dots | A single point of contact owns ongoing goals. Work runs on a separate computer. Activity exposes scheduled work, progress, controls and approvals. | The Agency Director owns the conversation. Specialist jobs and scheduled updates are stored in the workspace and return to chat. General research uses a separate public browser. Read-only and proposed external work have different execution paths. [Dots setup and activity](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) [Dots for Business](https://openai.com/business/dots/) |
| OpenClaw | A managed browser profile and an existing signed-in session are separate modes. Remote browser control can live beside a gateway. | The project browser can explore public pages and follow links. Google access uses its own profile on an interactive desktop or a Google connection on a headless server. Shahkelid never publishes a browser debugging port. [Browser profiles](https://docs.openclaw.ai/tools/browser/profiles) [Remote browser control](https://docs.openclaw.ai/tools/browser/remote) |
| Grok | Automations accept a defined trigger and keep a record of each run, with configurable delivery. | Recurring project jobs can be set from chat. Runs have independent progress and leave a persisted report or failure message. Shahkelid supports time-based triggers, plus existing Telegram digest and approval alerts when configured. [Grok automations](https://grok.com/news/grok-automations) |
| Meta Muse | A dedicated working environment, service access chosen by the owner, and review of consequential actions. | An operator authorizes connections and applies approved ad changes. The executor checks the workspace ad account and reads back the result. Uncertain execution after a restart requires inspecting the account. [Meta Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) |

Use the cheapest reliable path for a request. Status and an explicit page read run without a model. Search and specialist work start when the request needs them. Current project state, the saved brief, finished reports and the owner’s original instructions carry work between model calls. A narrow scan uses one specialist. Builds with material consequences retain a reviewer. [Building effective agents](https://www.anthropic.com/research/building-effective-agents) [Context across long-running sessions](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents)

## Workspace and connection review

- The workspace menu creates a business from its name, with optional website and marketing goal. The connection centre starts with the work the owner wants to do, shows the service status and next action, and keeps service settings behind their own links. The owner can open the same guidance in chat. [GOV.UK task-list pattern](https://design-system.service.gov.uk/patterns/complete-multiple-tasks/) [Nielsen Norman Group progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/)
- Connection controls use labelled fields, visible save and error feedback, and keyboard navigation. On narrow screens the workspace switcher stays above the navigation. The setup drawer uses the browser's modal behaviour to keep the controls reachable and restore focus on close. [WCAG labels and instructions](https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions) [WCAG error identification](https://www.w3.org/WAI/WCAG22/Understanding/error-identification) [WCAG status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)
- A report ID is the receipt for a completed handoff. The next agent sees the latest concise handoff and can retrieve the source report. A deterministic test runs the real orchestration and tools against a fixture provider to verify missing reports, a successful revision followed by manager recheck, and an unresolved revision. The 27 practice definitions cover all 9 active roles. Changes to a role, its assigned skill text or the case can invalidate a previous result. Live judgement quality is a separate staging check. [Anthropic's agent evals guide](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)

## Chat and voice design

- Dots puts the user's goal, feedback and ongoing responsibility in the conversation. Work can continue on a separate computer, with updates and activity available afterward. Shahkelid uses one Director per workspace conversation, with persisted tasks, source reports and scheduled updates. The owner starts with the task. Service-specific setup appears when that task needs access. [Dots for Business](https://openai.com/business/dots/) [Getting started with your dot](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)
- OpenClaw's split-speech path uses the same session and approval permissions as typed chat. Shahkelid puts a dictated transcript in the same composer for review and uses device speech synthesis on request. The VPS continues running delegated marketing work after the browser closes. Live two-way audio and wake words would require their own session and provider integration. [OpenClaw Talk sessions](https://docs.openclaw.ai/nodes/talk/realtime-sessions)
- Use direct app calls for known state and a single specialist for scoped scans. Bring in a separate reviewer for consequential builds and use the persisted job to return the result. Drive and Sheets are optional file sources. Email and CRM writes, social publishing, and other authenticated web actions require a capable connector, explicit operating rules, and verified end-to-end execution for the service concerned. [Anthropic's Building effective agents](https://www.anthropic.com/research/building-effective-agents)

## Current coverage

- **Chat and research.** The owner can ask for advice, diagnosis, public research, an existing campaign review, a draft, or a recurring check. Research can use search, visit public sources and follow relevant links. The director can delegate independent marketing deliverables to the registered team.
- **Marketing execution.** Workflows cover paid media, SEO, competitor research, asset import and measurement. The panel handles approved Google campaign status and individual daily budget edits. Other Google edits use Editor or manual steps. Meta execution requires the approved command sequence, one decision and read-back. New entities are created paused. CRM outreach, email, social publishing and arbitrary authenticated website actions are outside automated delivery.
- **Recovery.** Scheduled jobs survive process restarts as stored routines. Interrupted jobs appear as interrupted, and verified reports remain available. A mid-action advertising interruption becomes a failed decision to verify against the platform. Automatic checkpoint resumption within a failed specialist step remains future work.
- **Hosting.** Single-owner architecture. Every authenticated session can access the agency's workspaces. Use a private VPS or single-owner installation. Separate customer accounts, user roles and tenant isolation are release gates for public self-service.

## Release gates

1. Run `npm run check`, `npm test` and `npm run build` on clean source, then launch the built app on the target distribution under its actual service user.
2. Verify unauthenticated API, project data and live-stream requests get a login challenge. Verify correct credentials work through HTTPS, another site's mutation is rejected, and the backend port is local.
3. Use a new test project with a provider connection. Verify an owner question, public research with source links, a specialist handoff, one routine that returns to chat and a stop/restart. Run these with real credentials on staging before enabling client schedules.
4. Verify the intended project integrations and one complete read-only run for each service being offered. Confirm an authorised operator can review and apply one test Meta action, check its read-back and verify that new entities are paused. Check the exact OAuth redirect through the chosen deployment address.
5. Check the project’s Drive and Sheets access if briefs include private assets. Verify that only intended material is used in proposals.
6. Create a backup and restore it to a new data directory with workflows disabled. Verify projects, reports, approvals and artefacts before replacing a live database. [Deployment and backup procedure](operations.md)

The private release path is a single service with persistent SQLite and one scheduler. Public multi-user release requires verified tenant separation and an application-level identity plan. A local or fixture check cannot confirm live connector scopes, target-server browser sandbox settings, DNS, TLS or recovery from the production server's backup.

## Historical checks on earlier builds

These earlier runs document environment coverage. The current build needs the release gates above for any new deployment.

- The updated Windows panel passed type checking, module tests and a production build. An authenticated Chromium session covered English desktop and Persian mobile layouts, workspace switching, property changes, optional file sources and chat setup. Browser speech fixtures verified dictation into an editable draft, explicit send, read-back, permission errors and cancellation when leaving a conversation. Hardware, recognition accuracy and installed voices still depend on the target device.
- The Windows build passed type checks and the test suite. A real Chromium session opened the authenticated mobile panel, read a public page from chat, saved a routine, and navigated to a lazily loaded page. The portable creative renderer produced Feed, Story and their 360-pixel previews from synthetic artwork.
- A staged restart resulted in a failed decision for an interrupted advertising action, with an instruction to verify the account. The SQLite online backup passed its integrity check.
- On openSUSE WSL with Node.js 24, a non-root process passed health, owner authentication, cross-origin rejection and authenticated event-stream checks. The systemd unit was checked against the test Node executable. A separate Linux checkout passed type checks, the full headless test suite and the native UI build with the optional model CLI binaries omitted. Live credentials, the actual VPS reverse proxy and Linux Chromium under its production service user remain part of staging.
