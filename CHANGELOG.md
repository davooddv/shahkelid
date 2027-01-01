# Changelog

This project follows [Semantic Versioning](https://semver.org).

## 1.1.0

### Added

- **Automations page.** Everything that runs by itself in one place: next run, last result and recent history. Create your own automations in plain words, from the page or from chat.
- **Starting questions for a new business.** The answers go to every agent, and the panel prepares the brief and the project folders from them.
- **Recommended next step.** The Director closes finished work with one step and does it when you agree.
- The Director can use the public web for outside facts without being asked to, unless you tell it not to.

### Changed

- Schedules moved from Team and activity to Automations.
- Adding a business from the menu now opens its chat with the starting questions.
- “What should we do next?” gets a recommendation before any work starts.
- A budget cap for every campaign is staged as a panel setting and needs no ad account.

### Fixed

- An empty Director chat opens at the top instead of scrolled down.
- A message that mentions Instagram is no longer misread as a conditional sentence when it sets a schedule in Persian.

## 1.0.0

First public release, under the name Shahkelid (formerly Agency OS).

### Security

- Agent file tools are limited to the business folder and work files. Before, a search could start in a folder that held credentials, and a role with write access could reach the database file.
- Added a Content Security Policy to every panel response.
- Agent text no longer loads remote images, forms or styles, which could have carried data out of the panel.
- Video downloads check the resolved address and refuse private network addresses.
- Updated `cross-spawn`, `dompurify` and `hono` to versions without known vulnerabilities.
