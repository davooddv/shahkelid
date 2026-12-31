# Shahkelid

Shahkelid is a local Windows marketing panel. `server/` holds the Express API, SQLite storage and Claude agent runner. `web/` holds the React interface. `skills/` contains shared marketing playbooks, and `evals/` contains agent practice cases. Client-specific facts and connector settings belong in the selected client project.

Before asking for access, inspect the selected project's existing connections and available shared integrations. Use minimal authorized read-only checks, distinguish configuration from verified access and ask only for what remains missing. Test the panel in an isolated internal browser. Leave the operator's personal browser and profile untouched unless explicitly requested.

Use `npm run check`, `npm test` and `npm run build` to validate changes. Module tests use temporary data. Practice cases run against the model when launched from the panel.

Preserve the approval flow when changing advertising tools. Agents propose changes. The operator applies a single approved action, verifies the result and creates new ad entities paused. Keep credentials and live client data out of source changes and test fixtures.

When changing an agent, review its registry entry, assigned skills and practice cases together. Document workspace setup changes in `docs/operations.md`.
