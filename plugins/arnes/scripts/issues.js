#!/usr/bin/env node
// Lo que el arnés creó para cada issue y su limpieza (docs/PLAN.md §7), sobre el registro de
// lib/issues.js en <checkout principal>/.tmp/harness/issues/<slug>.json.
//   cerrar [<slug>...] [--write] [--con-cambios]
//                   todo /arnes:cerrar en un comando. Sin --write mira: consulta los MR, mira en git
//                   los entregados o subidos sin MR (merged), y dice, por cada issue entregado, subido o
//                   mergeado, o con un rescate (o por los nombrados), qué haría: cerrarlo si está
//                   mergeado (close) y, si no, borrar lo que sobra (clean); al final, lo desconocido
//                   (unknown). Mirar no escribe nada: ni el registro, ni refs, ni el índice, y no trae
//                   origin; dice lo que sabe con los refs que hay. Con --write lo hace: trae origin,
//                   anota lo mergeado, recupera los rescates (recover; con --con-cambios los descarta),
//                   cierra lo mergeado y borra lo demás. Los otros modos son las piezas, para cuando hace
//                   falta una sola
//   cerrar --mergeados --write
//                   sin preguntar: cierra los issues mergeados (su MR, que consulta cada seis horas como
//                   mucho, o su rama vista entera en su destino en git) que no piden una decisión: sin
//                   rescates, sin cambios sin commitear en su worktree, con su rama local entera en lo
//                   que se subió, y nunca el de esta sesión (ni su worktree ni su plan). Lo visto en git,
//                   solo después de una semana sin tocarse (lib/issues.js closesAt). Lo corre
//                   ship.js deliver --push con el sí de la persona
//   list [--json]   los issues registrados, con su estado y lo que sigue en disco, con su tamaño (tres
//                   segundos midiendo como mucho; lo que no alcanza sale con «más de» o sin tamaño).
//                   Solo lee, como unknown y clean sin --write
//   clean <slug>|--actual [--write] [--con-cambios]
//                   lo registrado para el issue: los worktrees de los sets de versiones anteriores y
//                   sus ramas wt/, el worktree nativo, la rama del issue y los archivos (plan,
//                   informes, fotos de typecheck, reportes de review, salida de la app), con su tamaño,
//                   y qué se borra o por qué se queda. Con --write lo borra en orden seguro: los
//                   worktrees de un set por el registro de worktrees, que quita los enlaces antes de
//                   borrar, y solo los que no tienen trabajo sin integrar; las ramas wt/ solo si están
//                   integradas; el worktree nativo
//                   después de quitar sus enlaces y los repos que trajo, y nunca el de la sesión en
//                   curso, que se borra saliendo de él; y los archivos. La rama del issue se queda
//                   hasta que su MR esté mergeado. Nada que no esté en el registro se toca. En una
//                   carpeta, el worktree de carpeta con un repo con cambios sin commitear se queda,
//                   salvo con --con-cambios, que los borra con su rescate. Los rescates del issue que
//                   quedaron sin su worktree (lib/rescate.js) se listan aparte: se quedan, salvo con
//                   --con-cambios, que los descarta
//   recover <slug>  recupera los rescates del issue que quedaron sin su worktree, cada uno en un
//                   worktree nuevo de su repo (<repo>/.claude/worktrees/<nombre>), en su rama y con
//                   los cambios sin commitear como estaban; después borra el ref
//   unknown         lo que hay en .tmp y en las carpetas de worktrees que ningún registro conoce: solo
//                   lo nombra, para que decida la persona
//   state <slug>|--actual <estado> [--mr <número o url>] [--repo <ruta>]
//                   el ciclo del issue: planeado, construido, verificado, revisado, entregado, subido,
//                   mergeado, cerrado. Los cinco primeros y entregado los anotan los scripts al pasar;
//                   subido lo anota ship con el MR, en el repo de --repo (por defecto, el de la sesión)
//   merged          consulta con glab o gh los MR de los issues subidos, y los mergeados pasan a mergeado;
//                   los entregados o subidos sin MR, o con un MR que no se pudo consultar, cuya rama (la
//                   local y la de origin) ya está entera en su destino de origin y lleva un commit que el
//                   issue anotó, pasan a mergeado «visto en git» (lib/issues.js landed), con un fetch por repo;
//                   y lo visto en git cuya rama recibió después commits que no llegaron vuelve a subido
//   close <slug> [--write]
//                   cierra un issue mergeado (su MR, el merge local, o su rama vista en git, que se
//                   vuelve a mirar antes de borrar nada): trae la rama por defecto de cada
//                   repo con fast-forward, borra la rama del issue local y remota, borra lo registrado
//                   como clean, y lo marca cerrado. Sin --write dice qué haría, sin escribir nada, y es lo
//                   que hace. Nunca
//                   desde dentro del worktree del issue: se cierra desde el checkout principal. La rama
//                   de origin se borra solo con un MR mergeado: la de lo visto en git se queda. Nunca se
//                   borra, ni local ni en origin, una rama a la que llega trabajo (main, master, develop,
//                   la rama destino o por defecto de un workspace, la de origin/HEAD, la de un «push a
//                   <rama>») ni la que registró otro issue sin cerrar
// --actual es el issue del plan de la corrida.
// Exit: 0 hecho · 1 algo se queda o no se pudo (dice qué) · 2 uso inválido, sin manifiesto o sin issue

'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { requireProject, loadProject, posix } = require('./lib/manifest.js');
const { git, lines, firstLine, help, die } = require('./lib/exec.js');
const { refExists, unmerged, mergeTargets } = require('./lib/branches.js');
const { unlink, isLink } = require('./lib/links.js');
const { nativeWorktree, list: worktreeList, key, inside, lockOf, lockWhy, DIR } = require('./lib/worktree-nativo.js');
const I = require('./lib/issues.js');
const rescate = require('./lib/rescate.js');
const { fetchOrigin } = require('./lib/fetch.js');
const { slugOf } = require('./lib/plan.js');
const apps = require('./lib/app.js');

const ledger = require('./worktree-ledger.js');
const carpeta = require('./worktree-carpeta.js');

const exists = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

// A los commits de un HEAD suelto les falta una rama, no un commit: el motivo da el comando, como
// hooks/worktree-remove.js para un repo traído (2026-12-14).
const looseWhy = (dir, branch) => `${rescate.LOOSE}: ponles una rama con git -C "${posix(dir)}" switch -c ${branch || 'issue'}-suelto`;

// ¿La sesión está dentro de esa carpeta? Entonces no se borra desde aquí: se sale con ExitWorktree.
const here = (p) => key(process.cwd()) === key(p) || inside(process.cwd(), p);

