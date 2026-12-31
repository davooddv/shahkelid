# Contributing

Thank you for helping. For anything larger than a small fix, open an issue first so we can agree on the approach.

## Set up

You need Node.js 24 or later. Windows is the main platform. Linux is supported for hosting.

```bash
npm ci
npm run build
npm start
```

To work beside a panel you already use, give the second one its own port and folders with `PORT`, `AGENCY_DATA_DIR` and `AGENCY_SECRETS_DIR`.

## Before you open a pull request

```bash
npm run check
npm test
npm run build
npm run smoke:panel
```

`npm test -- t3 t9` runs only those modules. Tests use temporary databases and simulated providers, so they need no accounts. The smoke test needs Chrome, Edge or Playwright Chromium.

## Rules that keep the project safe

- Agents propose. The operator applies one approved action and the result is read back. Do not add a path around this.
- New ad entities are created paused.
- Never commit credentials, account IDs, client names or real figures, including in tests. Use invented names and `example` domains.
- When you change an agent, review its entry in `server/registry.ts`, its skills in `skills/` and its practice cases in `evals/` together.
- User-facing text needs English and Persian. Persian strings are in `web/src/fa.json`.

## Code review

Changes can be reviewed with [Open Code Review](https://github.com/alibaba/open-code-review). It selects the files and the rules. In delegation mode your own coding agent does the review, so no extra API key is needed:

```bash
npm install -g @alibaba-group/open-code-review
ocr delegate preview --from main
ocr delegate rule server/policy.ts
```

By contributing you agree that your work is licensed under [Apache-2.0](LICENSE).
