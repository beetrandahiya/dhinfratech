# Online admin: setup

> **Short version for deploying: [DEPLOY.md](DEPLOY.md)** (workers.dev address, no DNS changes). This file has the detail.

The same admin as on the laptop, but on the internet, for the owner and his brother on any device. Signing in uses a code sent by email, and only the two allowed addresses get in. Each save is a commit to GitHub (`beetrandahiya/dhinfratech`, branch `main`), and the live site updates about a minute later.

You need: a Cloudflare account, Node.js **22.12 or newer**, access to the GitHub repo, and the two email addresses. Everything below is free.

## 1. Make the GitHub key

1. On github.com, click your profile picture, then **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Token name**: `dhinfratech-admin`. **Expiration**: the longest allowed (up to a year). Put a reminder in your calendar a week before it ends.
3. **Resource owner**: `beetrandahiya`.
4. **Repository access**: **Only select repositories** → `beetrandahiya/dhinfratech`.
5. **Permissions → Repository permissions → Contents: Read and write**. Leave everything else as it is (GitHub adds **Metadata: Read-only** by itself).
6. Click **Generate token** and copy it (it starts with `github_pat_`). GitHub shows it only once.

## 2. Put the admin on Cloudflare

In a terminal, in the website folder:

1. `cd _dev/admin-cloud`
2. `npm install`
3. `npx wrangler login`. A browser opens: click **Allow**.
4. `npx wrangler secret put GITHUB_TOKEN`, paste the key from step 1 and press Enter. If it asks to create the Worker `dhinfratech-admin`, answer **yes**.
   Then `npx wrangler secret put ALLOWED_EMAILS` and enter the two addresses with a first name each, like `you@gmail.com=Prakrisht,brother@gmail.com=Deepak`. It is a secret because this repository is public.
5. `npm run deploy`. It prints the address, like `https://dhinfratech-admin.<your-name>.workers.dev`.

Until step 4 is done the admin refuses every request ("isn't set up yet"). That is on purpose.

Later, to update the online admin after the website code changes: `git pull`, then `npm run deploy` in this folder.

## 3. Choose the address

The domain's DNS is at GoDaddy now (nameservers `ns59.domaincontrol.com` and `ns60.domaincontrol.com`).

**Option A (recommended): move DNS to Cloudflare (free) and use `admin.dhinfratech.in`.**

1. **First**, in GoDaddy open **My Products → dhinfratech.in → DNS** and take a screenshot of every record. Note any **MX** and **TXT** records (email, Google verification); they must be copied.
2. In Cloudflare: **Add a domain** → `dhinfratech.in` → **Free** plan.
3. Cloudflare copies the records it finds. Check that these are there (add any that are missing), all set to **DNS only** (grey cloud), so GitHub Pages keeps working exactly as now:

   | Type | Name | Content |
   | --- | --- | --- |
   | A | `@` | `185.199.108.153` |
   | A | `@` | `185.199.109.153` |
   | A | `@` | `185.199.110.153` |
   | A | `@` | `185.199.111.153` |
   | CNAME | `www` | `beetrandahiya.github.io` |
   | MX, TXT | as in GoDaddy | as in GoDaddy |

4. Cloudflare shows two nameservers (like `anna.ns.cloudflare.com`). In GoDaddy: **dhinfratech.in → DNS → Nameservers → Change nameservers → I'll use my own nameservers**, enter the two Cloudflare names in place of `ns59/ns60.domaincontrol.com`, then **Save**.
5. Wait for Cloudflare's email saying the domain is active (minutes, sometimes a few hours). Check that www.dhinfratech.in and email still work.
6. In `wrangler.toml`, delete the `#` at the start of the `routes = …` line, then run `npm run deploy`. Cloudflare sets up `admin.dhinfratech.in` with HTTPS by itself.
7. After step 4 works, you can set `workers_dev = false` in `wrangler.toml` and deploy again, so the admin answers at only one address.

**Option B: keep DNS at GoDaddy and use the `workers.dev` address** from step 2.5. Nothing changes at GoDaddy.

## 4. Sign-in (Cloudflare Access)

1. In the Cloudflare dashboard, open **Zero Trust**. The first time, choose a team name (for example `dreamheights`, which gives the team domain `dreamheights.cloudflareaccess.com`) and the **Free** plan. It may ask for a card; the Free plan costs nothing.
2. **Settings → Authentication → Login methods**: check that **One-time PIN** is listed. If not: **Add new → One-time PIN → Save**.
3. Make the application:
   - **Option A:** **Access → Applications → Add an application → Self-hosted**. Name: `Dream Heights admin`. **Application domain**: `admin.dhinfratech.in`. Session duration: 24 hours. Under login methods, tick only **One-time PIN**.
   - **Option B:** **Workers & Pages → dhinfratech-admin → Settings → Domains & Routes**, then on the `workers.dev` line turn on **Cloudflare Access**, and open **Manage Cloudflare Access** to edit the application it makes.