// Los rescates del issue que quedaron sin su worktree: los que anotó el registro y los que dicen ser de
// este issue en los repos del proyecto. → [{ repo (ruta del repo), ...rescate }]
function rescuesOf(project, r) {
  const main = loadProject(I.mainRoot(project)) || project;
  const repos = new Map([...main.workspaces.filter((w) => w.adoptable).map((w) => w.gitRoot), ...(r.rescues || []).map((x) => x.repo)].map((p) => [key(p), p]));
  const out = [];
  for (const repo of repos.values()) {
    if (!fs.existsSync(repo)) continue;
    const ours = new Set((r.rescues || []).filter((x) => key(x.repo) === key(repo)).map((x) => x.ref));
    for (const x of rescate.orphans(repo)) if (ours.has(x.ref) || x.issue === r.slug) out.push({ ...x, repo });
  }
  return out;
}

// Lo que anotó build.js app para el issue: las de su worktree y las del registro.
function appFiles(r) {
  const dir = r.worktree && exists(r.worktree.path) ? apps.dirOf(path.join(r.worktree.path, '.tmp', 'harness')) : null;
  const own = dir && fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n)) : [];
  const listed = (r.files || []).filter((f) => /\/\.tmp\/harness\/app\/[^/]+\.json$/.test(posix(f)) && exists(f));
  return [...new Map([...own, ...listed].map((f) => [key(f), f])).values()];
}

// ¿El archivo está en el estado del arnés de un checkout cuyo plan actual es de otro issue? El plan y los
// reportes de la revisión tienen ruta fija: el registro de un issue viejo los sigue nombrando cuando ya son
// los del pedido en curso.
function foreign(f, slug) {
  const m = posix(f).match(/^(.*\/\.tmp\/harness)\//);
  if (!m) return false;
  try {
    return slugOf(fs.readFileSync(path.join(m[1], 'plan.md'), 'utf8')) !== slug;
  } catch {
    return false;
  }
}

// Lo que se haría con cada cosa registrada. Con conCambios, también lo que tiene cambios sin commitear
// en un repo traído al worktree de una carpeta, y los rescates. Las apps que levantó el arnés van
// primero: se paran antes de borrar nada. → [{ what, label, size, action, why, run, done }]
function plan(project, r, conCambios = false) {
  const main = loadProject(I.mainRoot(project)) || project;
  // Una rama a la que llega trabajo no se borra por ningún camino, tampoco la de un worktree (2026-12-14).
  // Ni la que registró otro pedido que no está cerrado.
  const guarded = (repo, branch) => I.targetsOf(main, repo).has(branch) || I.list(project).some((o) => o.slug !== r.slug && o.state !== 'cerrado' && (o.branches || []).some((x) => x.branch === branch && key(x.repo) === key(repo)));
  const items = [];
  for (const f of appFiles(r)) {
    let s = null;
    try {
      s = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      continue;
    }
    if (!s.pid || s.stoppedAt || !apps.alive(s.pid)) continue;
    items.push({ what: 'app', label: `${path.basename(f, '.json')} (proceso ${s.pid})`, size: 0, action: 'se para antes de borrar', done: 'parada', run: () => {
      const x = apps.stopFile(f);
      return x && x.result === 'fallo' ? { status: 1, stderr: x.line } : { status: 0 };
    } });
  }
  for (const s of r.sets || []) {
    const e = ledger.readLedger(main).find((x) => key(x.path) === key(s.path));
    const ws = main.workspaces.find((w) => w.name === s.ws);
    if (e && e.status === 'abierto' && ws) {
      const ahead = unmerged(ws.gitRoot, e.branch, [e.target]) || [];
      const slug = e.branch.split('/').pop();
      items.push(ahead.length
        ? { what: 'carpeta', label: `${posix(s.path)} (rama ${e.branch})`, at: s.path, why: `tiene ${ahead.length} commit(s) sin integrar en ${e.target}` }
        : exists(s.path) && rescate.loose(s.path)
          ? { what: 'carpeta', label: `${posix(s.path)} (rama ${e.branch})`, at: s.path, why: looseWhy(s.path, e.branch) }
          : { what: 'carpeta', label: `${posix(s.path)} (rama ${e.branch})`, at: s.path, action: 'se borra con su rama', run: () => ledger.close(main, slug) });
    } else if (ws && refExists(ws.gitRoot, `refs/heads/${s.branch}`)) {
      const target = (e && e.target) || mergeTargets(ws.gitRoot, ws.defaultBranch).branch;
      const ahead = unmerged(ws.gitRoot, s.branch, [target]) || [];
      items.push(ahead.length
        ? { what: 'rama', label: `${s.branch} en ${ws.name}`, size: 0, why: `tiene ${ahead.length} commit(s) sin integrar en ${target}` }
        : guarded(ws.gitRoot, s.branch)
          ? { what: 'rama', label: `${s.branch} en ${ws.name}`, size: 0, why: 'a ella llega el trabajo, nunca se borra' }
          : { what: 'rama', label: `${s.branch} en ${ws.name}`, size: 0, action: 'se borra: ya está integrada', run: () => git(ws.gitRoot, ['branch', '-d', s.branch]) });
    }
  }
  const w = r.worktree;
  if (w && exists(w.path)) {
    const at = w.path;
    const nested = (carpeta.readState(loadProject(w.path) || { root: w.path }).repos || []).filter((x) => x.status === 'vivo' && exists(x.path));
    // Un harness.json cambiado cuenta como cualquier archivo: el arnés ya no deja copias de la
    // configuración en un worktree (2026-12-14, lib/ajustes.js), y saltar la copia vieja no la salvaba
    // cuando el principal avanzaba: quedaba como trabajo y frenaba el cierre.
    const own = rescate.dirtyIn(w.path, ledger.liveLinks(w.path));
    // Un HEAD suelto con commits que ninguna rama alcanza se perdería al borrar (2026-12-14): el del worktree
    // se queda siempre, como sus cambios sin commitear; el de un repo traído, como los de ese repo, se pierde
    // solo con conCambios.
    const head = rescate.loose(w.path);
    const kept = nested.map((x) => [x, rescate.dirtyIn(x.path, [...ledger.liveLinks(x.path), ...carpeta.ownOf(x)]), rescate.loose(x.path)]).filter(([, d, c]) => d.length || c);
    const lost = kept.map(([x, d, c]) => `${path.basename(x.repo)} ${[d.length && `tiene ${d.length} archivo(s) sin commitear (${d.slice(0, 3).join(', ')})`, c && rescate.LOOSE].filter(Boolean).join(' y ')}`).join(' y ');
    const lock = lockOf(w.main, w.path);
    if (here(w.path)) items.push({ what: 'carpeta', label: `${posix(w.path)} (el worktree de esta sesión)`, at, action: 'se borra saliendo de él', exit: true });
    else if (lockWhy(lock)) items.push({ what: 'carpeta', label: posix(w.path), at, why: lockWhy(lock) });
    else if (tenant(project, r)) items.push({ what: 'carpeta', label: posix(w.path), at, why: `lo usa también ${tenant(project, r).slug}, que ${tenant(project, r).state === 'subido' ? 'espera su MR' : 'sigue en curso'}`, shared: true });
    else if (own.length) items.push({ what: 'carpeta', label: posix(w.path), at, why: `tiene cambios sin commitear (${own.slice(0, 3).join(', ')})` });
    else if (head) items.push({ what: 'carpeta', label: posix(w.path), at, why: looseWhy(w.path, w.branch) });
    else if (kept.length && !conCambios) items.push({ what: 'carpeta', label: posix(w.path), at, why: `${lost}; se borra solo si dices que esos cambios se pierden`, dirty: true });
    else items.push({ what: 'carpeta', label: posix(w.path), at, action: `${kept.length ? `se borra, y se pierde lo que ${lost.replace(/ tiene /g, ' tenía ')}` : 'se borra'}${lock ? `; estaba bloqueado por un proceso que ya no existe (${lock.pid}), y se desbloquea` : ''}`, run: () => removeNative(w, (r.branches || []).some((b) => b.branch === w.branch) || guarded(w.main, w.branch), conCambios) });
  }
  // La rama del worktree de carpeta que se borró por fuera: Claude Code la habría borrado con él. Sin
  // commits propios se borra, salvo que quede trabajo rescatado de ese worktree por recuperar.
  const saved = rescuesOf(project, r);
  if (w && !exists(w.path) && w.branch && w.main && exists(w.main) && refExists(w.main, `refs/heads/${w.branch}`) && !(r.branches || []).some((b) => b.branch === w.branch && key(b.repo) === key(w.main))) {
    const open = worktreeList(w.main).some((x) => x.branch === w.branch && exists(x.path));
    const own = unmerged(w.main, w.branch, mergeTargets(w.main).refs) || [];
    const label = `${w.branch} en ${path.basename(w.main)} (la del worktree ${w.name}, que ya no existe)`;
    if (open) items.push({ what: 'rama', label, size: 0, why: 'está abierta en otro worktree' });
    else if (own.length) items.push({ what: 'rama', label, size: 0, why: `tiene ${own.length} commit(s) propios` });
    else if (guarded(w.main, w.branch)) items.push({ what: 'rama', label, size: 0, why: 'a ella llega el trabajo, o la usa otro pedido' });
    else if (saved.some((x) => x.name === w.name) && !conCambios) items.push({ what: 'rama', label, size: 0, why: 'hasta recuperar o descartar el trabajo rescatado de ese worktree' });
    else items.push({ what: 'rama', label, size: 0, action: 'se borra: no tiene commits propios', run: () => (git(w.main, ['worktree', 'prune']), git(w.main, ['branch', '-D', w.branch])) });
  }
  // Los rescates que quedaron sin su worktree: Claude Code borró el worktree de carpeta con trabajo sin
  // commitear adentro. Se recuperan con recover; con conCambios se descartan.
  for (const x of saved) {
    const label = `${x.name} de ${path.basename(x.repo)} (${x.ref}, rama ${x.branch})`;
    const files = `${x.count} archivo(s) sin commitear (${x.files.slice(0, 3).join(', ')}${x.count > 3 ? ', …' : ''})`;
    if (conCambios) items.push({ what: 'rescate', label, size: 0, action: `se descarta, con sus ${files}`, run: () => rescate.discard(x.repo, x.name) });
    else items.push({ what: 'rescate', label, size: 0, why: `guarda ${files} que quedaron sin su worktree; se recupera en un worktree nuevo, o se descarta solo si dices que esos cambios se pierden`, dirty: true });
  }
  for (const b of r.branches || []) {
    // Sin MR también se cierra, cuando la rama llega a su destino; y una rama de destino nunca (2026-12-14).
    const when = I.targetsOf(main, b.repo).has(b.branch) ? 'a ella llega el trabajo, nunca se borra' : `es la rama del issue: se borra al cerrar, cuando ${(r.mr || []).length ? 'su MR esté mergeado' : 'llegue a su destino'}`;
    if (refExists(b.repo, `refs/heads/${b.branch}`)) items.push({ what: 'rama', label: `${b.branch} en ${path.basename(b.repo)}`, size: 0, why: when });
  }
  for (const f of r.files || []) {
    if (!exists(f) || foreign(f, r.slug)) continue;
    if (isLink(f) || fs.lstatSync(f).isDirectory()) items.push({ what: 'archivo', label: posix(f), size: 0, why: 'no es un archivo; no lo toco' });
    else items.push({ what: 'archivo', label: posix(f), at: f, action: 'se borra', run: () => fs.rmSync(f, { force: true }) });
  }
  return items;
}

// Los enlaces que queden dentro de dir, hasta tres niveles y sin entrar en ellos.
function linksIn(dir, depth = 3) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const p = path.join(dir, n);
    if (isLink(p)) return [p];
    return depth > 1 && n !== '.git' && fs.lstatSync(p).isDirectory() ? linksIn(p, depth - 1) : [];
  });
}

