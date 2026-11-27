# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-11-27

### Added
- Side pane with this month's API-equivalent cost, end-of-month projection,
  today and last-7-days figures.
- Monthly bar chart against the subscription fee.
- Breakdown by model and top 5 projects by cost.
- Plan buttons (Pro / Max 5x / Max 20x) and `/ahorro pro|max5|max20` shortcuts.
- Status line showing how many times your fee this month's usage is worth.

### Changed
- Per-file cache now keeps daily, per-model and per-project totals.
- Amounts are formatted with a decimal comma.

## [0.1.0] - 2026-11-27

### Added
- First release: `/ahorro` command and pane comparing the subscription fee with
  the API-equivalent cost of Claude Code usage, read incrementally from local
  transcripts.
