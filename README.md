# dhinfratech.in

Website for Dream Heights Infratech, Pinjore. Plain HTML, CSS and JavaScript, served by GitHub Pages from `main`.
Every push to `main` goes live in about a minute.

## Layout

| Path | What it is |
| --- | --- |
| `index.html`, `projects/`, `gallery/`, `services/`, `about/`, `contact/`, `404.html`, `css/`, `js/`, `sitemap.xml` | **Generated.** Don't edit by hand; run the build |
| `images/projects/<project>/` | Project photos, WebP at 480/960/1600px |
| `images/og/` | 1200×630 share images (WhatsApp/Facebook previews) |
| `fonts/` | General Sans (Indian Type Foundry, free for commercial use) |
| `_dev/data/projects.json`, `_dev/data/site.json` | **The content.** Projects, contact details, home page photos |
| `_dev/src/` | The one stylesheet and the one script |
| `_dev/tools/build.mjs` | Page generator (Node 18+, no dependencies) |
| `_dev/admin/` | Local admin tool (never published) |
| `_dev/admin-cloud/` | Online admin: a Cloudflare Worker that saves changes as commits (setup: `SETUP.md` there) |
| `.github/workflows/rebuild-pages.yml` | Rebuilds the pages on GitHub whenever content changes on `main` |
| `_dev/held-back/` | Watermarked photos waiting for permission |

Folders starting with `_` are skipped by GitHub Pages, so nothing in `_dev/` is ever public.

## Commands

```
npm run build     # regenerate the live pages in the repo root
npm run preview   # self-contained copy in _dev/out/preview
npm run admin     # open the local admin tool
npm run test:admin  # test the admin on a throwaway copy (needs Playwright)
```

The online admin (`_dev/admin-cloud`) commits straight to `main`, so pull before working locally.

Then commit and push to `main`.
