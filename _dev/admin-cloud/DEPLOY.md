# Deploying the online admin (handoff for Claude Code on Prakrisht's laptop)

You are deploying `_dev/admin-cloud`, a Cloudflare Worker, to Prakrisht's Cloudflare account. The account already runs
other things (a campus app). **Do not touch anything else in that account.** Use the free `*.workers.dev` address only:
no DNS changes, no custom domain, and leave the `routes` line in `wrangler.toml` commented out.

What it is: the website admin, online. People sign in with an email one-time code (Cloudflare Access). Every save
becomes one commit on `beetrandahiya/dhinfratech` `main`, and GitHub Pages puts it live on www.dhinfratech.in in about
a minute. The repo is **public**, so emails and keys must never be committed: they go in Worker secrets.

Needs Node **22.12+** (`node -v`). Run everything below from `_dev/admin-cloud` after `git pull`.

## 0. Ask Prakrisht for

1. The **two email addresses** allowed in, plus a first name for each (commit messages say "by <name>").
2. A **GitHub fine-grained token**. He makes it in the browser, because it can't be created from the CLI:
   github.com → profile picture → **Settings → Developer settings → Personal access tokens → Fine-grained tokens →
   Generate new token**:
   - Name: `dhinfratech-admin`. Expiration: the longest offered.
   - Resource owner: `beetrandahiya`.
   - Repository access: **Only select repositories** → `dhinfratech`.
   - Permissions → Repository permissions → **Contents: Read and write**. Nothing else.
   - Generate, then paste it straight into the `wrangler secret put` prompt in step 2 (it starts with `github_pat_`).

## 1. Install and check the login

```bash
npm install
npx wrangler whoami
```

`whoami` must show Prakrisht's account. If several accounts are listed, set `account_id` in `wrangler.toml` to the
right one (ask him which).

## 2. Secrets (never written to any file)

```bash
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put ALLOWED_EMAILS
```

`ALLOWED_EMAILS` is `first@gmail.com=Prakrisht,second@gmail.com=Name`. If wrangler offers to create the Worker
`dhinfratech-admin`, answer yes.

## 3. Deploy

```bash
npm run deploy
```

Note the printed address, `https://dhinfratech-admin.<subdomain>.workers.dev`. Opening it now shows the admin page, but
every action is refused with "sign-in isn't set up yet". That is expected until step 5.

## 4. Turn on Cloudflare Access for that address (dashboard, about 2 minutes)

Do this with Prakrisht in the Cloudflare dashboard, or with the Cloudflare API if you have a token with
*Access: Apps and Policies: Edit*. Wrangler can't do this part.

1. **Workers & Pages → dhinfratech-admin → Settings → Domains & Routes**: on the `workers.dev` row, turn on
   **Cloudflare Access**. If Zero Trust has never been used on this account, it first asks for a team name (for example
   `dreamheights`) and the **Free** plan.
2. Open **Manage Cloudflare Access** (or Zero Trust → Access → Applications → the new app):
   - Policy: **Allow**, Include → **Emails** → the same two addresses as `ALLOWED_EMAILS`. Remove any other include rule.
   - Login methods: **One-time PIN** only. If it's missing: Zero Trust → Settings → Authentication → Add new → One-time PIN.
3. Copy the application's **AUD tag**, and the **team domain** (Zero Trust → Settings → Team name and domain, like
   `dreamheights.cloudflareaccess.com`).

## 5. Point the Worker at Access and deploy again

In `wrangler.toml` set:

```toml
TEAM_DOMAIN = "dreamheights.cloudflareaccess.com"
ACCESS_AUD = "<the AUD tag>"
```

Then `npm run deploy`. These two values are not secret, so committing them is fine.

## 6. Check it

1. In a private window, open the workers.dev address: Cloudflare asks for an email. Use one of the two addresses, type
   the code from the email, and the admin opens with the name at the top right.
2. Change one small thing (a project summary), press **Save**, and see "Saved. Live on dhinfratech.in in about a minute."
   with a link to the GitHub commit. Change it back.
3. Run `curl -sI https://dhinfratech-admin.<subdomain>.workers.dev/api/data`. It must not return `200`: expect a
   redirect to the sign-in page. An address that isn't on the list gets no code.
4. On github.com → `dhinfratech` → **Actions**, a "Rebuild pages" run appears after each save, usually ending with
   "already up to date". If it fails with a permission error, set Settings → Actions → General →
   **Workflow permissions → Read and write**.

## Later

- New website code (`git pull` shows changes in `_dev/tools`, `_dev/admin` or `_dev/admin-cloud`): run `npm run deploy` again.
- Token expired ("The GitHub key has expired"): make a new token (step 0.2), then `npx wrangler secret put GITHUB_TOKEN`. No deploy needed.
- Add or remove a person: update the Access policy **and** `npx wrangler secret put ALLOWED_EMAILS`.
- Logs: `npx wrangler tail`.

More detail on every point is in `SETUP.md`.
