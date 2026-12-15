'use strict';
// El registro de lo que el arnés crea para cada issue (docs/PLAN.md §7): un archivo por issue en
// <checkout principal>/.tmp/harness/issues/<slug>.json, con el slug del título del plan. Vive en el
// checkout principal aunque el issue se trabaje en un worktree nativo, para que sobreviva al
// worktree. Lo escriben quienes crean algo: issue-branch (la rama del issue, el worktree nativo y el
// plan), informe.js (los informes),
// ci-gate (las fotos de typecheck), review.js mark (los reportes de cada ronda) y build.js app (la
// salida de la app). Limpiar borra solo lo registrado, en orden seguro, y nunca lo que no está aquí.
//   { version, slug, title, createdAt, updatedAt, state, states: [{ state, at, detail }],
//     branches: [{ repo, branch }], worktree: { path, name, main } | null, sets: [{ ws, path, branch }],
//     files: [ruta], mr: [{ repo, ref, url }], pushed: [{ repo, branch, sha }] }
// pushed es lo último que ship subió de cada rama: con el MR mergeado y la rama local en ese mismo
// commit, cerrar no pierde nada y no hace falta preguntar (issues.js mergeados).
// Con ARNES_SOLO_LEER=1 (el modo mirar de issues.js cerrar) nada de aquí escribe: lo que el registro
// anotaría queda en memoria, en el proceso, y no se trae origin.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { posix, loadProject } = require('./manifest.js');
const { git, lines } = require('./exec.js');
const { mergeTargets, targetBranch } = require('./branches.js');
const { fetchOrigin } = require('./fetch.js');
const { nativeRoot } = require('./worktree-nativo.js');
const { readPlan, slugOf } = require('./plan.js');

