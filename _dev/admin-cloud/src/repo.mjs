// Reading the website from GitHub, and saving a change as ONE commit with the Git Data API:
//   1. read the branch head   2. read its commit and file tree   3. apply the change to the LATEST data
//   4. render every page with render.mjs, using site.css / site.js from that same commit
//   5. make blobs only for files that really changed   6. build a tree on top of the old one (deletions are sha: null)
//   7. make the commit   8. move the branch forward, only if nobody else moved it meanwhile; otherwise start again (3 retries).
import { render, GENERATED } from '../../tools/render.mjs';
import { DATA_FILES, UserError, fail, checkRepoPath, toJSON, explainBuild, findProblems, logosFrom, versionsOf, fixedRefsFrom } from '../../admin/shared/rules.mjs';
import { RENDER_SHA } from './generated/build-info.mjs';
import { fromUtf8, gitBlobSha, utf8, pool } from './util.mjs';

export const RETRIES = 3;
const INPUTS = { css: '_dev/src/css/site.css', js: '_dev/src/js/site.js', render: '_dev/tools/render.mjs' };
const GENERATED_TOP = new Set(GENERATED);
export const isGenerated = (p) => GENERATED_TOP.has(p.split('/')[0]);

// Names directly inside a folder (files and sub-folders), from the flat list of paths.
export function listIn(files, dir) {
  const pre = `${dir}/`;
  const names = new Set();
  for (const p of files.keys()) if (p.startsWith(pre)) names.add(p.slice(pre.length).split('/')[0]);
  return [...names].sort();
}

function parseJSON(text, path, label) {
  try { return JSON.parse(text); } catch (e) {
    fail(500, `${label} (${path}) has a typing mistake and can't be read: ${e.message}`, { fix: 'Someone edited it by hand on GitHub. Ask your developer to undo that edit.' });
  }
}

// Everything the admin needs from one commit.
export async function loadState(gh, { fresh = true } = {}) {
  const head = await gh.head({ fresh });
  const commit = await gh.commit(head);
  const files = await gh.tree(commit.tree.sha);
  const text = async (path, label) => {
    const e = files.get(path);
    if (!e) fail(500, `${label} (${path}) is missing from the website repository.`, { fix: 'Ask your developer to put it back.' });
    return fromUtf8(await gh.blob(e.sha));
  };
  const [projectsText, siteText] = await Promise.all([text(DATA_FILES.projects, 'The projects file'), text(DATA_FILES.site, 'The site settings file')]);
  const projects = parseJSON(projectsText, DATA_FILES.projects, 'The projects file');
  if (!Array.isArray(projects)) fail(500, 'The projects file should hold a list of projects.', { fix: 'Ask your developer to undo the last hand edit of it on GitHub.' });
  for (const p of projects) if (!Array.isArray(p.photos)) p.photos = [];
  const site = parseJSON(siteText, DATA_FILES.site, 'The site settings file');
  return { head, tree: commit.tree.sha, files, text, projectsText, siteText, projects, site, list: (dir) => listIn(files, dir) };
}

export function snapshotOf(projects, site, files) {
  const list = (dir) => listIn(files, dir);
  return { projects, site, problems: findProblems(projects, { has: (p) => files.has(p), list }), logos: logosFrom(list('images/clients')), versions: versionsOf(projects, site) };
}
export async function fixedRefs(st) {
  try { return fixedRefsFrom(await st.text(INPUTS.render, 'The page generator')); } catch { return { photos: [], slugs: [] }; }
}
// Is the page generator built into this Worker the same as the one in the repo? If not (someone changed
// render.mjs and the admin hasn't been redeployed yet), the Worker saves the data only and leaves the pages
// to the GitHub Action, which always uses the repo's own render.mjs.
export const rendererCurrent = (st) => !RENDER_SHA || !st.files.has(INPUTS.render) || st.files.get(INPUTS.render).sha === RENDER_SHA;

export async function renderPages(st, projects, site) {
  const [siteCss, siteJs] = await Promise.all([st.text(INPUTS.css, 'The stylesheet'), st.text(INPUTS.js, 'The site script')]);
  let files;
  try {
    files = render({ site, projects, siteCss, siteJs, fontUrl: (w) => `/fonts/general-sans-${w}.woff2`, preview: false, year: new Date().getFullYear() });
  } catch (e) {
    const out = String(e?.stack || e);
    fail(422, "The website couldn't be rebuilt with this change, so nothing was saved.", { fix: explainBuild(out), details: out });
  }
  for (const p of Object.keys(files)) {
    checkRepoPath(p);
    if (!isGenerated(p)) fail(500, `The page generator tried to write ${p}, which is not one of the generated pages.`, { fix: 'Ask your developer to check render.mjs and its GENERATED list.' });
  }
  return files;
}

