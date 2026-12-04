// The online admin's changes. Each one looks at the latest data (st) and says what the commit should contain.
// The rules, checks and messages are the local admin's, from _dev/admin/shared/rules.mjs.
import {
  STAGES, PROJECT_KEYS, fail, RELOAD, needSlug, checkRepoPath, photoBase, ogFile, coverOf, setCover, nextPhotoNumber, renamedPhotos,
  photoSizes, checkVariant, checkOg, checkLogo, text, cleanProject, makeRoomForFeatured, remapRefs, cleanSite, cleanHomePhotos, homeRefs, versionOf,
} from '../../admin/shared/rules.mjs';

const CHANGED_ELSEWHERE = 'Copy anything you typed that you want to keep. Then reload the page (press F5) to see the other changes, and make yours again.';
const find = (st, slug, message, fix) => st.projects.find((x) => x.slug === slug) || fail(404, message, { fix });
const copyProjects = (projects) => projects.map((p) => ({ ...p, photos: p.photos.map((ph) => ({ ...ph })) }));

// Photos uploaded as blobs, then added to a project in the same commit as the data.
async function addPhotos(p, input, st, tickets, add) {
  const items = Array.isArray(input?.photos) ? input.photos : [];
  if (!items.length) fail(400, 'No photos arrived to add.', { fix: RELOAD });
  if (items.length > 60) fail(400, 'That is too many photos for one go.', { fix: 'Add at most 60 photos at a time.' });
  const stage = STAGES.includes(input.stage) ? input.stage : p.status === 'ongoing' ? 'construction' : 'finished';
  const first = p.photos.length === 0;
  let n = nextPhotoNumber(p, st.list(`images/projects/${p.slug}`));
  const added = [];
  for (const it of items) {
    const w = Number(it?.w);
    const h = Number(it?.h);
    const files = it?.files && typeof it.files === 'object' ? it.files : {};
    const sizes = photoSizes(w, h, Object.keys(files));
    const file = photoBase(p.slug, n++);
    for (const s of sizes) {
      const t = await tickets.check(files[s], 'photo');
      checkVariant(s, w, h, t.type === 'image/webp' ? t : null);
      const path = checkRepoPath(`${file}-${s}.webp`, 'images/projects/');
      if (st.files.has(path)) fail(409, `The photo file ${path} already exists.`, { fix: RELOAD });
      add.set(path, t.sha);
    }
    const entry = { file, w, h, sizes, stage, caption: text(it.caption, 200) || '' };
    p.photos.push(entry);
    added.push(entry);
  }
  if (first) {
    const og = await tickets.check(input.og, 'og');
    checkOg(og.type === 'image/jpeg' ? og : null);
    p.photos[0].cover = true;
    add.set(ogFile(p.slug), og.sha);
  }
  return added;
}