// Un worktree nativo que no es el de esta sesión: primero los repos que trajo y los enlaces, sin
// seguirlos; si queda un enlace que nadie registró, no se borra. Bloqueado por un proceso vivo, no se
// toca; por uno que ya no existe, se desbloquea después de desenlazar (git worktree remove --force
// sigue las junctions). Después git worktree remove desde su checkout principal y, si su rama no es la
// del issue y no tiene commits propios, la rama.
function removeNative(w, isIssueBranch, conCambios = false) {
  const lock = lockOf(w.main, w.path);
  if (lockWhy(lock)) return { status: 1, stderr: lockWhy(lock) };
  // git worktree remove --force no mira los commits de un HEAD suelto (2026-12-14).
  if (rescate.loose(w.path)) return { status: 1, stderr: looseWhy(w.path, w.branch) };
  const pending = carpeta.dematerialize(w.path, { force: conCambios, check: true });
  if (pending.refused.length) return { status: 1, stderr: pending.refused.join('; ') };
  const alive = apps.blocking(apps.stopUnder(w.path));
  if (alive.length) return { status: 1, stderr: `${alive.map((x) => x.line).join('; ')}; la app viva bloquea la carpeta` };
  const r = carpeta.dematerialize(w.path, { force: conCambios });
  if (r.refused.length) return { status: 1, stderr: r.refused.join('; ') };
  for (const l of ledger.liveLinks(w.path)) {
    const why = unlink(l);
    if (why) return { status: 1, stderr: why };
  }
  const left = linksIn(w.path);
  if (left.length) return { status: 1, stderr: `hay un enlace en ${posix(left[0])} que no registró el arnés; no borro la carpeta` };
  if (lock) {
    const u = git(w.main, ['worktree', 'unlock', w.path]);
    if (u.status !== 0) return { status: 1, stderr: `no pude desbloquearlo: ${firstLine(u.stderr)}` };
  }
  fs.rmSync(path.join(w.path, '.tmp', 'harness'), { recursive: true, force: true });
  const rm = git(w.main, ['worktree', 'remove', '--force', w.path]);
  if (rm.status === 0 && w.branch && !isIssueBranch && refExists(w.main, `refs/heads/${w.branch}`)) {
    const own = unmerged(w.main, w.branch, mergeTargets(w.main).refs);
    if (own && !own.length) git(w.main, ['branch', '-D', w.branch]);
  }
  return rm;
}

