# Security

## Report a problem

Use [private vulnerability reporting](https://github.com/davooddv/shahkelid/security/advisories/new). Do not open a public issue. Include the steps to reproduce and the effect. Leave out real credentials and client data.

Fixes are made on the `main` branch, which is the only supported version.

## What the panel protects

- **Local by default.** The server listens on `127.0.0.1` and has no login in that mode. Anyone who can use your computer account can use the panel. It checks the `Host` and `Origin` of requests so other websites cannot drive it.
- **Hosted mode needs a password.** With `AGENCY_DEPLOYMENT=vps` or `AGENCY_PUBLIC_ORIGIN`, the panel refuses to start without a password of at least 24 characters. Put it behind HTTPS and keep port 4317 private.
- **One owner.** There are no separate user accounts or roles. Do not give independent clients access to the same installation.
- **Agents are treated as untrusted.** `server/policy.ts` checks every tool call. File tools stay inside the business folder and refuse credential files. Ad platform write tools open only for one approved action, and new ad entities are created paused.
- **Web content is treated as untrusted.** Agent output is sanitised, remote images in it are dropped, and page and video fetches refuse private network addresses.

## Known limits

Some roles may run shell scripts when they use the Claude Agent SDK on your own computer. Those commands are checked against a list of refused patterns. That list is not a sandbox: a script runs with your account's rights. Run the panel under a separate operating system account if you need a hard boundary. In hosted mode the shell and direct file tools are off.

## Where secrets live

Sign-ins and keys are stored unencrypted in `secrets/`, readable by your user account. Project data is in `data/`. Both are ignored by git. Encrypt your disk and your backups.

Text you send to the Director, and the account figures agents read, go to the model provider you connect.
