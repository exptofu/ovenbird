# Bird Walk Checklists

A GitHub Pages site and Cloudflare Worker for collecting eBird usernames or emails during a bird walk. An organizer names a walk, shares its QR code, and views or downloads responses using a separate private link. Use **Refresh responses** to check for new entries. The download is a plain-text, comma-separated list for sharing the checklist in eBird; submissions are not sent by email.

Anyone can create a walk. Both links are bearer links: anyone with the participant link can submit, and **anyone with the organizer link can view or download all responses**. Save the organizer link privately; it cannot be recovered. The links do not include an organizer email or participant details.

Walks expire seven days after creation. They cannot be used after that time, and an hourly scheduled cleanup deletes expired walks and responses, normally within an hour of expiration. Cloudflare's backups may retain deleted data longer. Download and store the text file responsibly, and delete it when it is no longer needed.

The browser stores organizer links, names, and expiration times in local storage on the current device. Anyone with access to that browser can use the links. Clearing browser data or removing a saved walk removes its local link, not the server data; expired entries are removed when the saved-walk list is opened. Save a private copy of each link if it may be needed on another device or after browser data is cleared.

## Setup

Requirements: Node.js 24, a Cloudflare account with Workers and D1, and a GitHub repository with Pages enabled.

1. Run `npm install` and sign in with `npx wrangler login`.
2. Create the database with `npx wrangler d1 create bird-walk`, or use an existing database. In `wrangler.jsonc`, update the existing `DB` binding's `database_name` and `database_id` to match it; do not add a second binding. Apply the schema with `npx wrangler d1 execute bird-walk --remote --file worker/schema.sql` (replace `bird-walk` with the configured name if different).
3. Create a [Turnstile widget](https://dash.cloudflare.com/?to=/:account/turnstile) for your GitHub Pages hostname. Put its **site key** in `public/config.js`; configure its **secret key** with `npx wrangler secret put TURNSTILE_SECRET`. Never commit the secret.
4. Set `FRONTEND_ORIGIN` in `wrangler.jsonc` to your Pages origin, e.g. `https://exptofu.github.io` (no path or trailing slash). It controls browser CORS, not authentication.
5. Run `npm run worker:deploy`. Copy the Worker URL into `apiUrl` in `public/config.js` (no trailing slash).
6. Configure GitHub Pages to deploy using GitHub Actions, then push the repository. The included workflow builds and deploys the static site. If using a custom domain, update the Turnstile hostname and `FRONTEND_ORIGIN`.

The Worker uses Turnstile and per-IP rate limiting to discourage abuse, but these do not guarantee prevention of malicious submissions or unexpected usage. Monitor Cloudflare usage and errors. The organizer link is the authorization mechanism; do not share it with participants.

If upgrading a database created with the earlier schema without walk names, run `npx wrangler d1 execute bird-walk --remote --command "ALTER TABLE walks ADD COLUMN name TEXT NOT NULL DEFAULT 'Bird walk'"` before deploying the updated Worker. For a local database, replace `--remote` with `--local`.

## Local development

Run `npm run dev` for the frontend. For the Worker, create a local database with `npx wrangler d1 execute bird-walk --local --file worker/schema.sql`, set `FRONTEND_ORIGIN` to `http://127.0.0.1:5173`, and add `TURNSTILE_SECRET` to an untracked `.dev.vars` file. Use [Cloudflare's Turnstile test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) locally, and set the local Worker URL and test site key in `public/config.js`. Run `npm run worker:dev` in another terminal. Restore production public configuration before deployment; never use the test keys in production.

Run `npm test` and `npm run build` to validate changes.