// El tamaño de lo que se muestra, con un tope para todo el proceso: SIZE_MS midiendo, sumado entre todo lo
// medido; pasado el tope, lo que falta sale con «más de» lo medido, o sin tamaño. Un worktree de una
// carpeta trae los repos enteros adentro, y /arnes:cerrar tiene que responder en segundos con 40 worktrees
// (H12, 2026-12-14). Nunca entra en un enlace.
const SIZE_MS = 3000;
let spent = 0;
function sized(p) {
  const left = SIZE_MS - spent;
  if (left <= 0) return { bytes: 0, whole: false };
  const t = Date.now();
  const m = I.measure(p, t + left);
  spent += Date.now() - t;
  return m;
}
const sizeText = (m) => (!m.bytes ? '' : m.whole ? I.human(m.bytes) : `más de ${I.human(m.bytes)}`);

function show(items) {
  let total = 0;
  let whole = true;
  for (const i of items) {
    const m = i.at ? sized(i.at) : { bytes: 0, whole: true };
    if (i.action) [total, whole] = [total + m.bytes, whole && m.whole];
    console.log(`- ${i.what} ${i.label}${sizeText(m) ? ` · ${sizeText(m)}` : ''} · ${i.action || `se queda: ${i.why}`}`);
  }
  console.log(whole || total ? `se liberan ${whole ? '' : 'más de '}${I.human(total)}` : 'no alcancé a medir cuánto se libera');
}

// Recupera los rescates del issue que quedaron sin su worktree, cada uno en un worktree nuevo de su repo.
function recover(project, slug) {
  const r = I.readIssue(project, slug);
  if (!r) die(`issues: no hay registro del issue ${slug}`);
  const all = rescuesOf(project, r);
  if (!all.length) {
    console.log(`${slug}: no tiene trabajo rescatado sin su worktree`);
    return 0;
  }
  // En una carpeta, el rescate de un worktree de carpeta se recupera con la carpeta entera: el worktree
  // vuelve a crearse, con sus repos adentro, y cada rescate se aplica en el suyo.
  const main = loadProject(I.mainRoot(project)) || project;
  const base = path.join(main.root, DIR);
  const folders = new Map();
  let failed = false;
  for (const x of all) {
    if (main.kind === 'folder' && x.worktree && inside(path.resolve(x.worktree), base)) folders.set(x.name, [...(folders.get(x.name) || []), x]);
    else {
      const res = rescate.recover(x.repo, x);
      failed = failed || !res.ok;
      console.log(res.line);
    }
  }
  for (const [name, list] of folders) {
    const res = carpeta.recoverFolder(main, name, list, r.branches || []);
    failed = failed || !res.ok;
    for (const l of res.lines) console.log(l);
  }
  return failed ? 1 : 0;
}

function clean(project, slug, write, conCambios = false) {
  const r = I.readIssue(project, slug);
  if (!r) die(`issues: no hay registro del issue ${slug}`);
  const items = plan(project, r, conCambios);
  console.log(`${slug} · ${r.state || 'sin estado'}`);
  if (!items.length) {
    console.log('no queda nada registrado en disco');
    return 0;
  }
  if (!write) {
    show(items);
    return items.some((i) => i.why) ? 1 : 0;
  }
  let failed = false;
  for (const i of items.filter((x) => x.run)) {
    let res;
    try {
      res = i.run();
    } catch (e) {
      res = { status: 1, stderr: e.message };
    }
    const ok = !res || Array.isArray(res) || res.status === 0 || res.status === undefined;
    if (!ok) failed = true;
    console.log(`${ok ? i.done || 'borrado' : 'no se pudo'} ${i.what} ${i.label}${ok ? '' : `: ${firstLine(res.stderr || res.stdout || '')}`}`);
  }
  for (const i of items.filter((x) => x.exit)) {
    if (i.at) carpeta.protect(i.at);
    console.log(`falta ${i.what} ${i.label}: sal de él con ExitWorktree y action "remove"; si no te deja porque la sesión no es su dueña, sal con action "keep" y no lo borres a mano: se borra solo cuando el issue cierre`);
  }
  for (const i of items.filter((x) => x.why)) console.log(`se queda ${i.what} ${i.label}: ${i.why}`);
  const left = I.readIssue(project, slug);
  left.files = (left.files || []).filter(exists);
  left.cleanedAt = new Date().toISOString();
  fs.writeFileSync(I.fileOf(project, slug), JSON.stringify(left, null, 2) + '\n');
  return failed || items.some((i) => i.why) ? 1 : 0;
}

// Lo que ningún registro conoce: en .tmp, fuera del estado del arnés; los worktrees de un set viejo
// sin registro abierto; y los worktrees nativos de los repos que ningún issue ni el registro de
// worktrees conocen (los de los agentes aislados están en el registro).
function unknown(project) {
  const root = I.mainRoot(project);
  const all = I.list(project);
  const known = new Set(all.flatMap((r) => [...(r.sets || []).map((s) => s.path), ...(r.worktree ? [r.worktree.path] : [])]).map(key));
  const main = loadProject(root) || project;
  for (const e of ledger.readLedger(main)) if (e.status === 'abierto') known.add(key(e.path));
  const out = [];
  const tmp = path.join(root, '.tmp');
  for (const name of fs.existsSync(tmp) ? fs.readdirSync(tmp) : []) if (name !== 'harness') out.push(path.join(tmp, name));
  const sets = path.join(root, '.tmp', 'harness', 'worktrees');
  for (const ws of fs.existsSync(sets) ? fs.readdirSync(sets) : []) for (const s of fs.readdirSync(path.join(sets, ws))) out.push(path.join(sets, ws, s));
  const repos = [...new Set([root, ...main.workspaces.filter((w) => w.adoptable).map((w) => w.gitRoot)])];
  for (const r of repos) for (const w of worktreeList(r).slice(1)) if (nativeWorktree(w.path) && fs.existsSync(w.path)) out.push(w.path);
  return out.filter((p) => !known.has(key(p)));
}

// Lo registrado del issue fuera de sus ramas, que close borra aparte.
const leftovers = (project, r, conCambios = false) => plan(project, r, conCambios).filter((i) => i.what !== 'rama' || !(r.branches || []).some((b) => i.label.startsWith(`${b.branch} `)));

// Los commits de una rama local del issue que no están en lo que ship subió, en ningún remoto ni en la
// rama por defecto.
function unpushed(r, b, known = null) {
  if (!exists(b.repo) || !refExists(b.repo, `refs/heads/${b.branch}`)) return 0;
  const tip = git(b.repo, ['rev-parse', `refs/heads/${b.branch}`]).stdout.trim();
  if ((r.pushed || []).some((p) => key(p.repo) === key(b.repo) && p.branch === b.branch && p.sha === tip)) return 0;
  const def = known || mergeTargets(b.repo).branch;
  const local = def && refExists(b.repo, `refs/heads/${def}`) ? [def] : [];
  return Number(git(b.repo, ['rev-list', '--count', b.branch, '--not', '--remotes', ...local, '--']).stdout.trim()) || 0;
}

