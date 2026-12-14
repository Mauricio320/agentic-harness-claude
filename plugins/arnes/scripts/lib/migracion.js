#!/usr/bin/env node
// La migración de la 0.9.0 (paso 1.9 de docs/CAMBIOS-AUDITORIA-0.8.11.md, 2026-12-14). Hasta la 0.8.11 un
// ajuste aprobado reescribía el .claude/harness.json versionado del checkout principal, y carry lo copiaba
// a cada worktree (lib/config-propia.js, que ya no existe). En las máquinas de la persona quedaron 31
// worktrees en un proyecto y 38 en otro, muchos con una copia vieja, y en un repo 13 de 19 rescates
// guardaban como único archivo esa copia. Con la 0.9.0 lo aprobado vive fuera del árbol (lib/ajustes.js),
// y esas copias cuentan como trabajo sin commitear: frenan el cierre de worktrees ya fusionados.
//
// Corre una vez por repo, al arrancar la primera sesión con esta versión (hooks/session-start.js), sea en
// el checkout principal o en un worktree, y antes de la poda de los ajustes. Repos: el de la raíz del
// proyecto (también el repo de carpeta) y cada repo de adentro con manifiesto, cada uno por su checkout
// principal. Por repo, en este orden:
//   1. Antes de tocar nada, cada harness.json modificado que encuentra se copia tal cual a
//      <.git común>/arnes/antes/ (lib/ajustes.js keepCopy): una corrida cortada a la mitad se repite sin
//      perder nada, y una copia igual no se escribe dos veces.
//   2. Checkout principal: si el manifiesto versionado difiere de HEAD (en el árbol o en el stage) y es
//      JSON, de diff(HEAD, árbol) se guarda como un ajuste «migrado de la versión anterior» SOLO lo que
//      agrega o fija un valor simple: add, y set cuyo valor no es una lista ni reemplaza una lista o un
//      objeto. Lo que quita (remove, unset) o reemplaza una lista no se migra, tampoco un comando cambiado
//      por otro bajo commands (un add con un remove en la misma ruta): el ajuste viaja en la
//      entrega siguiente, y una copia vieja a la que le faltan líneas se las borraría al equipo (57995e1b,
//      unas 250 líneas). Si con lo migrado la configuración no valida, no se migra nada. El archivo vuelve a
//      HEAD (árbol y stage). Con marcas de conflicto o sin ser JSON, vuelve a HEAD y se dice. Uno sin
//      versionar no se toca.
//   3. Worktrees de ese repo bajo una carpeta .claude/worktrees/ (git worktree list desde el principal; en
//      una carpeta multi-repo, los de los repos de adentro viven dentro del worktree de la carpeta): un
//      manifiesto que difiere de su HEAD es una copia de carry y vuelve a HEAD, sin convertirse en ajuste
//      (su diferencia mezcla el ajuste con lo que el equipo agregó después). Una copia sin versionar, si
//      el principal tiene la suya, se quita: tapaba la del principal (manifest.js sourceOf). Un worktree
//      cuya carpeta ya no existe se salta.
//   4. Rescates refs/arnes/rescate/* cuyo único archivo es .claude/harness.json: se guarda ese archivo en
//      antes/ y se borra el ref. Uno con cualquier otro archivo no se toca.
//   5. La marca en el almacén del repo (meta.migracion = { fecha, version, pendientes }) y una línea para
//      el arranque, solo si hizo algo.
// Solo escribe el .claude/harness.json de un checkout (con git checkout HEAD --, nunca con contenido
// propio; la copia sin versionar de un worktree se borra), el almacén con sus copias y el borrado de esos
// refs. No borra carpetas ni ramas, no recorre node_modules (son junctions al principal), no toca el stage
// de otros archivos.
// Un checkout con un merge, un rebase, un cherry-pick o un revert en curso no se toca, y se dice. El repo
// queda marcado igual, con ese checkout en pendientes: los arranques siguientes miran solo esos, sin lanzar
// git mientras sigan en curso (se ve en su carpeta de git), y lo migran cuando terminan. Un checkout en que
// git falló (un index.lock de otra sesión) queda pendiente igual.
// Con la marca puesta y sin pendientes, el arranque solo lee el almacén. Si no alcanza a terminar un repo
// antes del plazo (deadline), ese repo no queda marcado y el arranque siguiente lo retoma.
//
// Uso: node migracion.js mirar    desde la raíz de un proyecto: imprime lo que haría por repo (qué archivos
//                                 volverían a git, qué ajuste guardaría con sus operaciones, qué no migraría,
//                                 qué rescates borraría) y no escribe nada: ni archivos, ni el índice (git
//                                 status corre con --no-optional-locks), ni el almacén, ni refs, ni la
//                                 timeline, ni la marca
//      node migracion.js migrar   la corre como el arranque, sin plazo, e imprime su línea
// Exit: 0 hecho · 2 uso inválido o sin manifiesto subiendo desde el cwd

