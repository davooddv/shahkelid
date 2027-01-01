<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo-light.svg" alt="Shahkelid" height="64">
  </picture>
</h1>

[![CI](https://github.com/davooddv/shahkelid/actions/workflows/ci.yml/badge.svg)](https://github.com/davooddv/shahkelid/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/node-24%2B-339933.svg)](https://nodejs.org)

**A marketing agency panel that runs on your own computer. AI specialists do the analysis and prepare the changes. You approve each one before it touches an ad account.**

Shahkelid is for one owner who manages one or more businesses. You talk to an Agency Director. It hands work to specialists for Meta Ads, Google Ads and SEO, and brings back reports and proposed changes.

![A proposed budget change waiting for approval in the Agency Director chat](docs/images/director.png)

## What it does

- **One chat for the whole agency.** Ask for a report, an audit, a new campaign or an edit. Work on one business or compare several.
- **It tells you what to do next.** The Director looks at the state of the business, recommends one step and does it when you agree.
- **Specialists with skills and managers.** 11 agent roles, each with its own playbooks, and 28 workflows cover paid ads, SEO, reporting and strategy. Managers check the specialists' work.
- **Approval before every change.** Agents only propose. You approve one action, the panel applies it and reads the result back from the account.
- **Reports from real figures.** The panel reads daily campaign figures itself, without a model, and shows trends, comparisons and what needs attention.
- **Your choice of model.** Sign in with Claude or ChatGPT, or use an API key for Anthropic, OpenAI, Gemini, OpenRouter or a compatible service.
- **Automations you can check.** Daily ad checks, weekly reviews and tasks in your own words. One page shows when each runs next and how it went. Every ready-made check starts switched off, and Telegram alerts are optional.
- **Ready for a new business.** A few starting questions prepare its brief and project files, and every agent works from them.
- **Practice cases.** Test an agent against fixed situations with known answers before you trust it.

![The Automations page with the next run and last result of each task](docs/images/automations.png)

![A 30-day business report with its target, figures and daily chart](docs/images/report.png)

<sub>Screenshots show the dark theme with invented sample data. A light theme is included.</sub>

## Quick start

You need [Node.js 24 or later](https://nodejs.org) and Chrome or Edge. Windows is the main platform. Linux is supported for [hosting](docs/operations.md#run-on-a-linux-vps).

```bash
git clone https://github.com/davooddv/shahkelid.git
cd shahkelid
npm ci
npm run build
npm start
```

Open http://127.0.0.1:4317, then:

1. Go to **Connections → Agency model** and connect a model.
2. Choose **Add a business** in the workspace menu.
3. Connect the ad account or Search Console property you want to work on.
4. Ask the Director for a read-only report first. Changes to ads stay off until you allow them.

On Windows you can double-click `start.cmd` to run the panel in the background, and `stop.cmd` to stop it. Schedules run only while the panel is running.

Model usage is billed by the provider you connect, or counts toward your plan with them.

## How it works

```mermaid
flowchart LR
  You -->|ask| Director[Agency Director]
  Director --> Specialists
  Specialists -->|read only| Accounts[Ad accounts and Search Console]
  Specialists --> Proposal[Proposed change]
  Proposal -->|you approve| Operator[Execution Operator]
  Operator -->|apply, then read back| Accounts
```

| Folder | Contents |
| --- | --- |
| `server/` | Express API, SQLite storage, agent engine, scheduler and policy checks |
| `web/` | React interface |
| `skills/` | Marketing playbooks the agents share |
| `evals/` | Practice cases for the agents |
| `deploy/` | systemd and Caddy templates for a private server |

See [Architecture](docs/architecture.md) for what each file does.

## Safety

These rules are enforced in code and cannot be switched off:

- Agents are read-only on ad platforms. Write tools open for one approved action at a time.
- New campaigns, ad sets, ad groups and ads are created paused. Switching one on needs its own approval.
- The panel never deletes ad entities. Lifting a negative keyword is the only removal.
- Agents read only their own business folder and work files. Credential files are refused.

The panel listens on your computer only and has no login in that mode. Hosting it requires a password and HTTPS. It is built for a single owner, so do not share one installation between independent clients. See [Security](SECURITY.md) for details and for how to report a problem.

## Documentation

- [Operations](docs/operations.md): setup, connections, daily use, hosting, backup
- [Architecture](docs/architecture.md): the parts and the rules they enforce
- [Release readiness](docs/release-readiness.md): what to verify before using it on live accounts
- [Agent knowledge sources](docs/agent-knowledge-sources.md): where the playbooks' advice comes from
- [Changelog](CHANGELOG.md)

## Development

```bash
npm run check        # TypeScript
npm test             # module tests with temporary data and simulated providers
npm run build
npm run smoke:panel  # browser test, needs Chrome or Edge
```

Read [Contributing](CONTRIBUTING.md) before opening a pull request.

## License

[Apache-2.0](LICENSE). The bundled Bricolage Grotesque font is under the [SIL Open Font License](web/public/fonts/OFL.txt). The Claude Agent SDK is installed from npm under Anthropic's own terms.

Shahkelid is an independent project. It is not affiliated with Meta, Google, Anthropic or OpenAI.