// En un mismo worktree se trabajan varios pedidos seguidos, cada uno con su registro y todos en la misma
// rama (siete en un worktree de renova365). Los otros issues sin cerrar que tienen una rama de este:
const sameBranch = (a, b) => a.branch === b.branch && key(a.repo) === key(b.repo);
const sharing = (project, r) => I.list(project).filter((o) => o.slug !== r.slug && o.state !== 'cerrado' && (o.branches || []).some((x) => (r.branches || []).some((b) => sameBranch(x, b))));
// - el que subió y espera su MR, y el que todavía se está trabajando (planeado, construido, verificado o
//   revisado, tocado en la última semana): la rama y el worktree que comparten no se borran hasta que cierre;
// - el que se commiteó sin MR propio y vive entero en las ramas de este: su trabajo viajó en este MR, y
//   cierra con él (un ajuste commiteado sin subir que el pedido siguiente subió en la misma rama). También
//   el que quedó a medias hace más de una semana: un plan al que se le cambió el título deja su registro
//   viejo para siempre, y con él no cerraría nunca el worktree.
// La semana vive en lib/issues.js: es también lo que espera el cierre sin preguntar de lo visto en git.
const { STALE_MS } = I;
const early = (o) => !['entregado', 'subido', 'mergeado'].includes(o.state);
const recent = (o) => Date.now() - Date.parse(o.updatedAt || o.createdAt || 0) < STALE_MS;
const holds = (o) => o.state === 'subido' || (early(o) && recent(o));
const waiting = (project, r) => sharing(project, r).filter(holds);
// El otro issue, en curso o esperando su MR, que tiene el mismo worktree.
const tenant = (project, r) => (r.worktree ? I.list(project).find((o) => o.slug !== r.slug && o.state !== 'cerrado' && holds(o) && o.worktree && key(o.worktree.path) === key(r.worktree.path)) : null);
const along = (project, r) => sharing(project, r).filter((o) => !holds(o) && o.state !== 'mergeado' && !(o.mr || []).length && o.branches.every((x) => (r.branches || []).some((b) => sameBranch(x, b))));

// Los commits de la rama (la local, o la de origin si ya no hay local) que no están en la rama por defecto.
function outside(b, def) {
  const ref = [`refs/heads/${b.branch}`, `refs/remotes/origin/${b.branch}`].find((x) => refExists(b.repo, x));
  if (!ref || !def) return 0;
  fetchOrigin(b.repo);
  const into = [`refs/remotes/origin/${def}`, `refs/heads/${def}`].filter((x) => refExists(b.repo, x));
  return into.length ? Number(git(b.repo, ['rev-list', '--count', ref, '--not', ...into, '--']).stdout.trim()) || 0 : -1;
}

// El checkout principal del repo de un MR: los registros viejos, y el estado anotado a mano, guardan la
// carpeta del worktree, que mientras exista no es la del repo de la rama.
const mrMain = (r, m) => {
  const p = I.mrRepo(r, m);
  return p && exists(p) ? ledger.mainCheckout(p) : p;
};

// Lo mergeado se cierra solo, sin preguntar: con el MR mergeado y la rama local sin nada que no se haya
// subido, no hay qué perder. Lo corre ship al subir, que es cuando la sesión termina; antes pedía volver
// después del merge a escribir /arnes:cerrar, y nadie volvía (22 worktrees abiertos en renova365 y 10 en
// academico el 2026-11-19). Se queda para /arnes:cerrar lo que pide una decisión: un rescate, cambios
// sin commitear en su worktree, commits que no se subieron o el issue de esta sesión. → los que cerró
// El pedido de esta sesión visto en git tampoco: una subida directa («push a dev») llega a su destino en el
// mismo push, y cerrarlo ahí borraba su plan y su rama mientras la persona sigue en ella (revisión,
// 2026-12-14). Con MR no hace falta: nadie lo mergea en la misma entrega.
// Y lo visto en git de cualquier sesión espera una semana sin tocarse (I.closesAt): la persona vuelve a su
// worktree para un retoque o para el pedido siguiente, y no puede desaparecer a los minutos (2026-12-14).
// Con su sí, cerrar --write y close --write no esperan.
function mergeados(project, { now = new Date() } = {}) {
  I.refreshMerged(project, { max: 5 });
  const mine = (I.current(project) || {}).slug;
  const done = [];
  for (const r of I.list(project).filter((x) => x.state === 'mergeado' && !(I.seenInGit(x) && (x.slug === mine || I.closesAt(x) > now)))) {
    if (rescuesOf(project, r).length || waiting(project, r).length || leftovers(project, r).some((i) => i.exit || i.why)) continue;
    const log = console.log;
    const said = [];
    console.log = (...a) => said.push(a.join(' '));
    let status = 1;
    try {
      status = close(project, r.slug, true);
    } finally {
      console.log = log;
    }
    if (status === 0) done.push({ slug: r.slug, seen: I.seenInGit(r), kept: said.filter((l) => / se queda: /.test(l) && !/ de origin se queda: /.test(l)) });
  }
  // Una línea por pedido, y lo que se quedó; sin el detalle de cada paso. Lo visto en git deja la rama de
  // origin, y la línea lo dice.
  for (const d of done) {
    const branch = d.kept.length ? 'la rama por defecto al día' : 'su rama borrada y la rama por defecto al día';
    console.log(d.seen ? `${d.slug}: su rama ya estaba en su destino; quedó cerrado (la rama de origin no se toca)` : `${d.slug}: su MR ya estaba mergeado; quedó cerrado (${branch})`);
    for (const k of d.kept) console.log(k);
  }
  return done.map((d) => d.slug);
}