export async function saveProject(st, body, tickets) {
  const { projects, site } = st;
  const original = body.originalSlug ? needSlug(body.originalSlug) : null;
  const errors = {};
  const clean = cleanProject(body.project, errors, { logoExists: (f) => st.files.has(f) });
  const target = original ? projects.find((p) => p.slug === original) : null;
  if (original && !target) fail(404, 'This project no longer exists. It may have been deleted or renamed.', { fix: 'Go back to the Projects list and open it again.' });
  if (target && body.base && body.base !== versionOf(target)) fail(409, 'Someone else changed this project while you were editing it, so your changes were not saved.', { fix: CHANGED_ELSEWHERE });
  if (!errors.slug && projects.some((p) => p !== target && p.slug === clean.slug)) errors.slug = 'Another project already uses this web address. Add something to make it different, like the town.';
  if (Object.keys(errors).length) fail(400, 'Some details need fixing before this can be saved. They are marked in red.', { fields: errors });

  const next = copyProjects(projects);
  const self = target ? next[projects.indexOf(target)] : null;
  const add = new Map();
  const remove = new Set();
  let renamed = new Map();
  let record;
  if (!self) {
    if (st.list(`images/projects/${clean.slug}`).length) fail(409, `There are already photo files in images/projects/${clean.slug}.`, { fix: 'Pick a different web address, or ask your developer to remove that leftover folder.' });
    record = Object.fromEntries(PROJECT_KEYS.map((k) => [k, k === 'photos' ? [] : clean[k]]));
    next.push(record);
  } else {
    record = self;
    if (clean.slug !== original) {
      if (st.list(`images/projects/${clean.slug}`).length) fail(409, `There's already a photo folder called images/projects/${clean.slug}.`, { fix: 'Pick a different web address, or ask your developer to remove that leftover folder.' });
      const plan = renamedPhotos(self, clean.slug);
      for (const [a, b] of plan.moves) {
        const e = st.files.get(checkRepoPath(a, 'images/'));
        if (!e) fail(500, `Couldn't rename the photo files: ${a} is missing.`, { fix: 'Check the Projects list for missing files, then try again.' });
        add.set(checkRepoPath(b, 'images/projects/'), e.sha);
        remove.add(a);
      }
      if (st.files.has(ogFile(original))) {
        if (st.files.has(ogFile(clean.slug))) fail(409, `There's already a share image called images/og/${clean.slug}.jpg.`, { fix: 'Pick a different web address.' });
        add.set(ogFile(clean.slug), st.files.get(ogFile(original)).sha);
        remove.add(ogFile(original));
      }
      renamed = plan.renamed;
      self.photos = plan.photos;
    }
    for (const k of PROJECT_KEYS) if (k !== 'photos') record[k] = clean[k];
  }
  const notes = makeRoomForFeatured(next, record, clean.featured);
  let added = [];
  if (body.newPhotos) added = await addPhotos(record, body.newPhotos, st, tickets, add);
  const newSite = remapRefs(site, projects, next, renamed);
  const isRename = !!(original && clean.slug !== original);
  if (isRename) notes.push(`Web address changed to /projects/${clean.slug}/ and the photos were renamed to match.`);
  const message = !self ? `add project ${record.title}${added.length ? ` with ${added.length} photo${added.length === 1 ? '' : 's'}` : ''}`
    : isRename ? `update ${record.title}, new web address /projects/${clean.slug}/` : `update ${record.title}`;
  return { projects: next, site: newSite, add, remove, message, notes, result: { slug: clean.slug } };
}

export async function deleteProject(st, body) {
  const slug = needSlug(body.slug);
  const p = find(st, slug, 'This project is already gone.', 'Go back to the Projects list.');
  const next = st.projects.filter((x) => x !== p);
  const remove = new Set();
  const pre = `images/projects/${slug}/`;
  for (const f of st.files.keys()) if (f.startsWith(pre)) remove.add(f);
  if (st.files.has(ogFile(slug))) remove.add(ogFile(slug));
  return { projects: next, site: remapRefs(st.site, st.projects, next), remove, message: `delete project ${p.title}`, notes: [`Deleted ${p.title} and its ${p.photos.length} photo${p.photos.length === 1 ? '' : 's'}.`] };
}

export async function addPhotosOp(st, body, tickets) {
  const slug = needSlug(body.slug);
  const p0 = find(st, slug, 'This project no longer exists.', 'Save the project first, then add photos.');
  const next = copyProjects(st.projects);
  const p = next[st.projects.indexOf(p0)];
  const add = new Map();
  const added = await addPhotos(p, body, st, tickets, add);
  return { projects: next, add, message: `add ${added.length} photo${added.length === 1 ? '' : 's'} to ${p.title}`, notes: [], result: { photos: added } };
}