/**
 * Save one change as one commit. `plan(state)` looks at the latest data and returns
 *   { projects?, site?, add?: Map(path -> blob sha), remove?: Set(path), message, notes?, result? }
 * It runs again on the newest data if someone else saved meanwhile.
 */
export async function commitChange(gh, user, plan, { onAttempt } = {}) {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    onAttempt?.(attempt);
    const st = await loadState(gh, { fresh: true });
    const change = await plan(st);
    const projects = change.projects || st.projects;
    const site = change.site || st.site;
    const writes = new Map(); // path -> { sha } or { content }
    const removes = new Set();
    if (change.projects) { const t = toJSON(change.projects, st.projectsText); if (t !== st.projectsText) writes.set(DATA_FILES.projects, { content: t }); }
    if (change.site) { const t = toJSON(change.site, st.siteText); if (t !== st.siteText) writes.set(DATA_FILES.site, { content: t }); }
    for (const [p, sha] of change.add || []) {
      checkRepoPath(p, 'images/');
      if (!/^[0-9a-f]{40}$/.test(sha)) fail(400, 'An uploaded picture has a damaged id.', { fix: 'Add the picture again.' });
      if (st.files.get(p)?.sha !== sha) writes.set(p, { sha });
    }
    for (const p of change.remove || []) { checkRepoPath(p, 'images/'); if (st.files.has(p) && !writes.has(p)) removes.add(p); }

    const pagesHere = rendererCurrent(st);
    if (pagesHere) {
      const pages = await renderPages(st, projects, site);
      const shas = await pool(Object.entries(pages), 8, async ([p, content]) => [p, content, await gitBlobSha(content)]);
      for (const [p, content, sha] of shas) if (st.files.get(p)?.sha !== sha) writes.set(p, { content, sha });
      for (const p of st.files.keys()) if (isGenerated(p) && !Object.hasOwn(pages, p)) removes.add(p);
    }
    if (!writes.size && !removes.size) return { unchanged: true, state: st, projects, site, files: st.files, notes: change.notes || [], result: change.result };

    // Blobs only for the text files that changed (pictures were uploaded as blobs already).
    const textWrites = [...writes].filter(([, w]) => w.content !== undefined);
    await pool(textWrites, 6, async ([p, w]) => {
      const bytes = utf8(w.content);
      const sha = await gh.createBlob(bytes);
      if (w.sha && w.sha !== sha) throw new UserError(502, 'GitHub stored a file differently from what was sent.', { fix: 'Try again in a minute.', details: `${p}: expected ${w.sha}, got ${sha}` });
      w.sha = sha;
      gh.rememberBlob(sha, bytes);
    });
    const entries = [...writes].map(([path, w]) => ({ path, mode: '100644', type: 'blob', sha: w.sha }))
      .concat([...removes].map((path) => ({ path, mode: '100644', type: 'blob', sha: null })));
    const tree = await gh.createTree(st.tree, entries);
    const message = `Admin: ${change.message} (by ${user.name || 'admin'})`;
    const commit = await gh.createCommit(message, tree.sha, st.head);
    if (await gh.moveBranch(commit.sha)) {
      const files = new Map(st.files);
      for (const [p, w] of writes) files.set(p, { sha: w.sha, mode: '100644' });
      for (const p of removes) files.delete(p);
      gh.cache.trees.set(tree.sha, files);
      gh.cache.commits.set(commit.sha, { sha: commit.sha, tree: { sha: tree.sha }, parents: [{ sha: st.head }], message });
      return {
        commit: { sha: commit.sha, url: commit.html_url || gh.commitUrl(commit.sha), message },
        changed: [...writes.keys()].sort(), removed: [...removes].sort(), pagesHere, attempts: attempt + 1,
        projects, site, files, notes: change.notes || [], result: change.result,
      };
    }
    // Someone else saved at the same moment: start again from their newer version.
  }
  fail(409, 'Someone else saved a change at the same moment, and yours could not be fitted in after 3 tries. Nothing was saved.', { fix: 'Wait a few seconds and press Save again. What you typed is still on this page.' });
}
