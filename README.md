# Claude Code Savings Tracker

> Is your Claude subscription worth it? Find out from your own usage.

A [Claude Code](https://claude.com/claude-code) plugin that reads your local
session transcripts, prices every model response at public **Claude API rates**
and compares the result with the flat monthly fee you pay for your
subscription. It answers one question: *how much would I have saved — or lost —
without the subscription?*

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-d97757)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Version](https://img.shields.io/badge/version-0.2.0-informational)

---

## Features

- **Monthly verdict** — API-equivalent cost of this month vs. your fee, with an
  end-of-month projection and today / last-7-days figures.
- **History chart** — one bar per month, drawn against your fee, green when the
  subscription pays off and red when it does not.
- **Breakdown by model** — Opus, Sonnet, Haiku, Fable… with their share of the
  total.
- **Top projects** — the five working directories that consume the most.
- **Live status line** — e.g. `💸 nov: API 115,03 $ · 5,8× tu cuota`, refreshed
  as you work.
- **One-click plan selection** — Pro, Max 5x, Max 20x, or any custom amount.
- **Incremental and persistent** — each transcript is read once and only new
  bytes are parsed afterwards; totals survive even after Claude Code cleans up
  old transcripts.
- **Private by design** — everything runs locally. No network calls, no
  telemetry, no data leaves your machine.

## Preview

```
nov: tu uso vale 115,03 $ en API
la suscripción te ahorra 95,03 $ (5,8× lo que pagas)
Hoy 6,12 $ · últimos 7 días 41,80 $ · previsión a fin de mes 127,81 $ (6,4× la cuota)

Por mes
oct 2026  █████               34,57 $
nov 2026  ██████████████████ 115,03 $
cuota     ███                 20,00 $

Total desde 2026-10-22: pagado 40,00 $ · API 149,60 $
la suscripción te ahorra 109,60 $ (3,7× lo que pagas)

Por modelo
Opus 5.5      146,90 $ 98 %
Sonnet 5.5      2,61 $ 2 %
Haiku 5.5       0,09 $ 0 %

Tu plan:  [ Pro 20 $ ]  Max 5x 100 $  Max 20x 200 $  Actualizar
```

*(The interface is in Spanish; figures above are illustrative.)*

## Installation

At the prompt of a Claude Code terminal session:

```
/plugin install ahorro-suscripcion --marketplace RaulGalera/claude-code-savings-tracker
```

From a shell:

```bash
claude plugin install ahorro-suscripcion --marketplace RaulGalera/claude-code-savings-tracker
```

In the Claude desktop app, where `/plugin` does not run: click **+** next to the
prompt box → **Plugins** → **Add marketplace** with
`RaulGalera/claude-code-savings-tracker`, then **Add plugin**.

Answer `y` to add the marketplace and pick a scope (user scope recommended). The
plugin is active immediately — no restart needed.

## Usage

| Command | What it does |
| --- | --- |
| `/ahorro` | Opens the pane and prints a text summary |
| `/ahorro pro` · `/ahorro max5` · `/ahorro max20` | Sets the fee to 20 $, 100 $ or 200 $ per month |
| `/ahorro precio 45` | Sets any custom monthly fee (USD) |

The default fee is **20 $/month** (Pro). The chosen fee is remembered across
sessions.

## How it works

```
~/.claude/projects/**/*.jsonl ──► incremental reader ──► per-file cache ($.store)
                                         │                        │
                                  dedupe by message id      days · models · projects
                                         │                        │
                                   price each response ──► summary state ──► pane + status line
```

1. **Discovery** — walks `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`)
   recursively, including sub-agent transcripts.
2. **Incremental parsing** — reads each file in 2 MiB ranges from the last
   offset it reached, handling partial lines and multi-byte characters, so a
   growing transcript costs only its new bytes.
3. **Deduplication** — streaming writes the same message several times; each
   API response is counted once by its message id.
4. **Pricing** — each response's `usage` block is priced per model:

   | Model | Input | Output | Cache read | Cache write 5 min / 1 h |
   | --- | ---: | ---: | ---: | ---: |
   | Opus 5.5 | 4 $ | 20 $ | 0,20 $ | 1,25× / 2× input |
   | Sonnet 5.5 | 2 $ | 10 $ | 0,10 $ | 1,25× / 2× input |
   | Haiku 5.5 | 0,10 $ | 0,50 $ | 0,01 $ | 1,25× / 2× input |
   | Fable 5.2 | 8 $ | 40 $ | 0,20 $ | 1,25× / 2× input |

   *USD per million tokens. Older models are covered too; fast mode is billed at
   2×. See `ratesFor()` in [`hooks/register.tsx`](hooks/register.tsx).*

5. **Aggregation** — totals are kept per day, model and project, then rolled up
   into months for the verdict.
6. **Refresh** — on session start, after each turn (at most once a minute) and
   on demand from the pane.

## Limitations

- It is an **estimate** based on public list prices, not your bill.
- It only sees **Claude Code** usage on this machine — chats on claude.ai or the
  mobile apps also count toward your subscription but are not included.
- The first month with data is counted as a full month of fee.
- History starts from the oldest transcript still on disk; from installation on,
  the plugin keeps its own totals.

## Project structure

```
.
├── .claude-plugin/
│   ├── plugin.json        # Plugin manifest
│   └── marketplace.json   # Makes the repo installable with one line
├── hooks/
│   ├── hooks.json         # Registers the hooks module
│   └── register.tsx       # Hooks: scanning, pricing, command, pane (TSX)
├── types/
│   └── index.d.ts         # Typed contract for the plugin's state
├── tsconfig.json
├── CHANGELOG.md
└── LICENSE
```

## Development

Run Claude Code with the plugin loaded from a local checkout:

```bash
git clone https://github.com/RaulGalera/claude-code-savings-tracker
claude --plugin-dir ./claude-code-savings-tracker
```

Validate the manifest and hooks module:

```bash
claude plugin validate ./claude-code-savings-tracker
```

When the plugin loads, Claude Code writes its API types to
`.claude-plugin/types/` (git-ignored), and `tsc -p .` type-checks the module.

## License

[MIT](LICENSE) © Raul Galera