export async function arrangePhotos(st, body, tickets) {
  const slug = needSlug(body.slug);
  const p = find(st, slug, 'This project no longer exists.', 'Go back to the Projects list.');
  const list = Array.isArray(body.photos) ? body.photos : [];
  const byFile = new Map(p.photos.map((ph) => [ph.file, ph]));
  if (list.length !== p.photos.length || new Set(list.map((x) => x?.file)).size !== list.length || !list.every((x) => byFile.has(x?.file))) {
    fail(409, 'The photos on screen are out of date (someone changed them somewhere else).', { fix: RELOAD });
  }
  const oldCover = coverOf(p)?.file;
  const cover = body.cover ?? oldCover;
  if (list.length && !byFile.has(cover)) fail(400, 'The chosen cover photo is not part of this project.', { fix: RELOAD });
  const add = new Map();
  if (cover !== oldCover) {
    const og = await tickets.check(body.og, 'og');
    checkOg(og.type === 'image/jpeg' ? og : null);
    add.set(ogFile(slug), og.sha);
  }
  const photos = list.map((x) => {
    const ph = { ...byFile.get(x.file) };
    ph.caption = text(x.caption, 200) || '';
    if (!STAGES.includes(x.stage)) fail(400, 'Each photo needs a stage: bare site, during construction or finished.', { fix: RELOAD });
    ph.stage = x.stage;
    return ph;
  });
  if (photos.length) setCover(photos, cover);
  const next = st.projects.map((x) => (x === p ? { ...x, photos } : x));
  return { projects: next, site: remapRefs(st.site, st.projects, next), add, message: `update photos of ${p.title}`, notes: add.size ? ['New cover photo set. The share image was updated too.'] : [] };
}

export async function deletePhoto(st, body, tickets) {
  const slug = needSlug(body.slug);
  const p = find(st, slug, 'This project no longer exists.', 'Go back to the Projects list.');
  const ph = p.photos.find((x) => x.file === body.file) || fail(404, 'That photo is already gone.', { fix: RELOAD });
  const remove = new Set(ph.sizes.map((w) => checkRepoPath(`${ph.file}-${w}.webp`, 'images/')));
  const rest = p.photos.filter((x) => x !== ph).map((x) => ({ ...x }));
  const add = new Map();
  const notes = ['Photo deleted.'];
  if (rest.length && coverOf(p) === ph) {
    setCover(rest, rest[0].file);
    const og = await tickets.check(body.og, 'og');
    checkOg(og.type === 'image/jpeg' ? og : null);
    add.set(ogFile(slug), og.sha);
    notes.push('It was the cover, so the next photo is now the cover.');
  }
  if (!rest.length) remove.add(ogFile(slug));
  const next = st.projects.map((x) => (x === p ? { ...x, photos: rest } : x));
  const newSite = remapRefs(st.site, st.projects, next);
  if (newSite && homeRefs(newSite).length < homeRefs(st.site).length) notes.push('It was also one of the home page photos, so that spot now shows another photo.');
  return { projects: next, site: newSite, add, remove, message: `delete a photo from ${p.title}`, notes };
}

export async function saveSite(st, body) {
  if (body.base && body.base !== versionOf(st.site)) fail(409, 'Someone else changed the site settings while you were editing them, so your changes were not saved.', { fix: CHANGED_ELSEWHERE });
  const errors = {};
  const site = Object.assign(cleanSite(body.site, st.site, errors), cleanHomePhotos(body.site, st.site, st.projects, errors));
  if (Object.keys(errors).length) fail(400, 'Some settings need fixing before they can be saved. They are marked in red.', { fields: errors });
  return { site, message: 'update site settings', notes: [] };
}

export async function uploadLogo(st, body, tickets) {
  const name = needSlug(body.name, 'logo name');
  const t = await tickets.check(body.blob, 'logo');
  checkLogo(t.type === 'image/webp' ? t : null);
  const path = checkRepoPath(`images/clients/${name}.webp`, 'images/clients/');
  if (st.files.has(path)) fail(409, `A logo called ${name}.webp already exists.`, { fix: 'Pick it from the list instead.' });
  return { add: new Map([[path, t.sha]]), message: `add client logo ${name}`, notes: [], result: { path } };
}
