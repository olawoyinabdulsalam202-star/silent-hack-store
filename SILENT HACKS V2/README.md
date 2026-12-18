# Silent H4X

Express + Supabase (Postgres) backend serving the store and admin pages.

## Run locally

1. `npm install`
2. `npm run migrate` (creates all tables in Supabase once)
3. `npm start`
4. Store: http://localhost:3000  Admin: http://localhost:3000/admin

The admin access code is the same one in `pass.txt`. To change it:
`npm run hash-admin -- "new code"` and put the output in `ADMIN_CODE_HASH`.

## Deploy

Push to GitHub and deploy on Render, Railway or Fly as a Node web service.
Build command `npm install`, start command `npm start`, and add every variable from `.env`
in the host's environment settings. Run `npm run migrate` once.

Keep `.env` out of git. If the store pages are hosted on a different domain than the API,
set `window.SH4X_API="https://your-api-domain"` before the scripts in both HTML files
and put the page domain in `CORS_ORIGINS`.
