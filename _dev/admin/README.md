# Site admin (local only)

A small admin page for updating the Dream Heights website from this laptop. It runs only on this computer and is never part of the public site: it lives in `_dev/`, which GitHub Pages does not publish, and it only answers on `127.0.0.1`.

There is also an **online version** of the same admin, for use from any device: see `_dev/admin-cloud/SETUP.md`. Both use the same page and the same rules.

## Start it

In a terminal, in the website folder:

```
npm run admin
```

The terminal shows an address like `http://127.0.0.1:4321/admin/` and tries to open it in your browser. If port 4321 is busy, it uses the next free one. Press **Ctrl+C** in the terminal to stop it.

**Use Google Chrome or Microsoft Edge.** Photos are resized inside the browser, and other browsers can't always make WebP pictures. You need Node 18 or newer. Nothing needs installing.

Options: `node _dev/admin/server.mjs --port=5000 --no-open --dry-run`. Use `--dry-run` for practice, for example when showing someone around: Publish then only shows what it would do and never sends anything.

## The screens

**Projects.** Every project, with its cover photo, town and status. Press **Add a project** for a new one, or **Edit** to open one.

**Project.** All the details, with hints under each field: name, web address (made from the name, and you can change it), client and logo, type of work, town and state, status and dates, scope, area, units, contract value (type `25 lakh` or `2.5 crore` if you like), architect, summary, description (leave an empty line between paragraphs), home-page position and an optional client quote. Press **Save** at the bottom. Each save rebuilds the website pages on this laptop.

**Photos** (on the project page, after the first save):
- Drag in many photos at once, or press **Choose photos**. iPhone HEIC photos are converted automatically (the converter needs internet the first time).
- Each photo is turned the right way up and saved as WebP at 480, 960 and up to 1600 px wide.
- Drag photos, or use the arrows, to change the order.
- **Make cover** picks the photo used on cards, at the top of the page and in WhatsApp previews. Choosing a new cover also makes a new 1200×630 share image.
- Type a caption and pick a stage (bare site, during construction, finished).
- The bin button deletes a photo and its files.

Photo changes save on their own.

**Site settings.** Company name, registration numbers, phone, WhatsApp, email, office hours, address, map link and social links. **Home page hero slides** are the big rotating photos at the top of the home page: press **Add a slide** and click the photos you want, then drag them into order.

**Publish.** Lists the files that have changed since the last publish. Write a short note about what changed, press **Publish to the live site**, then confirm. The admin then runs `git add -A`, `git commit`, `git pull --rebase origin main` (to take in anything saved with the online admin meanwhile) and `git push origin main`. The live site updates in about a minute.

If the online admin changed the same pages, the pages are simply rebuilt from the combined data. If it changed the very same detail (the same field of the same project, say), nothing is sent and the admin says so; your changes stay saved on the laptop.

**Preview site** (top right) opens this laptop's copy of the website, so you can check it before publishing.

## If something goes wrong

The admin explains what happened and how to fix it in plain words. Some things to know:

- If a change would stop the website from being built, nothing is saved and the files are put back as they were.
- If GitHub asks you to sign in, run `git push origin main` once in a terminal (or use GitHub Desktop), then press Publish again.
- If the page says the admin isn't running, start it again with `npm run admin` and reload the page.

## For developers

- `server.mjs` uses only Node built-ins. It serves the UI at `/admin/` and a read-only preview of the generated site at `/` (never `_dev/` or `.git`).
- The validation rules, picture checks and messages are in `shared/rules.mjs`, which the online admin (`_dev/admin-cloud`) uses too. `admin.js` works in both: `/api/data` reports `mode: 'local'` or `'cloud'`.
- The JSON API is under `/api/`. It only accepts requests from localhost (Host and Origin are checked, and POST bodies must be JSON). Slugs must match `^[a-z0-9]+(-[a-z0-9]+)*$`, every path is checked to stay inside the repo, and request bodies are capped at 60 MB.
- Every change writes `_dev/data/*.json` (1-space indent, real UTF-8, trailing newline kept as the file had it) and runs `node _dev/tools/build.mjs`. If the build fails, the JSON and any moved or added files are rolled back.
- Photo files keep stable names (`<slug>-NN-<width>.webp`). Reordering only changes the JSON. Renaming a project renumbers its files 01, 02, … in their current order.
- Photo pointers in `site.json` (`heroSlides`, `hero.window`, `hero.pills`, `sectionPhotos`) follow their photos when photos move, are renamed or are deleted. A pointer to a deleted photo is dropped; `placeholder:` entries are never touched.
- `GET /api/check` reports any mismatch between the JSON and the files on disk.
- Photos referenced by index inside the page generator (`render.mjs`) are shown as "Fixed spot" in the photo grid. Since the home-page redesign there are none: section photos come from `site.json`.
