# Security

## Report a problem

Use [private vulnerability reporting](https://github.com/davooddv/shahkelid/security/advisories/new). Do not open a public issue. Include the steps to reproduce and the effect. Leave out real credentials and client data.

Fixes are made on the `main` branch, which is the only supported version.

## What the panel protects

- **Local by default.** The server listens on `127.0.0.1` and has no login in that mode. Anyone who can use your computer account can use the panel. It checks the `Host` and `Origin` of requests so other websites cannot drive it.
- **Hosted mode needs a password.** With `AGENCY_DEPLOYMENT=vps` or `AGENCY_PUBLIC_ORIGIN`, the panel refuses to start without a password of at least 24 characters. Put it behind HTTPS and keep port 4317 private.
- **One owner.** There are no separate user accounts or roles. Do not give independent clients access to the same installation.
- **Agents are treated as untrusted.** `server/policy.ts` checks every tool call. Agents cannot read credential files, and write tools open only for one approved action. New ad entities are created paused.
- **Web content is treated as untrusted.** Agent output is sanitised, remote images in it are dropped, and page and video fetches refuse private network addresses.

## Where secrets live

Sign-ins and keys are stored unencrypted in `secrets/`, readable by your user account. Project data is in `data/`. Both are ignored by git. Encrypt your disk and your backups.

Text you send to the Director, and the account figures agents read, go to the model provider you connect.
