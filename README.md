# Token Launch Radar

[![make.fun token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/c/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/tufeeq/token-launch-radar/rank.svg)](https://make.fun/c/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/tufeeq/token-launch-radar/reward.svg)](https://make.fun/c/token-radar-01)

Entry for the [make.fun](https://make.fun/c/token-radar-01) bounty **token-radar-01** ("Build the best token launch radar") on [make.fun](https://make.fun) — [bounty page](https://make.fun/bounty/token-radar-01)

A protocol's launch is the token it may issue one day. This radar reads the sealed DefiLlama
snapshot, finds the protocols that record no token (and are not wrapped, staked, bridged or
exchange products of tokens that already trade), prices each launch the way the market prices
its already-launched peers, and shows a reader how to farm each one.

## Run it

Requires Node.js 22.18 or later (Node 24 works). No dependencies, no build step, no network.

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

In the grader's container the defaults apply: snapshot at `/input/snapshot.json`, output to
`/output`. Open `out/dashboard/index.html` in a browser (it reads `../data.js`, so serve the
`out/` folder or open the file directly — it renders fully offline).

## What it writes

- `board.json` — the ranked board: every watchlist protocol plus the largest early pre-token
  protocols below the floor (220 rows). Each row carries rank, implied value, a p25–p75 value
  band, launch score, confidence, the full model breakdown, and 5–8 farm steps.
- `data.js` — the same radar data for the dashboard.
- `dashboard/` — static page: filterable/sortable board, per-protocol detail view with valuation
  breakdown and farm plan, methodology panel, a model sandbox that re-prices the board live,
  peer-multiple table, live-token context table, CSV export.
- `screenshots/` — board, detail view, filtered view.
- `dossier.json` — written with `buildDossier` from `vendor/makefun-board.ts`.

## The model (peer-comp-1)

Implied value follows only from the snapshot's own figures:

```
implied = tvl_usd
        x category peer multiple   (median mcap/TVL of launched peers in the category,
                                    clamped 0.05x-3.0x; thin categories shrink to the global median)
        x momentum factor          (7d TVL growth clamped to -50%..+100%, damped by 0.35)
        x maturity factor          (0.75 -> 1.0 across two years of tracked age)
        x breadth factor           (+2% per extra chain, capped +10%)
```

The band uses the category's 25th/75th percentile multiples. A separate launch score (0–100)
rates launch ripeness from age band, momentum, size and peer-pricing tightness. No protocol
name is special-cased; the same function scores every row. Values are estimates of what a
launch would be worth at peer multiples with today's record — not predictions that a token
will exist.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard data + dossier out.
- `lib/model.ts` — peer comps, valuation, launch score, farm plans, gate checks.
- `dashboard/` — `index.html`, `app.css`, `app.js` (no framework, no network calls).
- `vendor/makefun-board.ts` — make.fun's dossier library from the kit, unmodified.
- `screenshots/` — the three dossier screenshots.
- `transcripts/` — agent build transcript log.

## License

MIT. See `LICENSE`. Built by TAG with AI coding assistance.
