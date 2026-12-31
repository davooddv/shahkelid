# Changelog

This project follows [Semantic Versioning](https://semver.org).

## 1.0.0

First public release, under the name Shahkelid (formerly Agency OS).

### Security

- Added a Content Security Policy to every panel response.
- Agent text no longer loads remote images, forms or styles, which could have carried data out of the panel.
- Video downloads check the resolved address and refuse private network addresses.
- Updated `cross-spawn`, `dompurify` and `hono` to versions without known vulnerabilities.
