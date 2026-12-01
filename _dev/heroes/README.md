# Hero options

Five working hero designs for the home page, kept here while we choose one.

- `src/h1.html` … `src/h5.html`: the five heroes. `src/index.html`: the overview page.
- `assets/`: shared CSS, fonts (General Sans, Tanker, Clash Display from Fontshare/ITF) and photos.
  Photos other than `cafe`, `royal`, `vasudev` and `sun` are **Unsplash placeholders** to be replaced with real project photos.
- Build: `mkdir -p out && cp -r assets out/ && node make.mjs`, then open `out/index.html` through any local server.
  (The Dribbble reference thumbnails used on the overview are not stored in the repo.)