// Cierra un issue mergeado, desde el checkout principal. Con conCambios, también con commits sin subir en
// su rama, que se pierden.
function close(project, slug, write, conCambios = false) {
  const r = I.readIssue(project, slug);
  if (!r) die(`issues: no hay registro del issue ${slug}`);
  if (r.state === 'cerrado') {
    console.log(`${slug} ya está cerrado`);
    return 0;
  }
  if (r.worktree && exists(r.worktree.path) && here(r.worktree.path)) {
    console.log(`${slug}: esta sesión está dentro de su worktree; se cierra desde el checkout principal: sal con ExitWorktree y action "remove", y vuelve a pedirlo`);
    return 1;
  }
  let merged = r.state === 'mergeado';
  // Lo que se vio en git se vuelve a mirar al cerrar, con origin traído en este proceso: lo que alguien
  // empujó después a la rama, o lo que se vio con refs viejos, no se borra (2026-12-14, H9).
  const seen = merged && I.seenInGit(r);
  // Si su rama recibió commits que no llegaron, vuelve a subido y sigue el camino de lo subido sin MR: se
  // quedaba mergeado para siempre, sin cerrarse (2026-12-14). Mirar no lo anota: lo dice en memoria.
  if (seen && I.away(project, r)) {
    I.setState(project, 'subido', I.LEFT, slug);
    console.log(`${slug}: no lo cierro: su rama ya no está entera en su destino; vuelve a subido`);
    return 1;
  }
  if (seen && !I.landed(project, r)) {
    console.log(`${slug}: no lo cierro: no pude ver en git que su rama siga entera en su destino`);
    return 1;
  }
  if (!merged && (r.mr || []).length) {
    const states = I.mrStates(r);
    merged = states.every((s) => s === 'merged');
    if (merged) I.setState(project, 'mergeado', 'MR mergeado', slug);
    else console.log(`${slug}: el MR ${r.mr.map((m) => m.ref).join(', ')} no está mergeado (${states.map((s) => s || 'no se pudo consultar').join(', ')}); no lo cierro`);
  } else if (!merged) console.log(`${slug}: no tiene un MR registrado, y su rama todavía no está entera en su destino; no lo cierro`);
  if (!merged) return 1;
  const localMerge = (r.states || []).some((s) => s.state === 'mergeado' && /local/.test(s.detail || ''));
  // Las cabezas de los MR mergeados, cuando el host las da: lo que haya en la rama de origin más allá de
  // ellas (un commit subido a mano después del merge) no estaba en ningún MR.
  let heads = [];
  if (write && !localMerge && !seen && (r.mr || []).length) {
    const infos = I.mrInfos(r);
    const states = infos.map((i) => i.state);
    heads = infos.map((i) => i.head).filter(Boolean);
    if (!states.every((s) => s === 'merged')) {
      console.log(`${slug}: no lo cierro: el MR ${r.mr.map((m) => m.ref).join(', ')} no está mergeado ahora (${states.map((s) => s || 'no se pudo consultar').join(', ')})`);
      return 1;
    }
  }
  const main = loadProject(I.mainRoot(project)) || project;
  const users = waiting(project, r);
  const riders = along(project, r);
  const steps = [];
  const kept = [];
  const blocked = [];
  for (const b of (r.branches || []).filter((x) => exists(x.repo))) {
    const ws = main.workspaces.find((w) => key(w.gitRoot) === key(b.repo));
    const def = (ws && ws.defaultBranch) || mergeTargets(b.repo).branch;
    const name = path.basename(b.repo);
    const remote = Boolean(git(b.repo, ['remote']).stdout.trim());
    steps.push({ repo: name, label: `${name}: ${def} al día con origin`, run: () => {
      if (!remote) return { status: 0 };
      fetchOrigin(b.repo);
      const at = worktreeList(b.repo).find((x) => x.branch === def);
      return at ? git(at.path, ['merge', '--ff-only', '--quiet', `origin/${def}`]) : git(b.repo, ['fetch', '--quiet', 'origin', `${def}:${def}`]);
    } });
    const user = users.find((o) => o.branches.some((x) => sameBranch(x, b)));
    if (user) {
      kept.push(`${name}: la rama ${b.branch} se queda: la usa también ${user.slug}, que ${user.state === 'subido' ? 'espera su MR' : 'sigue en curso'}`);
      continue;
    }
    // Una rama a la que llega trabajo (main, develop, la rama destino, la de un «push a dev») no es la de un
    // pedido, aunque esté registrada como suya: no se borra ni aquí ni en origin. Y la rama que registró otro
    // pedido sin cerrar tampoco, salvo los que cierran con este (riders). Revisión de la etapa 2, 2026-12-14.
    if (I.targetsOf(main, b.repo).has(b.branch)) {
      kept.push(`${name}: la rama ${b.branch} se queda: a ella llega el trabajo, nunca se borra`);
      continue;
    }
    const other = sharing(project, r).find((o) => o.branches.some((x) => sameBranch(x, b)) && !riders.some((x) => x.slug === o.slug));
    if (other) {
      kept.push(`${name}: la rama ${b.branch} se queda: la usa también ${other.slug}, que no está cerrado`);
      continue;
    }
    // El MR de este repo no quedó registrado (no abrió y se pegó a mano): que se mergeara el de otro repo
    // no dice nada de esta rama. Solo se borra si todo lo suyo ya está en la rama por defecto.
    // --con-cambios acepta perder lo que no se commiteó o no se subió, no lo que está subido en una rama sin MR.
    const unknown = localMerge || seen || (r.mr || []).some((m) => key(mrMain(r, m)) === key(b.repo)) ? 0 : outside(b, def);
    if (unknown) {
      blocked.push(unknown < 0 ? `${name}: no encuentro la rama por defecto ${def}, y sin ella no sé si lo de ${b.branch} ya está adentro` : `${name}: la rama ${b.branch} no tiene un MR registrado y lleva ${unknown} commit(s) que no están en ${def}`);
      continue;
    }
    // Una rama con commits que nadie subió, o abierta en un worktree que no es el del issue, no es de un
    // issue ya mergeado: no se borra ni aquí ni en origin, y el issue se queda para que lo mire la persona.
    const ahead = conCambios ? 0 : unpushed(r, b, def);
    const own = (p) => key(p) === key(b.repo) || (r.worktree && (key(p) === key(r.worktree.path) || inside(p, r.worktree.path)));
    const open = worktreeList(b.repo).find((x) => x.branch === b.branch && exists(x.path) && !own(x.path));
    // Abierta en el checkout principal con cambios sin commitear: alguien trabaja ahí, y no se le cambia de rama.
    const busy = worktreeList(b.repo).some((x) => x.branch === b.branch && key(x.path) === key(b.repo)) && lines(git(b.repo, ['status', '--porcelain', '--untracked-files=no']).stdout).length > 0;
    if (ahead) blocked.push(`${name}: la rama ${b.branch} tiene ${ahead} commit(s) que no se subieron`);
    else if (open) blocked.push(`${name}: la rama ${b.branch} está abierta en ${posix(open.path)}`);
    else if (busy) blocked.push(`${name}: la rama ${b.branch} está abierta en el checkout principal, con cambios sin commitear`);
    if (ahead || open || busy) continue;
    const local = () => refExists(b.repo, `refs/heads/${b.branch}`);
    // Lo visto en git no le cambia la rama al checkout principal: sin un MR que lo diga, esa rama puede ser
    // la que la persona sigue usando ahí, como al subir directo a otra rama desde el checkout (2026-12-14).
    const atMain = worktreeList(b.repo).some((x) => x.branch === b.branch && key(x.path) === key(b.repo));
    if (seen && atMain) kept.push(`${name}: la rama ${b.branch} se queda: está abierta en el checkout principal`);
    else if (local()) {
      steps.push({ repo: name, label: `${name}: borro la rama ${b.branch}`, run: () => {
        const at = worktreeList(b.repo).find((x) => x.branch === b.branch);
        if (at && key(at.path) === key(b.repo)) {
          const sw = git(b.repo, ['switch', '-q', def]);
          if (sw.status !== 0) return sw;
        } else if (at) return { status: 1, stderr: `está abierta en ${posix(at.path)}` };
        return git(b.repo, ['branch', '-D', b.branch]);
      } });
    }
    // En el modo mirar no se consulta origin: vale lo que dicen sus refs.
    const there = !remote ? '' : I.readOnly() ? git(b.repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b.branch}`]).stdout.trim() : firstLine(git(b.repo, ['ls-remote', 'origin', `refs/heads/${b.branch}`]).stdout).split(/\s+/)[0];
    const sent = (r.pushed || []).find((p) => sameBranch(p, b));
    const inDefault = () => there && git(b.repo, ['merge-base', '--is-ancestor', there, `refs/remotes/origin/${def}`]).status === 0;
    // Lo visto en git no tiene un MR que diga qué se mergeó: la rama de origin se borra solo si lo que
    // tiene ahora está entero en su destino (un squash no la deja como ancestro), aun con --con-cambios.
    const later = there && (seen ? !I.arrived(main, r, b, there) : !conCambios && ((sent && sent.sha !== there) || (heads.length && !heads.includes(there))) && (fetchOrigin(b.repo), !inDefault()));
    if (later) {
      blocked.push(`${name}: la rama ${b.branch} de origin tiene commits posteriores a lo que se mergeó`);
      continue;
    }
    // Sin un MR mergeado no hay señal de que la rama de origin sea solo de este pedido: puede ser una rama
    // compartida que el equipo sigue usando. Lo visto en git deja la de origin; se borra solo con el MR
    // (revisión de la etapa 2, 2026-12-14).
    if (there && seen) kept.push(`${name}: la rama ${b.branch} de origin se queda: sin un MR fusionado puede ser de más gente`);
    else if (there) {
      steps.push({ repo: name, label: `${name}: borro la rama ${b.branch} de origin`, run: () => (local() ? { status: 1, stderr: 'la rama local sigue ahí' } : git(b.repo, ['push', '--quiet', 'origin', '--delete', b.branch])) });
    }
  }
  if (blocked.length) {
    console.log(`${slug}: no lo cierro: ${blocked.join('; ')}`);
    return 1;
  }
  // El worktree que también usa un issue que espera su MR se queda con su rama.
  const theirs = r.worktree && users.find((o) => o.worktree && key(o.worktree.path) === key(r.worktree.path));
  const items = leftovers(project, r, conCambios).filter((i) => !(theirs && i.what === 'carpeta'));
  // Lo que no se puede borrar (un worktree con cambios sin commitear, un rescate por recuperar): el issue
  // no cierra con eso en disco, porque cerrado ya no vuelve a salir en ninguna lista y quedaría huérfano.
  const stays = items.filter((i) => ['carpeta', 'rescate'].includes(i.what) && (i.why || i.exit));
  if (theirs && exists(r.worktree.path)) kept.push(`el worktree ${r.worktree.name} se queda: lo usa también ${theirs.slug}, que ${theirs.state === 'subido' ? 'espera su MR' : 'sigue en curso'}`);
  // Antes de mirar: lo que mirar dice que hará es lo que hace --write. Mirar listaba «borro la rama…» de un
  // pedido con cambios sin commitear en su worktree, que después no se cerraba (revisión, 2026-12-14).
  if (stays.length) {
    for (const i of stays) console.log(`se queda ${i.what} ${i.label}: ${i.why || 'es el worktree de esta sesión'}`);
    console.log(`${slug}: no lo cierro mientras eso siga ahí`);
    return 1;
  }
  if (!write) {
    console.log(`${slug} · mergeado: al cerrar`);
    const wait = I.closesAt(r);
    if (wait > Date.now()) console.log(`- se cierra solo desde el ${I.dayOf(wait)}, o ahora con tu sí`);
    for (const s of steps) console.log(`- ${s.label}`);
    for (const k of kept) console.log(`- ${k}`);
    for (const o of riders) console.log(`- ${o.slug} cierra con él: ${o.state === 'entregado' ? 'su trabajo viajó en la misma rama' : 'quedó a medias en la misma rama hace más de una semana'}`);
    show(items);
    return 0;
  }
  let failed = false;
  for (const i of items.filter((x) => x.run)) {
    let res;
    try {
      res = i.run();
    } catch (e) {
      res = { status: 1, stderr: e.message };
    }
    const ok = !res || Array.isArray(res) || res.status === 0 || res.status === undefined;
    failed = failed || !ok;
    console.log(`${ok ? i.done || 'borrado' : 'no se pudo'} ${i.what} ${i.label}${ok ? '' : `: ${firstLine((res && (res.stderr || res.stdout)) || '')}`}`);
  }
  const broken = new Set();
  for (const s of steps) {
    if (broken.has(s.repo)) continue;
    const res = s.run();
    const ok = res.status === 0;
    failed = failed || !ok;
    if (!ok) broken.add(s.repo);
    console.log(`${ok ? 'hecho' : 'no se pudo'} · ${s.label}${ok ? '' : `: ${firstLine(res.stderr || res.stdout || '')}`}`);
  }
  for (const k of kept) console.log(k);
  if (failed) return 1;
  I.setState(project, 'cerrado', null, slug);
  console.log(`${slug}: cerrado`);
  for (const o of riders) {
    for (const f of (o.files || []).filter((x) => exists(x) && !foreign(x, o.slug) && !isLink(x) && !fs.lstatSync(x).isDirectory())) fs.rmSync(f, { force: true });
    I.setState(project, 'cerrado', `con ${slug}`, o.slug);
    console.log(`${o.slug}: cerrado con ${slug}`);
  }
  return 0;
}

// Todo el cierre en un comando: mirar (sin write) o hacer, sobre los issues nombrados o sobre los que
// tienen algo por cerrar o borrar. Antes eran list, y un close, un clean y a veces un recover por issue.
function cerrar(project, slugs, write, conCambios) {
  // Mirar y hacer consultan los dos: desde el 2026-12-14 mirar no escribe nada (main pone el modo de solo
  // leer), así que ya no deja anotado lo mergeado para cuando se hace.
  I.refreshMerged(project, { force: true, max: 50 });
  for (const s of slugs) if (!I.readIssue(project, s)) die(`issues: no hay registro del issue ${s}`);
  const due = slugs.length
    ? slugs.map((s) => I.readIssue(project, s))
    : I.list(project).filter((r) => r.state !== 'cerrado' && (I.DONE.includes(r.state) || rescuesOf(project, r).length)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  if (!due.length) console.log('ningún issue entregado, subido o mergeado: nada por cerrar');
  let failed = false;
  for (const r of due) {
    if (write && !conCambios && rescuesOf(project, r).length) {
      failed = recover(project, r.slug) !== 0 || failed;
      continue;
    }
    if (['subido', 'mergeado'].includes(r.state)) {
      if (close(project, r.slug, write, conCambios) === 0) continue;
      // No lo cerró: si es porque el MR no está mergeado, queda borrar lo que sobra; si no, ya dijo qué faltó.
      const inside = r.worktree && exists(r.worktree.path) && here(r.worktree.path);
      if (inside || I.readIssue(project, r.slug).state === 'mergeado') {
        failed = true;
        continue;
      }
    }
    failed = clean(project, r.slug, write, conCambios) !== 0 || failed;
  }
  if (write) return failed ? 1 : 0;
  for (const p of unknown(project)) console.log(strange(p));
  if (due.length) console.log('siguiente: con el sí de la persona, cerrar --write lo hace todo, y cerrar <issue>... --write solo esos; --con-cambios solo si dijo que esos cambios se pierden');
  return 0;
}

function strange(p) {
  const t = sizeText(sized(p));
  return `no lo conozco: ${posix(p)}${t ? ` · ${t}` : ''}; decide tú si se borra`;
}

// list corre como solo leer (main): los rescates de un repo se leen una vez y no una por issue (lib/exec.js
// recuerda cada git). Con 40 issues y 15 rescates eran 640 git y 13 s (H12, 2026-12-14).
function listAll(project, json) {
  const all = I.list(project).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  if (json) return console.log(JSON.stringify(all, null, 2));
  if (!all.length) return console.log('sin issues registrados');
  for (const r of all) {
    const live = [...(r.sets || []).map((s) => s.path), ...(r.worktree ? [r.worktree.path] : []), ...(r.files || [])].filter(exists);
    const m = live.map(sized).reduce((a, x) => ({ bytes: a.bytes + x.bytes, whole: a.whole && x.whole }), { bytes: 0, whole: true });
    const saved = rescuesOf(project, r).length;
    console.log(`${r.slug} · ${r.state || 'sin estado'} · ${live.length ? `${live.length} cosa(s) en disco${sizeText(m) ? `, ${sizeText(m)}` : ''}` : 'nada en disco'}${saved ? ` · ${saved} rescate(s) de trabajo sin commitear sin su worktree` : ''}`);
  }
}

module.exports = { plan, clean, close, unknown, recover, cerrar, mergeados };

function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean' }, actual: { type: 'boolean' }, json: { type: 'boolean' }, mr: { type: 'string' }, repo: { type: 'string' }, 'con-cambios': { type: 'boolean' }, mergeados: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  } catch (e) {
    die(`issues: ${e.message}`);
  }
  const o = args.values;
  if (o.help) help(__filename);
  const usage = 'uso: issues.js cerrar [<slug>...] [--write] [--con-cambios] | cerrar --mergeados --write | list [--json] | clean <slug>|--actual [--write] [--con-cambios] | recover <slug> | unknown | state <slug>|--actual <estado> [--mr <ref>] [--repo <ruta>] | merged | close <slug> [--write]';
  const [mode, ...pos] = args.positionals;
  // El modo de solo leer lo pone este proceso cuando mira, nunca se hereda: heredado en un cierre que borra,
  // el registro no anotaría lo cerrado, no se traería origin y git repetiría respuestas viejas (2026-12-14).
  delete process.env[I.READ_ONLY];
  const project = requireProject();
  if (mode === 'cerrar') {
    if (o.actual || o.json || o.mr || o.repo || (o['con-cambios'] && !o.write)) die(usage);
    if (o.mergeados) {
      if (pos.length || !o.write || o['con-cambios']) die(usage);
      if (!mergeados(project).length) console.log('ningún issue mergeado que se pueda cerrar sin preguntar');
      process.exit(0);
    }
    // Mirar corre también sobre los proyectos reales de la persona y no escribe nada: el registro queda en
    // memoria (lib/issues.js), no se trae origin (lib/fetch.js), y git no refresca el índice al mirar el
    // estado de un worktree (GIT_OPTIONAL_LOCKS).
    if (!o.write) Object.assign(process.env, { [I.READ_ONLY]: '1', GIT_OPTIONAL_LOCKS: '0' });
    process.exit(cerrar(project, pos, o.write, o['con-cambios']));
  }
  if (o.mergeados) die(usage);
  if (mode === 'state') {
    const [slugArg, state, extra2] = o.actual ? [null, ...pos] : pos;
    if (extra2 || !state || !I.STATES.includes(state) || (!slugArg && !o.actual)) die(`${usage}\n  estados: ${I.STATES.join(', ')}`);
    const slug = slugArg || (I.current(project) || {}).slug;
    if (!slug) die('issues: no hay plan en la corrida; nombra el issue');
    if (o.mr) I.record(project, { mr: [{ repo: posix(ledger.mainCheckout(path.resolve(o.repo || process.cwd()))), ref: o.mr }] }, slug);
    const r = I.setState(project, state, o.mr ? `MR ${o.mr}` : null, slug);
    console.log(`${slug}: ${r ? r.state : 'sin registro'}`);
    return;
  }
  if (mode === 'merged') {
    const n = I.refreshMerged(project, { force: true, max: 50 });
    for (const r of I.list(project).filter((x) => ['subido', 'mergeado'].includes(x.state))) console.log(I.describe(r) || r.slug);
    if (!n) console.log('ningún MR por consultar');
    return;
  }
  if (mode === 'close') {
    if (pos.length !== 1 || o.actual) die(usage);
    // Sin --write también mira: no escribe nada, como cerrar (2026-12-14).
    if (!o.write) Object.assign(process.env, { [I.READ_ONLY]: '1', GIT_OPTIONAL_LOCKS: '0' });
    process.exit(close(project, pos[0], o.write));
  }
  if (mode === 'recover') {
    if (pos.length !== 1 || o.actual || o.write || o['con-cambios']) die(usage);
    process.exit(recover(project, pos[0]));
  }
  const [arg, extra] = pos;
  if (extra || !['list', 'clean', 'unknown'].includes(mode) || (mode === 'clean') === !(arg || o.actual) || (arg && o.actual)) die(usage);
  if ((o.write && mode !== 'clean') || (o.json && mode !== 'list') || o.mr || o.repo) die(usage);
  // list, unknown y clean sin --write solo leen: con el modo de solo leer, cada git se corre una vez.
  if (!o.write) Object.assign(process.env, { [I.READ_ONLY]: '1', GIT_OPTIONAL_LOCKS: '0' });
  if (mode === 'list') return listAll(project, o.json);
  if (mode === 'unknown') {
    const u = unknown(project);
    if (!u.length) return console.log('nada que no conozca');
    for (const p of u) console.log(strange(p));
    return;
  }
  const slug = arg || (I.current(project) || {}).slug;
  if (!slug) die('issues: no hay plan en la corrida; nombra el issue');
  if (o['con-cambios'] && mode !== 'clean') die(usage);
  process.exit(clean(project, slug, o.write, o['con-cambios']));
}

if (require.main === module) main();