'use strict';

const fs = require('fs');
const path = require('path');
const exec = require('./exec.js');
const ajustes = require('./ajustes.js');
const { loadProject, validate, MANIFEST, posix } = require('./manifest.js');
const { list: worktreeList, key, inside } = require('./worktree-nativo.js');
const { PREFIX } = require('./rescate.js');

const OWN = posix(MANIFEST);
const DETALLE = 'migrado de la versión anterior';
const UNDER_WORKTREES = /[\\/]\.claude[\\/]worktrees[\\/]/i;
const UNMERGED = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
// SQUASH_MSG (2026-12-14): un git merge --squash a medio commitear deja en el stage el harness.json del
// otro lado, sin MERGE_HEAD. Migrarlo lo volvería a HEAD y lo sacaría del commit del squash.
const EN_CURSO = [
  ['MERGE_HEAD', 'un merge'],
  ['SQUASH_MSG', 'un merge --squash'],
  ['REBASE_HEAD', 'un rebase'],
  ['rebase-merge', 'un rebase'],
  ['rebase-apply', 'un rebase'],
  ['CHERRY_PICK_HEAD', 'un cherry-pick'],
  ['REVERT_HEAD', 'un revert'],
];

const isObj = (v) => v !== null && typeof v === 'object';
const lf = (t) => String(t).replace(/\r\n/g, '\n');

function version() {
  try {
    return require('../../.claude-plugin/plugin.json').version;
  } catch {
    return null;
  }
}

function parse(text) {
  try {
    return { data: JSON.parse(String(text).replace(/^﻿/, '')) };
  } catch (e) {
    return { error: e.message };
  }
}