4. **Policy**: name `Owner and brother`, **Action: Allow**, **Include → Emails** → type the two email addresses. Remove any other rule. Save the policy and the application.
5. Open the application again and copy its **Application Audience (AUD) Tag** (on the Overview or Basic information tab).
6. Find the team domain under **Zero Trust → Settings → Team name and domain** (like `dreamheights.cloudflareaccess.com`).
7. In `wrangler.toml`, fill in:
   ```toml
   TEAM_DOMAIN = "dreamheights.cloudflareaccess.com"
   ACCESS_AUD = "the AUD tag from step 5"
   ```
   Keep the `ALLOWED_EMAILS` secret (step 2.4) on the same two addresses as the policy. Then run `npm run deploy`.

The admin checks the sign-in itself on every request too (signature, application, team, expiry and email), so it stays locked even if Access were switched off by mistake.

## 5. Let the GitHub Action push

The workflow `.github/workflows/rebuild-pages.yml` rebuilds the pages whenever content changes on `main`, and commits them if they differ. It keeps the live site right even if the online admin is running an older copy of the page generator.

On github.com: **beetrandahiya/dhinfratech → Settings → Actions → General → Workflow permissions → Read and write permissions → Save**.

After each save, the **Actions** tab shows a **Rebuild pages** run. Usually it ends with "The pages are already up to date".

## 6. Test it

1. In a private (incognito) window, open the admin address. Cloudflare's sign-in page appears. Enter one of the two addresses, type the code from the email, and the admin opens with that email at the top right.
2. Change something small, like a project's summary, and press **Save**. You should see "Saved. Live on dhinfratech.in in about a minute." with a link to the change on GitHub. Refresh www.dhinfratech.in a minute later, then change it back.
3. In a new private window, try an address that is **not** on the list. No code arrives (or Cloudflare says the address has no access), so it can't get in.
4. Check that the admin itself refuses requests that skip the sign-in: `curl -i https://<admin address>/api/data` should give Cloudflare's sign-in redirect (302). If the `workers.dev` address is still on and not protected, `curl -i https://dhinfratech-admin.<your-name>.workers.dev/api/data` must answer **401** with "You are not signed in".
5. **Sign out** (top right) ends the session.

## If something goes wrong

The admin explains problems in plain words. The usual ones:

- **"The GitHub key has expired"**: repeat step 1, then run `npx wrangler secret put GITHUB_TOKEN` again. No deploy needed.
- **"The GitHub key isn't allowed…"**: the key is for the wrong repository or lacks **Contents: Read and write**. Make a new one (step 1).
- **"…isn't set up yet"**: finish step 4.7 and set the `ALLOWED_EMAILS` secret.
- **"…is not on the list of people allowed"**: add the address to the Access policy and run `npx wrangler secret put ALLOWED_EMAILS` with the new list.
- **"Someone else saved a change at the same moment"**: press Save again.
- **"The admin needs updating"** (on Recent changes): run `git pull` and `npm run deploy` here. Until then saves still work, but pages take about two minutes because GitHub rebuilds them.
- **Error 1102** ("exceeded resource limits"): the Workers Free plan gives each request 10 ms of computing time, and rebuilding the pages takes about 4 ms, so this should be rare. If it happens often, switch to Workers Paid ($5 a month).
- To see what the Worker is doing: `npx wrangler tail`, then repeat the action.

## Good to know

- Commit messages name who saved, like `Admin: update Royal Green Homes (by Prakrisht)`, using the names in `ALLOWED_EMAILS`. Email addresses never appear in the public repository.
- Photos are made smaller in the browser before upload, exactly as on the laptop. This works on iPhones and iPads too: Safari can't make WebP pictures by itself, so the admin uses its own WebP maker there (it is part of the admin, not downloaded from anywhere else). It is slower, so each photo takes a few seconds.
- The laptop admin (`npm run admin`) still works. Its Publish now takes in changes made online first (`git pull --rebase`) before sending.

## For developers

- `src/` is the Worker: `app.mjs` (routes, request checks, photo previews), `access.mjs` (sign-in check), `repo.mjs` (one commit per save with the Git Data API, retried up to 3 times), `ops.mjs` (the changes), `github.mjs` (REST client). The validation rules are shared with the local admin in `../admin/shared/rules.mjs`; the pages come from `../tools/render.mjs`.
- The admin page is `../admin/index.html`, `admin.js` and `admin.css`, copied into `public/` by `scripts/prepare.mjs` before every dev or deploy, with the WebP encoder for Safari from `../admin/vendor/` (WebAssembly; the page's policy allows it with `'wasm-unsafe-eval'`). Don't edit `public/`.
- `npm test` runs the sign-in, save-pipeline and home-page-photo rules tests against an in-memory fake GitHub. `npm run test:ui` drives the admin in Chromium under `wrangler dev` (it needs Playwright, which is not a dependency), including an iPhone-style 48 MP photo upload. Neither touches the real repository. The laptop admin has its own test: `npm run test:admin` in the website folder.
- `npm run dev` runs the Worker on your computer. Copy `.dev.vars.example` to `.dev.vars` first. **With a real GitHub key, saves made in dev are real commits on the live site.** `DEV_BYPASS_AUTH=1` only works on localhost.
