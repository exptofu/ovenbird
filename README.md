# Bird Walk Checklists

A GitHub Pages site and Cloudflare Worker for collecting eBird usernames or emails during a bird walk. An organizer names a walk, shares its QR code, and views or downloads responses using a separate private link. The organizer page loads responses immediately and refreshes them every 10 seconds while visible. The download is a plain-text, comma-separated list for sharing the checklist in eBird.

The progress indicator fills during the 10-second wait between refreshes and stays full while checking for responses. The next wait starts after the check completes. Refreshing pauses in hidden tabs and resumes immediately when the page becomes visible.

**Email participant list** opens a draft in the organizer's email app with the count and identifiers of currently displayed responses, excluding removed entries. Check the list for new submissions, then enter a recipient and send the draft. The site does not send email or share the checklist automatically; use the text download if an email app is unavailable or the list is too long for a mail link.

If the walk name is left blank, it defaults to the organizer's local date and time. Organizers can remove responses from the list and download, and restore them from the collapsed **Removed** section until the walk expires.

Choose Birds Georgia or Unaffiliated when creating a walk. Participants see an optional Birds Georgia donation link only after joining a Birds Georgia walk. Existing walks are treated as Birds Georgia walks.

The site follows the browser or system light/dark preference until the theme toggle is used. The chosen theme is saved in the browser.

Anyone can create a walk. Both links are bearer links: anyone with the participant link can submit, and **anyone with the organizer link can view or download all responses**. The participant link is in the QR code and can also be copied using **Copy Attendee URL**; the organizer link is the address of the organizer page when viewed in a browser. Save it privately; it cannot be recovered. The links do not include an organizer email or participant details.

Walks expire seven days after creation. They cannot be used after that time, and an hourly scheduled cleanup deletes expired walks and responses, normally within an hour of expiration. Cloudflare's backups may retain deleted data longer. Download and store the text file responsibly, and delete it when it is no longer needed.

The browser stores organizer links, names, and expiration times in local storage on the current device. Anyone with access to that browser can use the links. Clearing browser data or removing a saved walk removes its local link, not the server data; expired entries are removed when the saved-walk list is opened. Save a private copy of each link if it may be needed on another device or after browser data is cleared.

Use **Install Bird Walk** on the main page to install the app, or follow the browser-specific instructions shown there. An internet connection is required. Some browsers keep installed-app storage separate, so existing saved walks may not transfer. Installed apps may not have an address bar for copying organizer links; use a browser if you need to save or transfer a link.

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

For an existing database created before response removal was added, run `npx wrangler d1 execute bird-walk --remote --file worker/migrations/add-response-removal.sql` once before deploying the updated Worker. This preserves existing responses. Use `--local` instead of `--remote` for an existing local database; a newly initialized database already includes this column.

For an existing database created before walk types were added, run `npx wrangler d1 execute bird-walk --remote --file worker/migrations/add-walk-type.sql` once before deploying the updated Worker and frontend. Use `--local` instead of `--remote` for an existing local database; a newly initialized database already includes this column. Deploy the updated Worker before the frontend.

## Local development

For local development, create a local database with `npx wrangler d1 execute bird-walk --local --file worker/schema.sql`. Use [Cloudflare's Turnstile test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) locally: put the test site key in `VITE_TURNSTILE_SITE_KEY` and the local Worker URL in `VITE_API_URL` in an untracked `.env.local` file. Start the frontend with `npm run dev`, and start the Worker with `npx wrangler dev --local --var FRONTEND_ORIGIN:http://127.0.0.1:5173 --var TURNSTILE_SECRET:1x0000000000000000000000000000000AA`. These development-only overrides leave the production configuration unchanged. Never use the test keys in production.

Run `npm test` and `npm run build` to validate changes.
