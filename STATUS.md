# FPL Dashboard — STATUS

## Current stage
Save 04: dashboard deployed and working on Vercel (live data renders).

## What works
- Project folder `fpl-dashboard/` with public GitHub repo `tej10021999/fpl-dashboard`.
- Frontend: `index.html`, `styles.css`, `app.js` (vanilla JS, no build step).
- Data: FPL `bootstrap-static` + `fixtures` via `/api/fpl` proxy (Vercel serverless + local dev proxy).
- Features: KPIs, Elite Picks tabs (Best Value, Budget Gems, Premium, Differentials, Captain), Value XI (4-4-2, £83.0m), scatter chart, fixture heatmap, sortable/filterable player table, player detail modal.
- Local dev: `npm run dev` → http://localhost:5173.
- Production: https://fpl-dashboard-sigma.vercel.app (verified rendering live data).

## Next steps
- Polish responsiveness and add more recommendations if needed.
- Add a squad builder if requested.

## How to run
- Dev: `npm run dev` then open `http://localhost:5173`.
- Deploy: ask to deploy to Vercel; choose a save state.