function readBuf(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// ---------- repos y checkouts, sin lanzar git ----------

// El checkout principal del repo de root: la carpeta que contiene su .git común (lib/ajustes.js storePath).
// null si root no es un repo, o su git común no es una carpeta .git (un submódulo).
function mainOf(root) {
  if (!root) return null;
  const common = path.dirname(path.dirname(ajustes.storePath(root)));
  return path.basename(common).toLowerCase() === '.git' ? path.dirname(common) : null;
}

// La carpeta de git de ese checkout: .git, o la que dice el archivo .git de un worktree.
function gitDirOf(dir) {
  const dotgit = path.join(dir, '.git');
  try {
    if (fs.statSync(dotgit).isDirectory()) return dotgit;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    return m ? path.resolve(dir, m[1]) : null;
  } catch {
    return null;
  }
}

// ¿Qué hay en curso en ese checkout? Se mira en su propia carpeta de git, no en la común.
function enCurso(dir) {
  const g = gitDirOf(dir);
  const hit = g && EN_CURSO.find(([f]) => fs.existsSync(path.join(g, f)));
  return hit ? hit[1] : null;
}

// Los checkouts principales de los repos del proyecto: la raíz y cada repo con manifiesto. En un worktree,
// también los del proyecto del checkout principal, porque un repo de adentro que este worktree no trajo
// tiene igual sus worktrees y sus rescates.
function reposOf(project) {
  const roots = (p) => [p.root, ...(p.workspaces || []).filter((ws) => ws.manifest).map((ws) => ws.repo)];
  const all = roots(project);
  const top = mainOf(project.root);
  if (top && key(top) !== key(project.root)) {
    const mp = loadProject(top);
    if (mp) all.push(...roots(mp));
  }
  const out = new Map();
  for (const r of all) {
    const m = mainOf(r);
    if (m && !out.has(key(m))) out.set(key(m), m);
  }
  return [...out.values()];
}

// ---------- examinar ----------

function statusOf(dir) {
  const r = exec.git(dir, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', OWN]);
  if (r.status !== 0) return { error: exec.firstLine(r.stderr) || 'git no pudo leer el estado' };
  const line = exec.lines(r.stdout).find((l) => l.slice(3).replace(/^"|"$/g, '') === OWN);
  return { xy: line ? line.slice(0, 2) : null };
}

// Lo que se migra de la diferencia del principal: lo que agrega o fija un valor simple. Un set que
// reemplaza una lista o un objeto también quita (las rutas que el valor viejo tenía y el nuevo no).
// Bajo commands una lista es una serie de comandos en orden, no un conjunto: un add con un remove en la
// misma ruta es un comando cambiado por otro, y migrar solo el add dejaría correr los dos (2026-12-14:
// typecheck pasaba de «tsc --noEmit» a «npx tsc --noEmit»). Fuera de commands, el add pasa igual.
const enCommands = (p) => p.includes('commands');
const reemplaza = (ops) => (o) => o.op === 'add' && enCommands(o.path) && ops.some((x) => x.op === 'remove' && JSON.stringify(x.path) === JSON.stringify(o.path));
const migrable = (head, ops) => (o) => (o.op === 'add' && !reemplaza(ops)(o)) || (o.op === 'set' && !Array.isArray(o.value) && !isObj(ajustes.get(head, o.path)));

// Un checkout → el paso: { dir, principal, estado, ... }
//   estado: nada · falta · en-curso (op) · error (error) · modificado · conflicto · suelto
//   tree, staged: el contenido a copiar (staged solo si difiere del árbol y de HEAD)
//   en el principal modificado: head (datos), ajuste (operaciones), noMigradas, noJson, invalida
function examine(c, main) {
  const file = path.join(c.dir, MANIFEST);
  if (!fs.existsSync(c.dir)) return { ...c, estado: 'falta' };
  const op = enCurso(c.dir);
  if (op) return { ...c, estado: 'en-curso', op };
  const s = statusOf(c.dir);
  if (s.error) return { ...c, estado: 'error', error: s.error };
  const xy = s.xy;
  if (!xy) return { ...c, estado: 'nada' };
  if (xy === '??') {
    // Sin versionar: en el principal es su configuración y no se toca; en un worktree es una copia de
    // carry que tapa la del principal, si el principal tiene una.
    if (c.principal || !fs.existsSync(path.join(main, MANIFEST))) return { ...c, estado: 'nada' };
    const tree = readBuf(file);
    return tree ? { ...c, estado: 'suelto', tree } : { ...c, estado: 'nada' };
  }
  const conflicto = UNMERGED.has(xy);
  if (!conflicto && (xy.includes('D') || xy[0] === 'A')) return { ...c, estado: 'nada' }; // borrado, o nuevo en el stage
  const head = exec.git(c.dir, ['show', `HEAD:./${OWN}`]);
  if (head.status !== 0) return { ...c, estado: 'nada' };
  const tree = readBuf(file);
  let staged = null;
  if (!conflicto && 'MT'.includes(xy[0])) {
    const st = exec.git(c.dir, ['show', `:./${OWN}`]);
    if (st.status === 0 && lf(st.stdout) !== lf(head.stdout) && (!tree || lf(st.stdout) !== lf(tree.toString('utf8')))) staged = Buffer.from(st.stdout, 'utf8');
  }
  const step = { ...c, estado: conflicto ? 'conflicto' : 'modificado', tree, staged };
  if (!c.principal) return step;
  const h = parse(head.stdout);
  if (h.error) return { ...c, estado: 'error', error: `el ${OWN} de HEAD no se puede leer (${h.error}); no lo toco` };
  step.head = h.data;
  const t = conflicto || !tree ? { error: 'en conflicto' } : parse(tree.toString('utf8'));
  if (t.error) {
    step.noJson = true;
    return step;
  }
  const ops = ajustes.diff(h.data, t.data);
  const keep = ops.filter(migrable(h.data, ops));
  step.noMigradas = ops.filter((o) => !keep.includes(o));
  step.ajuste = keep;
  if (keep.length && validate(ajustes.apply(h.data, keep).data).length && !validate(h.data).length) {
    step.invalida = keep;
    step.ajuste = [];
  }
  return step;
}

// Los rescates del repo: [{ sha, ref, name, files }], con una sola llamada a git para todos los archivos.
function rescatesOf(main) {
  const r = exec.git(main, ['for-each-ref', '--format=%(objectname) %(refname)', PREFIX]);
  const refs = exec.lines(r.stdout).map((l) => {
    const [sha, ref] = l.split(' ');
    return { sha, ref, name: ref.slice(PREFIX.length) };
  });
  if (!refs.length) return [];
  const shas = [...new Set(refs.map((x) => x.sha))];
  const log = exec.git(main, ['log', '--no-walk=unsorted', '--name-only', '--no-renames', '--format=@@%H', ...shas]);
  const files = new Map();
  let cur = null;
  for (const l of exec.lines(log.stdout)) {
    if (l.startsWith('@@')) files.set((cur = l.slice(2)), []);
    else if (cur) files.get(cur).push(l.trim());
  }
  return refs.map((x) => ({ ...x, files: files.get(x.sha) || null }));
}

// ---------- un repo ----------

const toDo = (s) => ['modificado', 'conflicto', 'suelto'].includes(s.estado);

// El plan de un repo, y con mirar en false lo ejecuta. → { main, antes, marca, pasos, worktrees, rescates,
// borrables, guardados, copias, errores, incompleto, changed }
function repo(main, opts) {
  const now = opts.now || new Date();
  const out = { main, antes: ajustes.antesDir(main), marca: null, pasos: [], worktrees: 0, rescates: 0, borrables: [], guardados: 0, copias: [], errores: [], incompleto: false, changed: false };
  const store = ajustes.load(main);
  if (store.error) {
    out.errores.push(`${store.error}; no migro este repo`);
    return out;
  }
  const marca = store.meta.migracion || null;
  out.marca = marca;
  let checkouts;
  if (marca) {
    // Ya corrió: solo los pendientes. Mientras sigan en curso, sin lanzar git.
    const pend = Array.isArray(marca.pendientes) ? marca.pendientes : [];
    if (!pend.length) return out;
    checkouts = pend.map((p) => ({ dir: path.resolve(p), principal: key(p) === key(main) }));
  } else {
    if (Date.now() > opts.deadline) {
      out.incompleto = true;
      return out;
    }
    const wts = worktreeList(main).slice(1).filter((w) => UNDER_WORKTREES.test(w.path) && !w.prunable && fs.existsSync(w.path));
    out.worktrees = wts.length;
    checkouts = [{ dir: main, principal: true }, ...wts.map((w) => ({ dir: w.path, principal: false }))];
  }
  for (const c of checkouts) {
    if (marca && fs.existsSync(c.dir) && enCurso(c.dir)) {
      out.pasos.push({ ...c, estado: 'en-curso', op: enCurso(c.dir), sigue: true });
      continue;
    }
    if (Date.now() > opts.deadline) {
      out.incompleto = true;
      return out;
    }
    out.pasos.push(examine(c, main));
  }
  let rescates = [];
  if (!marca) {
    if (Date.now() > opts.deadline) {
      out.incompleto = true;
      return out;
    }
    rescates = rescatesOf(main);
    out.rescates = rescates.length;
    for (const x of rescates.filter((y) => y.files && y.files.length === 1 && y.files[0] === OWN)) {
      const shown = exec.git(main, ['show', `${x.sha}:${OWN}`]);
      if (shown.status === 0) out.borrables.push({ ...x, content: Buffer.from(shown.stdout, 'utf8') }); // sin él, el rescate lo borraba: no se toca
    }
  }
  if (opts.mirar) return out;

  // 1. Las copias, antes de tocar nada.
  try {
    for (const s of out.pasos.filter(toDo)) {
      if (s.tree) out.copias.push(ajustes.keepCopy(s.dir, s.tree).file);
      if (s.staged) out.copias.push(ajustes.keepCopy(s.dir, s.staged, `${ajustes.origenOf(s.dir)}-stage`).file);
    }
    for (const x of out.borrables) out.copias.push(ajustes.keepCopy(main, x.content, `rescate-${x.name}`).file);
  } catch (e) {
    out.errores.push(`no pude guardar las copias en ${posix(out.antes)} (${e.message}); no toqué nada`);
    return out;
  }
  // 2 y 3. El ajuste del principal y los archivos de vuelta a git.
  for (const s of out.pasos.filter(toDo)) {
    if (s.principal && s.ajuste && s.ajuste.length) {
      const prev = JSON.stringify(ajustes.load(main).ajustes);
      const saved = ajustes.record(main, { detalle: DETALLE, local: false, fecha: now.toISOString(), ops: s.ajuste }, s.head);
      if (JSON.stringify(saved.ajustes) !== prev) out.guardados++;
    }
    let ok;
    if (s.estado === 'suelto') {
      try {
        fs.rmSync(path.join(s.dir, MANIFEST));
        ok = true;
      } catch (e) {
        s.error = e.message;
      }
    } else {
      const r = exec.git(s.dir, ['checkout', '-q', 'HEAD', '--', OWN]);
      ok = r.status === 0;
      if (!ok) s.error = exec.firstLine(r.stderr) || 'git checkout falló';
    }
    s.hecho = Boolean(ok);
    if (ok) out.changed = true;
  }
  // 4. Los rescates de un solo archivo.
  for (const x of out.borrables) {
    const r = exec.git(main, ['update-ref', '-d', x.ref, x.sha]);
    x.hecho = r.status === 0;
  }
  // 5. La marca, con lo que quedó pendiente.
  const pendientes = out.pasos.filter((s) => s.estado === 'en-curso' || s.estado === 'error' || (toDo(s) && !s.hecho)).map((s) => posix(s.dir));
  const meta = marca ? { ...marca, pendientes } : { fecha: now.toISOString(), version: version(), pendientes };
  if (!marca || JSON.stringify(marca.pendientes || []) !== JSON.stringify(pendientes)) {
    // Con el almacén tomado: otra sesión puede estar guardando un ajuste en este momento (2026-12-14).
    ajustes.update(main, (fresh) => (fresh.error ? null : { ...fresh, meta: { ...fresh.meta, migracion: meta } }));
  }
  return out;
}

// ---------- todo el proyecto ----------

// → { repos: [lo de repo()], line, changed }
function migrar(project, opts = {}) {
  const o = { mirar: false, deadline: Infinity, now: new Date(), ...opts };
  const repos = [];
  for (const main of reposOf(project)) {
    try {
      repos.push(repo(main, o));
    } catch (e) {
      repos.push({ main, antes: ajustes.antesDir(main), pasos: [], borrables: [], copias: [], errores: [String(e.message).split('\n')[0]], incompleto: true, guardados: 0 });
    }
  }
  return { repos, line: o.mirar ? null : lineOf(repos, project.root), changed: repos.some((r) => r.changed) };
}

// El arranque: la migración con su plazo, y una nota en la timeline si hizo algo. Nunca lanza.
function arranque(project, opts = {}) {
  try {
    const r = migrar(project, opts);
    if (r.line) {
      try {
        require('./timeline.js').append(project.root, { event: 'note', stage: 'ajuste', result: 'migrado', detail: r.line });
      } catch {
        /* anotar nunca frena el arranque */
      }
    }
    return r;
  } catch (e) {
    return { repos: [], line: null, changed: false, error: e.message };
  }
}

// ---------- en palabras ----------

const plural = (n, one, many) => (n === 1 ? one : many.replace('#', n));
const joined = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}` : xs[0] || '');
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function labelOf(s, base, main) {
  if (s.principal) return path.basename(main);
  return inside(s.dir, base) ? posix(path.relative(base, s.dir)) : posix(s.dir);
}

// La línea del arranque: qué hizo y dónde quedaron las copias, en palabras y corta, para quien no conoce
// git (2026-12-14: la primera versión hablaba de checkout principal, rescates y listas). null si no hizo
// nada.
function lineOf(repos, base) {
  const hechos = repos.flatMap((r) => r.pasos.filter((s) => s.hecho).map((s) => ({ ...s, main: r.main })));
  const n = hechos.length;
  const m = hechos.filter((s) => !s.principal).length;
  const k = repos.reduce((a, r) => a + r.guardados, 0);
  const borrados = repos.reduce((a, r) => a + r.borrables.filter((x) => x.hecho).length, 0);
  const noMig = hechos.reduce((a, s) => a + (s.noMigradas || []).length, 0);
  const invalidas = hechos.reduce((a, s) => a + (s.invalida || []).length, 0);
  const noJson = hechos.filter((s) => s.noJson);
  const enCursoNuevo = repos.flatMap((r) => r.pasos.filter((s) => s.estado === 'en-curso' && !s.sigue).map((s) => ({ ...s, main: r.main })));
  const fallas = repos.flatMap((r) => [...r.errores, ...r.pasos.filter((s) => s.error).map((s) => `${labelOf(s, base, r.main)}: ${s.error}`)]);
  const incompleto = repos.some((r) => r.incompleto);
  if (!n && !borrados && !k && !enCursoNuevo.length && !fallas.length && !incompleto) return null;
  const v = version();
  const out = [`arnés${v ? ` ${v}` : ''}: lo que apruebas de la configuración ya no cambia el archivo harness.json.`];
  const acts = [];
  if (n) {
    const donde = m === n ? ` en ${plural(m, 'un worktree', '# worktrees')}` : m ? ` (${m} en worktrees)` : '';
    acts.push(`dejé como en el repositorio ${plural(n, '1 copia vieja', '# copias viejas')} de ese archivo${donde}`);
  }
  if (k) acts.push(`guardé aparte ${plural(k, '1 ajuste', '# ajustes')} con lo que ${k === 1 ? 'agregaba' : 'agregaban'}`);
  if (borrados) acts.push(`borré ${plural(borrados, '1 respaldo que solo tenía ese archivo', '# respaldos que solo tenían ese archivo')}`);
  const dirs = [...new Set(repos.filter((r) => r.copias.length).map((r) => posix(r.antes)))];
  if (acts.length) out.push(`${upper(joined(acts))}${dirs.length ? `; hay copia de todo en ${joined(dirs)}` : ''}.`);
  if (noMig) out.push(`${plural(noMig, '1 cambio que quitaba o reemplazaba algo no pasó', '# cambios que quitaban o reemplazaban algo no pasaron')} al ajuste: vale lo del repositorio, y la copia ${noMig === 1 ? 'lo' : 'los'} guarda.`);
  if (invalidas) out.push(`${plural(invalidas, '1 cambio no pasó', '# cambios no pasaron')} al ajuste porque dejaba${invalidas === 1 ? '' : 'n'} la configuración inválida; la copia ${invalidas === 1 ? 'lo' : 'los'} guarda.`);
  if (noJson.length) out.push(`El de ${joined(noJson.map((s) => labelOf(s, base, s.main)))} no se podía leer (¿un conflicto de git?) y quedó como en el repositorio.`);
  if (enCursoNuevo.length) out.push(`No toqué ${joined(enCursoNuevo.map((s) => `${labelOf(s, base, s.main)} (tiene ${s.op} a medias)`))}; lo hago cuando ${enCursoNuevo.length === 1 ? 'termine' : 'terminen'}.`);
  if (fallas.length) out.push(`No pude con ${joined(fallas.slice(0, 3))}; lo reintento en el próximo arranque.`);
  if (incompleto) out.push('No alcancé a revisar todo; sigo en el próximo arranque.');
  return out.join(' ');
}

// Lo que haría, por repo, para el modo mirar.
function report(result, base) {
  const out = ['modo mirar: no escribe nada (ni archivos, ni el índice, ni el almacén, ni refs, ni la timeline)'];
  let total = { files: 0, wts: 0, ajustes: 0, rescates: 0 };
  for (const r of result.repos) {
    out.push(`repo ${path.basename(r.main)} · ${posix(r.main)}`);
    for (const e of r.errores) out.push(`  no lo migraría: ${e}`);
    if (r.marca) {
      const pend = (r.marca.pendientes || []).length;
      out.push(`  ya migrado el ${String(r.marca.fecha || '').slice(0, 10)}${r.marca.version ? ` con la ${r.marca.version}` : ''}${pend ? `; quedan pendientes ${pend}` : '; nada que hacer'}`);
    }
    const p = r.pasos.find((s) => s.principal);
    if (p && toDo(p)) {
      out.push(`  checkout principal: el ${OWN} difiere de HEAD; volvería a git, con una copia en antes/`);
      if (p.noJson) out.push('    no es JSON (¿marcas de conflicto?): no guardaría ajuste');
      if (p.ajuste && p.ajuste.length) out.push(`    guardaría un ajuste «${DETALLE}»:`, ...ajustes.changeText(p.head, p.ajuste).map((l) => `      ${l}`));
      if (p.invalida) out.push('    no guardaría ajuste: con él la configuración no valida', ...ajustes.changeText(p.head, p.invalida).map((l) => `      ${l}`));
      if (p.noMigradas && p.noMigradas.length) out.push('    no migraría (quita líneas, reemplaza una lista o cambia un comando; queda en la copia):', ...ajustes.changeText(p.head, p.noMigradas).map((l) => `      ${l}`));
      if (p.staged) out.push('    el stage también difiere: lo copiaría aparte');
      total.files++;
      if (p.ajuste && p.ajuste.length) total.ajustes++;
    } else if (p && p.estado === 'nada') out.push(`  checkout principal: el ${OWN} está como en git, o no está versionado; no lo tocaría`);
    const wts = r.pasos.filter((s) => !s.principal);
    const back = wts.filter((s) => toDo(s) && s.estado !== 'suelto');
    const loose = wts.filter((s) => s.estado === 'suelto');
    if (!r.marca) out.push(`  worktrees bajo .claude/worktrees: ${r.worktrees}; volverían a git ${back.length}:`);
    for (const s of back) out.push(`    ${labelOf(s, base, r.main)}${s.estado === 'conflicto' ? ' (en conflicto)' : ''}`);
    if (loose.length) out.push(`  quitaría ${loose.length} copia(s) sin versionar que tapan la del checkout principal:`, ...loose.map((s) => `    ${labelOf(s, base, r.main)}`));
    for (const s of r.pasos.filter((x) => x.estado === 'en-curso')) out.push(`  no tocaría ${labelOf(s, base, r.main)}: ${s.op} en curso`);
    for (const s of r.pasos.filter((x) => x.estado === 'error')) out.push(`  no pude leer ${labelOf(s, base, r.main)}: ${s.error}`);
    if (!r.marca) out.push(`  rescates: ${r.rescates}; borraría ${r.borrables.length} que solo guarda${r.borrables.length === 1 ? '' : 'n'} ${OWN}${r.borrables.length ? `: ${r.borrables.map((x) => x.name).join(', ')}` : ''}`);
    if (r.incompleto) out.push('  no alcanzó a terminar');
    out.push(`  copias en ${posix(r.antes)}`);
    total = { files: total.files + back.length + loose.length, wts: total.wts + back.length + loose.length, ajustes: total.ajustes, rescates: total.rescates + r.borrables.length };
  }
  out.push(`total: volverían a git ${total.files} harness.json (${total.wts} en worktrees), ${total.ajustes} ajuste(s) nuevo(s), ${total.rescates} rescate(s) borrado(s)`);
  return out.join('\n');
}

module.exports = { DETALLE, migrar, arranque, reposOf, mainOf, enCurso, lineOf, report };

function main() {
  const { help, die } = exec;
  const mode = process.argv[2];
  if (!mode || mode === '--help' || mode === '-h') help(__filename);
  if (mode !== 'mirar' && mode !== 'migrar') die('uso inválido; ver --help');
  const project = loadProject(process.cwd());
  if (!project) die(`sin manifiesto: no hay ${OWN} subiendo desde ${process.cwd()}`);
  if (mode === 'mirar') {
    console.log(report(migrar(project, { mirar: true }), project.root));
    process.exit(0);
  }
  const r = arranque(project);
  console.log(r.line || 'nada que migrar');
  process.exit(0);
}

if (require.main === module) main();