// El modo mirar de issues.js cerrar corre sobre los proyectos reales de la persona y no escribe nada: ni el
// registro, ni refs, ni un fetch (regla 11 del plan de la auditoría de la 0.8.11, 2026-12-14). Antes, mirar
// anotaba en el registro lo que se mergeó y traía origin. Con READ_ONLY puesto, lo que se anotaría queda
// aquí, en memoria: lo que se lee después en el mismo proceso lo ve, y el disco queda igual.
const READ_ONLY = 'ARNES_SOLO_LEER';
const readOnly = () => process.env[READ_ONLY] === '1';
const kept = new Map();
function save(project, slug, data) {
  const file = fileOf(project, slug);
  const text = JSON.stringify(data, null, 2) + '\n';
  if (readOnly()) {
    kept.set(key(file), { dir: key(issuesDir(project)), slug, text });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// Los estados de un issue, en orden (docs/PLAN.md §7).
const STATES = ['planeado', 'construido', 'verificado', 'revisado', 'entregado', 'subido', 'mergeado', 'cerrado'];
const DONE = ['entregado', 'subido', 'mergeado'];

// El checkout principal del proyecto: el de un worktree nativo es su principal. Se resuelve una vez por
// proceso: cada llamada lanzaba dos git, una por registro al listar y cuatro por anotación (con 60
// registros, listar tardaba 5,6 s, y eso corre en cada entrega).
const roots = new Map();
const mainRoot = (project) => {
  if (!roots.has(project.root)) {
    const w = nativeRoot(project);
    roots.set(project.root, w ? w.main : project.root);
  }
  return roots.get(project.root);
};
const issuesDir = (project) => path.join(mainRoot(project), '.tmp', 'harness', 'issues');
const fileOf = (project, slug) => path.join(issuesDir(project), `${slug}.json`);

// El issue de la corrida: el del plan del proyecto, o null sin plan.
function current(project) {
  const plan = readPlan(project);
  return plan ? { slug: slugOf(plan), title: ((plan.match(/^#\s*(?:Plan:\s*)?(.+)$/m) || [])[1] || '').trim() } : null;
}

function readIssue(project, slug) {
  const file = fileOf(project, slug);
  try {
    return JSON.parse(kept.has(key(file)) ? kept.get(key(file)).text : fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function list(project) {
  let names = [];
  try {
    names = fs.readdirSync(issuesDir(project)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  } catch {
    /* sin registro en disco: puede haber lo anotado en memoria */
  }
  const dir = key(issuesDir(project));
  const more = [...kept.values()].filter((x) => x.dir === dir).map((x) => x.slug);
  return [...new Set([...names, ...more])].map((s) => readIssue(project, s)).filter(Boolean);
}

const key = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const union = (a = [], b = [], k = JSON.stringify) => {
  const seen = new Set(a.map(k));
  return [...a, ...b.filter((x) => !seen.has(k(x)) && seen.add(k(x)))];
};

// El worktree nativo en que corre el issue y la rama de cada repo, cuando el proyecto es uno: así queda
// registrado aunque nadie lo anote (un plan trivial dentro del worktree no pasa por issue-branch).
function nativeOf(project) {
  const w = nativeRoot(project);
  if (!w) return {};
  let repos = [];
  try {
    repos = JSON.parse(fs.readFileSync(path.join(project.root, '.tmp', 'harness', 'materializado.json'), 'utf8')).repos.filter((r) => r.status === 'vivo');
  } catch {
    /* un repo solo */
  }
  return {
    worktree: { path: posix(w.path), name: w.name, main: posix(w.main), branch: w.branch },
    branches: project.kind === 'folder' ? repos.map((r) => ({ repo: r.main, branch: r.branch })) : [{ repo: posix(w.main), branch: w.branch }],
  };
}

// Agrega lo que se creó para el issue de la corrida (o el de slug). Nunca falla hacia afuera: el
// registro es para limpiar después, no una condición para trabajar. → el registro, o null sin issue
// El worktree y las ramas de la sesión se anotan solo en el issue de la corrida, nunca en el de otro slug:
// el 2026-11-19, al subir desde un worktree, cada issue ajeno que pasó a mergeado quedó con la rama de esa
// sesión, y al cerrarlo se borró de origin la rama recién subida, con su PR abierto.
function record(project, add = {}, slug = null, now = new Date()) {
  try {
    const run = current(project);
    const cur = slug ? { slug, title: slug } : run;
    if (!cur) return null;
    const old = readIssue(project, cur.slug) || { version: 1, slug: cur.slug, title: cur.title, createdAt: now.toISOString(), state: null, states: [], branches: [], worktree: null, sets: [], files: [], mr: [] };
    const own = Boolean(run && run.slug === cur.slug);
    const native = !own || (old.worktree && project.kind !== 'folder') ? {} : nativeOf(project);
    const next = {
      ...old,
      title: old.title || cur.title,
      updatedAt: now.toISOString(),
      branches: union(union(old.branches, native.branches), add.branches),
      sets: union(old.sets, add.sets, (s) => key(s.path)),
      files: union(old.files, (add.files || []).map(posix), key),
      mr: union(old.mr, add.mr, (m) => `${m.repo}|${m.ref}`),
      worktree: add.worktree || old.worktree || native.worktree || null,
      rescues: union(old.rescues, add.rescues, (x) => `${key(x.repo)}|${x.ref}`),
      pushed: union(add.pushed, old.pushed, (p) => `${key(p.repo)}|${p.branch}`),
    };
    save(project, cur.slug, next);
    return next;
  } catch {
    return null;
  }
}

// La rama del worktree nativo cambió de nombre al aprobar (issue-branch.js renameNative): el registro
// del issue en curso sigue a la nueva. Con repo, solo la de ese repo (2026-12-14): en un worktree de
// carpeta todos los repos traídos llevan el mismo nombre, y uno que ya se subió se queda con el suyo
// (worktree-carpeta.js renameRepos). → el registro, o null
function renameBranch(project, from, to, repo = null) {
  try {
    const r = record(project);
    if (!r) return null;
    const mine = (b) => b.branch === from && (!repo || key(b.repo) === key(repo));
    r.branches = union([], r.branches.map((b) => (mine(b) ? { ...b, branch: to } : b)));
    if (r.worktree && r.worktree.branch === from) r.worktree = { ...r.worktree, branch: to };
    save(project, r.slug, r);
    return r;
  } catch {
    return null;
  }
}

// Otro pedido aprobado y sin cerrar que anotó la rama branch del repo (revisión de la etapa 4, 2026-12-15).
// En un worktree nativo, un pedido siguiente sigue en la misma rama; si la del primero se quedó con el
// nombre viejo, renombrarla al aprobar el segundo se la quitaba de debajo. → su slug, o null
function holder(project, repo, branch) {
  const mine = (current(project) || {}).slug;
  const r = list(project).find((x) => x.slug !== mine && x.state && x.state !== 'cerrado' && (x.branches || []).some((b) => b.branch === branch && key(b.repo) === key(repo)));
  return r ? r.slug : null;
}

// Avanza el estado del issue, nunca hacia atrás salvo a cerrado. → el registro, o null
// También vuelve de mergeado a subido lo visto en git cuya rama recibió commits que no llegaron a su
// destino (LEFT): sin eso se quedaba mergeado para siempre, sin cerrarse ni volver a mirarse (2026-12-14).
// Un pedido con su MR mergeado nunca vuelve.
function setState(project, state, detail, slug = null, now = new Date()) {
  const r = record(project, {}, slug, now);
  if (!r || !STATES.includes(state)) return null;
  const back = state === 'subido' && r.state === 'mergeado' && detail === LEFT && seenInGit(r);
  const again = state === 'subido' && ['mergeado', 'cerrado'].includes(r.state) && /^(push$|MR )/.test(detail || '');
  if (!again && !back && r.state && STATES.indexOf(state) < STATES.indexOf(r.state)) return r;
  if (r.state === state && !detail) return r;
  if (again) {
    delete r.checkedAt;
    delete r.mrStates;
  }
  r.state = state;
  r.states = [...(r.states || []), { state, at: now.toISOString(), ...(detail ? { detail } : {}) }];
  if (DONE.includes(state) && !r.shippedAt) r.shippedAt = now.toISOString();
  save(project, r.slug, r);
  return r;
}

// Bytes de una carpeta o un archivo, sin seguir enlaces: un node_modules enlazado (una junction en
// Windows, que lstat da como enlace) no cuenta.
function sizeOf(p) {
  return measure(p).bytes;
}

// Lo mismo con un tope: hasta la hora until (Date.now()), y desde ahí ya no se entra en nada más.
// → { bytes, whole }: whole false si se cortó, y entonces bytes es lo medido hasta ahí. Un worktree de una
// carpeta trae adentro los repos enteros: medir 40 era recorrer cientos de miles de archivos (H12).
function measure(p, until = Infinity) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return { bytes: 0, whole: true };
  }
  if (st.isSymbolicLink()) return { bytes: 0, whole: true };
  if (!st.isDirectory()) return { bytes: st.size, whole: true };
  let bytes = 0;
  let names = [];
  try {
    names = fs.readdirSync(p);
  } catch {
    return { bytes: 0, whole: true };
  }
  for (const name of names) {
    if (Date.now() > until) return { bytes, whole: false };
    const m = measure(path.join(p, name), until);
    bytes += m.bytes;
    if (!m.whole) return { bytes, whole: false };
  }
  return { bytes, whole: true };
}

// El estado de un MR según glab (GitLab) o gh (GitHub), si están: 'merged', 'open', 'closed' o null
// si no se pudo saber, y el commit que era su cabeza, si el host lo da. m = { repo, ref }, con ref el
// número o la url del MR. → { state, head }
function mrInfo(m) {
  if (!m.repo || !fs.existsSync(m.repo)) return { state: null, head: null };
  const remote = git(m.repo, ['remote', 'get-url', 'origin']).stdout;
  const ref = String(m.ref).replace(/^[!#]/, '');
  const [cmd, args] = /github/i.test(remote) || /github/i.test(ref) ? ['gh', ['pr', 'view', ref, '--json', 'state,headRefOid']] : ['glab', ['mr', 'view', ref, '--output', 'json']];
  const r = spawnSync(cmd, args, { cwd: m.repo, encoding: 'utf8', timeout: 5000, shell: process.platform === 'win32' });
  if (r.status !== 0) return { state: null, head: null };
  try {
    const data = JSON.parse(r.stdout);
    const s = String(data.state || '').toLowerCase();
    const head = [data.headRefOid, data.sha].find((x) => /^[0-9a-f]{40}$/.test(String(x || ''))) || null;
    return { state: s === 'merged' ? 'merged' : s === 'opened' || s === 'open' ? 'open' : s === 'closed' ? 'closed' : null, head };
  } catch {
    return { state: null, head: null };
  }
}
const mrState = (m) => mrInfo(m).state;

// El repo desde el que se consulta un MR. Los registros anteriores a la 0.8.7 anotaban la carpeta del
// worktree, que ya no existe cuando el issue se entregó y su worktree se borró: vale el checkout
// principal del mismo repo (el de sus ramas con el mismo nombre de carpeta, o el del worktree).
function mrRepo(r, m) {
  if (m.repo && fs.existsSync(m.repo)) return m.repo;
  const repos = (r.branches || []).map((b) => b.repo).filter((p) => p && fs.existsSync(p));
  const main = r.worktree && r.worktree.main;
  return repos.find((p) => path.basename(p) === path.basename(m.repo || '')) || repos.find((p) => main && key(p) === key(main)) || repos[0] || m.repo;
}
const mrInfos = (r) => (r.mr || []).map((m) => mrInfo({ ...m, repo: mrRepo(r, m) }));
const mrStates = (r) => mrInfos(r).map((i) => i.state);

// Los issues subidos cuyo MR ya se mergeó pasan a mergeado. Cada uno se consulta cada seis horas como
// mucho, salvo con force, y a lo sumo max por llamada, para que la entrega no espere a la red. Primero
// los que llevan más tiempo sin consultarse: sin ese orden, con más de max issues subidos se consultaban
// siempre los mismos y los demás nunca.
// Después, los entregados o subidos que ningún MR dice mergeados se miran en git (landed): sin MR, o con
// un MR que no se pudo consultar. Esas son comprobaciones locales con un fetch por repo, sin tope.
// → cuántos MR se consultaron
const CHECK_MS = 6 * 60 * 60 * 1000;
function refreshMerged(project, { force = false, max = 3, now = new Date() } = {}) {
  const due = list(project)
    .filter((r) => r.state === 'subido' && (r.mr || []).length && (force || !r.checkedAt || now - new Date(r.checkedAt) > CHECK_MS))
    .sort((a, b) => String(a.checkedAt || '').localeCompare(String(b.checkedAt || '')))
    .slice(0, max);
  for (const r of due) {
    const states = mrStates(r);
    const fresh = readIssue(project, r.slug);
    fresh.checkedAt = now.toISOString();
    fresh.mrStates = states;
    save(project, r.slug, fresh);
    if (states.length && states.every((s) => s === 'merged')) setState(project, 'mergeado', 'MR mergeado', r.slug, now);
  }
  // Y lo visto en git que ya no está entero en su destino vuelve a subido (away): alguien siguió en su rama.
  for (const r of list(project)) {
    if (byGit(r)) {
      if (landed(project, r)) setState(project, 'mergeado', SEEN, r.slug, now);
    } else if (r.state === 'mergeado' && seenInGit(r) && away(project, r)) setState(project, 'subido', LEFT, r.slug, now);
  }
  return due.length;
}

// ---------- enterarse del merge por git ----------
// H9 (2026-12-14): solo se miraban los pedidos subidos con un MR anotado, y en academico se sube sin MR:
// 26 pedidos subidos y 26 entregados, casi todos sin MR, que nunca pasaban a mergeado, y sus worktrees no
// cerraban. Ahora un pedido entregado o subido cuya rama ya está entera en su destino de origin pasa a
// mergeado con el detalle SEEN. Esto dispara después el cierre sin preguntar (issues.js mergeados), que
// borra el worktree y la rama local, nunca la de origin: ante cualquier duda (un ref que no se lee, un fetch que falla, una rama
// que no llegó, una rama que es un destino) el pedido se queda como estaba.
const SEEN = 'visto en git';
const LEFT = 'su rama ya no está entera en su destino';
const PROTECTED = ['main', 'master', 'develop'];

// ¿El pedido pasó a mergeado porque se vio en git, y no por un MR o un merge local?
function seenInGit(r) {
  const m = (r.states || []).filter((s) => s.state === 'mergeado').pop();
  return Boolean(m && m.detail === SEEN);
}

// Los que se miran en git: entregados o subidos, sin MR o con un MR que no se pudo consultar (glab o gh
// no están, o fallaron). Uno con el MR abierto o cerrado sin mergear no: lo dice su MR.
function byGit(r) {
  if (!['entregado', 'subido'].includes(r.state)) return false;
  if (!(r.mr || []).length) return true;
  const s = Array.isArray(r.mrStates) ? r.mrStates : [];
  return s.length > 0 && s.includes(null) && s.every((x) => x === null || x === 'merged');
}

// Un fetch de origin por repo y por proceso como mucho; en el modo mirar, ninguno: se dice lo que se sabe
// con los refs que hay. → false si el fetch falló
const fetched = new Map();
function fetchOnce(repo) {
  if (readOnly()) return true;
  if (!fetched.has(key(repo))) fetched.set(key(repo), fetchOrigin(repo).status === 0);
  return fetched.get(key(repo));
}

// Las ramas locales y las de origin de un repo, leídas con un solo git por proceso, después de su fetch:
// con 50 pedidos subidos, preguntar por cada ref con un git sumaba 14 s a cada entrega. Un ref que se borra
// después sigue aquí y su git falla, que es no; uno que aparece después no cuenta en landed, y close mira
// la rama de origin con ls-remote antes de borrarla.
const known = new Map();
function refsIn(repo) {
  if (!known.has(key(repo))) {
    const r = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']);
    known.set(key(repo), { at: r.status === 0 ? new Set(lines(r.stdout)) : new Set(), base: null });
  }
  return known.get(key(repo));
}

const directOf = (r) => (r.states || []).map((s) => (/^push a (\S+), sin MR$/.exec(s.detail || '') || [])[1]).filter(Boolean);

// Las ramas del repo a las que llega trabajo de alguien: main, master y develop; la rama destino de la
// entrega push y la rama por defecto de cada workspace; la de origin/HEAD; y la que nombró la subida directa
// de cualquier pedido («push a <rama>, sin MR»). Ninguna se borra por ningún camino del cierre, ni local ni
// en origin, y ninguna cuenta como la rama de un pedido que llegó a su destino. En academico se sube directo
// a dev y a feature/base-main, ramas compartidas de larga vida, y el cierre de un MR mergeado borraba la
// rama registrada aunque fuera develop (revisión de la etapa 2, 2026-12-14). Una vez por repo y por proceso,
// aparte de refsIn: leer esto antes del fetch no deja viejos los refs que landed lee después.
const targets = new Map();
function targetsOf(project, repo) {
  if (!targets.has(key(repo))) {
    const main = loadProject(mainRoot(project)) || project;
    const wss = main.workspaces || [];
    const i = main.integration || {};
    targets.set(key(repo), new Set([...PROTECTED, i.targetBranch, ...wss.map((w) => targetBranch(main, w)), ...wss.map((w) => w.defaultBranch), mergeTargets(repo).branch, ...list(project).flatMap(directOf)].filter(Boolean)));
  }
  return targets.get(key(repo));
}

// Los refs de origin adonde llega una rama del pedido: la rama destino de la entrega push, la rama por
// defecto del workspace, la de origin/HEAD y la que nombró una subida directa («push a <rama>, sin MR»).
// Vacío si la rama misma es un destino de alguien (targetsOf): un pedido commiteado en develop no se borra
// porque develop esté en origin (en renova365 los PR van a develop y el principal vive en main).
function destinations(project, r, b) {
  const refs = refsIn(b.repo);
  if (!refs.base) {
    const ws = project.workspaces.find((w) => key(w.gitRoot) === key(b.repo));
    refs.base = [targetBranch(project, ws), ws && ws.defaultBranch, mergeTargets(b.repo).branch];
  }
  const names = [...new Set([...refs.base, ...directOf(r)].filter(Boolean))];
  if (targetsOf(project, b.repo).has(b.branch)) return [];
  return names.map((n) => `refs/remotes/origin/${n}`).filter((x) => refs.at.has(x));
}

// ¿rev está entera en dest? Sin commits fuera (merge normal o avance directo), o mezclarla no cambiaría
// nada de dest, que es lo que deja un squash (squashed).
const contains = (repo, dest, rev) => ancestor(repo, dest, rev) || squashed(repo, dest, rev);

// ¿rev no tiene commits fuera de dest? Para las ramas del repo, un solo git por destino y por proceso
// (for-each-ref --merged); para un commit suelto, el suyo.
function ancestor(repo, dest, rev) {
  const refs = refsIn(repo);
  if (!refs.at.has(rev)) return git(repo, ['merge-base', '--is-ancestor', rev, dest]).status === 0;
  refs.merged = refs.merged || new Map();
  if (!refs.merged.has(dest)) refs.merged.set(dest, new Set(lines(git(repo, ['for-each-ref', `--merged=${dest}`, '--format=%(refname)', 'refs/heads', 'refs/remotes/origin']).stdout)));
  return refs.merged.get(dest).has(rev);
}

// ¿Mezclar rev en dest no cambiaría nada? Por cada archivo que rev cambió desde la base común: dest ya lo
// tiene igual, o la mezcla de tres vías del archivo (git merge-file, pide git 2.43) da justo lo que tiene
// dest. No se usa merge-tree --write-tree: escribe el árbol de la mezcla en el repo, y cuando ese árbol ya
// existe, como pasa justo cuando está fusionada, le cambia la fecha al objeto; el modo mirar no escribe
// nada (2026-12-14). Ante más de una base común (git lo avisa desde la 2.28), un archivo que un lado agregó
// o borró distinto, un submódulo, un enlace simbólico, un cambio de permisos, un choque, o un git viejo: no.
// Primero lo que se decide sin mezclar: un archivo que dest dejó como en la base y rev cambió no llegó, y
// con eso basta. Así una rama sin fusionar cuesta dos git y no cuatro por archivo: refreshMerged corre en
// cada entrega con push sobre todos los pedidos subidos (revisión de la etapa 2, 2026-12-14).
const NONE = /^0+$/;
function squashed(repo, dest, rev) {
  // dest...rev: lo que rev cambió desde la base común, con el blob de la base y el de rev.
  const d = git(repo, ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', `${dest}...${rev}`, '--']);
  if (d.status !== 0 || /multiple merge bases/i.test(d.stderr)) return false;
  const parts = d.stdout.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, modeWas, modeMine, was, mine] = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) /.exec(parts[i]) || [];
    if (!mine) return false;
    const modes = [modeWas, modeMine].filter((m) => !NONE.test(m));
    files.push({ path: parts[i + 1], was: NONE.test(was) ? null : was, mine: NONE.test(mine) ? null : mine, plain: modes.every((m) => m === modes[0] && /^100[0-7]{3}$/.test(m)) });
  }
  if (!files.length) return true;
  if (files.some((f) => !f.plain)) return false;
  const out = raw(repo, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], `${files.map((f) => `${dest}:${f.path}`).join('\n')}\n`);
  if (out.status !== 0) return false;
  // El blob que dest tiene de cada archivo, o null si no lo tiene.
  const have = out.stdout.toString('utf8').split(/\r?\n/).slice(0, files.length).map((l) => (/^([0-9a-f]+) blob$/.exec(l) || [])[1] || null);
  if (have.length !== files.length) return false;
  const mixed = [];
  for (let i = 0; i < files.length; i++) {
    const { was, mine } = files[i];
    const there = have[i];
    if (there === mine) continue;
    if (!there || !was || !mine || there === was) return false;
    mixed.push([there, was, mine]);
  }
  for (const [there, was, mine] of mixed) {
    const m = raw(repo, ['merge-file', '-p', '--object-id', there, was, mine]);
    if (m.status !== 0 || blobId(m.stdout, there.length) !== there) return false;
  }
  return true;
}

// El id que git le daría a ese contenido como blob, sin escribirlo: sha1, o sha256 en un repo con ids de 64.
const blobId = (buf, len) => crypto.createHash(len === 64 ? 'sha256' : 'sha1').update(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf])).digest('hex');

// git con la salida en bytes: un archivo no tiene por qué ser texto.
function raw(cwd, args, input) {
  const r = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, input, maxBuffer: 1 << 28 });
  return { status: r.status == null ? -1 : r.status, stdout: r.stdout || Buffer.alloc(0) };
}

// ¿rev (un commit de la rama b) está entero en alguno de sus destinos?
const arrived = (project, r, b, rev) => destinations(project, r, b).some((d) => contains(b.repo, d, rev));

// Lo que el pedido commiteó en la rama b: el commit que ship subió (pushed) y los que anotó al entregar
// («entregado», con «<workspace> <commit corto>»), los que existen en el repo. Sirve para no tomar por
// fusionada una rama recién creada: sin commits propios tampoco aporta nada a su destino.
function marksOf(r, b) {
  const pushed = (r.pushed || []).filter((p) => p.branch === b.branch && key(p.repo) === key(b.repo)).map((p) => p.sha);
  const delivered = (r.states || []).filter((s) => s.state === 'entregado').map((s) => (/\s([0-9a-f]{7,40})$/.exec(s.detail || '') || [])[1]);
  return [...new Set([...pushed, ...delivered].filter(Boolean))].filter((s) => git(b.repo, ['rev-parse', '--verify', '--quiet', `${s}^{commit}`]).status === 0);
}

// ¿Todo lo del pedido llegó a su destino en origin? Cada rama registrada, la local y la de origin (las que
// haya; ninguna es duda), está entera en un destino, después de traer origin una vez por repo; y al menos
// una lleva un commit que el pedido anotó (marksOf). Si no se puede decir que sí, es que no.
function landed(project, r) {
  const main = loadProject(mainRoot(project)) || project;
  const branches = r.branches || [];
  if (!branches.length) return false;
  let own = false;
  for (const b of branches) {
    if (!b.repo || !b.branch || !fs.existsSync(b.repo) || !fetchOnce(b.repo)) return false;
    const refs = [`refs/heads/${b.branch}`, `refs/remotes/origin/${b.branch}`].filter((x) => refsIn(b.repo).at.has(x));
    if (!refs.length || !refs.every((ref) => arrived(main, r, b, ref))) return false;
    own = own || marksOf(r, b).some((s) => refs.some((ref) => git(b.repo, ['merge-base', '--is-ancestor', s, ref]).status === 0));
  }
  return own;
}

// ¿Alguna rama del pedido, la local o la de origin, tiene ahora commits que no están en ninguno de sus
// destinos? Lo contrario de landed solo cuando se sabe: un fetch que falla, una rama que ya no existe o una
// que es destino de alguien no dicen que se haya ido, y el pedido se queda como estaba (2026-12-14).
function away(project, r) {
  const main = loadProject(mainRoot(project)) || project;
  return (r.branches || []).some((b) => {
    if (!b.repo || !b.branch || !fs.existsSync(b.repo) || !fetchOnce(b.repo) || !destinations(main, r, b).length) return false;
    return [`refs/heads/${b.branch}`, `refs/remotes/origin/${b.branch}`].filter((x) => refsIn(b.repo).at.has(x)).some((ref) => !arrived(main, r, b, ref));
  });
}

// ---------- cuándo se cierra solo lo visto en git ----------
// Una semana: la misma medida que dice que un pedido que comparte worktree ya no se está trabajando
// (issues.js holds). Sin MR, una subida directa a su destino («push a dev») queda fusionada en el mismo
// push, y la entrega siguiente, desde cualquier sesión, le borraba el worktree a los minutos; la persona
// vuelve a él para un retoque o para el pedido siguiente (2026-12-14).
const STALE_MS = 7 * 24 * 60 * 60 * 1000;

// La última actividad del pedido, en ms: lo más reciente entre lo que anotó su registro (cada estado hasta
// su última entrega o subida) y el último commit de sus ramas, la local y la de origin. No cuentan el paso a
// mergeado ni la vuelta a subido que anota el arnés al mirar en git, ni updatedAt, que cualquier anotación
// pone al día: así un pedido subido hace un mes y visto hoy se cierra hoy.
function lastActivity(r) {
  const at = [r.createdAt, ...(r.states || []).filter((s) => !['mergeado', 'cerrado'].includes(s.state) && s.detail !== LEFT).map((s) => s.at)].map((x) => Date.parse(x || ''));
  for (const b of r.branches || []) {
    if (!b.repo || !b.branch || !fs.existsSync(b.repo)) continue;
    const t = git(b.repo, ['for-each-ref', '--format=%(committerdate:unix)', `refs/heads/${b.branch}`, `refs/remotes/origin/${b.branch}`]);
    if (t.status === 0) at.push(...lines(t.stdout).map((s) => Number(s) * 1000));
  }
  return Math.max(0, ...at.filter(Number.isFinite));
}

// Desde cuándo el cierre sin preguntar se lleva un pedido visto en git (ms); 0 para los demás, que no esperan.
const closesAt = (r) => (seenInGit(r) ? lastActivity(r) + STALE_MS : 0);

// El día, en la hora de la máquina: 2026-12-21.
const dayOf = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const ago =(ms) => (ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))} min` : ms < 172800000 ? `${Math.round(ms / 3600000)} h` : `${Math.round(ms / 86400000)} días`);
// Con el repo delante cuando hay más de uno: api!586 y client!586 son MR distintos.
const refs = (r) => (r.mr || []).map((m) => `${new Set((r.mr || []).map((x) => x.repo)).size > 1 && m.repo ? path.basename(m.repo) : ''}${/^\d+$/.test(String(m.ref)) ? `!${m.ref}` : m.ref}`).join(', ');

// Una línea por issue abierto, con su estado en palabras y desde cuándo.
function describe(r, now = new Date()) {
  const since = (r.states || []).length ? r.states[r.states.length - 1].at : r.updatedAt || r.createdAt;
  const age = `desde hace ${ago(now - new Date(since))}`;
  const local = (r.states || []).some((s) => s.state === 'mergeado' && /local/.test(s.detail || ''));
  // Sin MR no hay nada esperando aprobación: en academico se sube sin MR, y decía «MR sin número esperando
  // aprobación» (H10, 2026-12-14). Lo fusionado que se vio en git tampoco tiene un MR que nombrar.
  const how = local ? 'mergeado en la rama por defecto' : seenInGit(r) ? 'su rama ya llegó a su destino' : `el MR ${refs(r)} ya está mergeado`;
  // Lo visto en git espera una semana sin tocarse antes de cerrarse solo (closesAt, 2026-12-14).
  const wait = r.state === 'mergeado' ? closesAt(r) : 0;
  const text = {
    planeado: `plan aprobado, sin construir, ${age}`,
    construido: `construido, falta verificar, ${age}`,
    verificado: `verificado, falta revisar, ${age}`,
    revisado: `revisado y listo para /arnes:ship, ${age}`,
    entregado: `commiteado y sin subir, ${age}`,
    subido: refs(r) ? `MR ${refs(r)} esperando aprobación ${age}` : `subido sin MR, ${age}`,
    mergeado: `${how}: se cierra solo ${wait > now ? `desde el ${dayOf(wait)}` : 'con la próxima entrega'}, o ya con /arnes:cerrar ${r.slug}`,
  }[r.state];
  return text ? `${r.slug}: ${text}` : null;
}

const human = (n) => (n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

module.exports = { STATES, DONE, READ_ONLY, SEEN, LEFT, STALE_MS, readOnly, mainRoot, issuesDir, fileOf, current, readIssue, list, record, renameBranch, holder, setState, sizeOf, measure, human, mrState, mrRepo, mrStates, mrInfos, refreshMerged, seenInGit, landed, away, arrived, targetsOf, lastActivity, closesAt, dayOf, describe };
