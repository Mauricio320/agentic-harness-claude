#!/usr/bin/env node
// Lo determinista de /arnes:ship (docs/PLAN.md §6.3), sobre los workspaces adoptables con tocados
// respecto de HEAD. ship se vale solo: resuelve lo que falta y se detiene solo por tres razones.
//   check   clasifica lo que encuentra. Lo que ship resuelve solo ("resultado: FALTA RESOLVER", con una
//           línea por cosa, en el orden en que se resuelven): integrar un worktree del registro del
//           issue (worktree-ledger.js, con las líneas de `pending --target`), verificar un workspace
//           sin bandera vigente o con una de otro HEAD o contenido, y revisar si la revisión falta o es
//           de otro contenido. Lo que lo detiene ("resultado: SE DETIENE", y el bloque "para la
//           persona" de lib/entrega.js, textual): el gate en rojo para el contenido de ahora (la
//           última corrida de ci-gate, gate-flag.js readLast), una revisión de este contenido con
//           bloqueantes, o riskPaths tocadas que irían a la rama por defecto sin MR
//           (integration.merge "local") sin que una persona las haya revisado (/arnes:ship --revisado
//           <nombre>, que anota UserPromptSubmit). Un archivo que no debe entrar (.env, logs) no frena:
//           se queda fuera del commit. Sin nada que commitear, si la rama tiene commits sin subir,
//           entregar es el push ("resultado: LISTO PARA SUBIR"). Imprime además el orden de commit (los que
//           proveen contrato antes que los que lo consumen), el prefijo de rama del manifiesto y la
//           rama propuesta, las riskPaths tocadas,
//           si la línea base de tests cambia (entonces el asunto lleva gates:) y lo que el repo dice
//           de su convención de commits: archivos de commitlint, CLAUDE.md y los últimos asuntos de
//           la rama por defecto, y cuántos pasos trae la prueba manual del plan (## Prueba manual),
//           que van al cuerpo del MR
//   branch  crea o reutiliza <rama> en cada uno, en el orden de commit, con el prefijo delante si
//           falta. Nunca mueve un HEAD: si <rama> ya existe en otro commit, se niega, porque
//           cambiarse vencería la bandera
//   stage   git add de los tocados y los borrados de <ws>, sin shell; un archivo que no debe entrar se
//           queda fuera, y lo dice. Dice también la configuración aprobada que viajará en el commit, que
//           deliver --commit escribe justo antes de commitear
//   committed  después del commit de <ws>: el blob de HEAD de cada archivo de la bandera que entró
//           al commit es el que ella verificó. Un hook pre-commit que reescribe (eslint --fix de
//           lint-staged) cambiaría lo commiteado sin que el arnés se entere: FALLA con los archivos,
//           y decide la persona. Un archivo que solo cambió sus fines de línea, como los normaliza git,
//           no es falla. Un tocado que quedó fuera del commit es una nota, nunca una falla
//   merge start|finish|abort
//           con integration.merge "local", para quien trabaja solo y sin QA: sin MR. start, en cada repo
//           cuya rama del issue tiene commits fuera de la por defecto, se para en la por defecto sin
//           moverla (HEAD suelto) y mergea la rama del issue con --no-ff; el merge se verifica con el
//           base en su primer padre (HEAD^1). finish adelanta la rama por defecto a ese merge (con
//           fast-forward en el checkout que la tiene, o moviendo su ref si nadie la tiene) y vuelve a
//           la rama del issue; abort vuelve sin tocar nada. Un conflicto deja todo como estaba y lo
//           dice como una persona. El push de la rama por defecto lo hace la skill, con un sí
// Sin contract en ningún workspace, check avisa que el orden de commit es el del manifiesto.
//   deliver [--rama <r>] [--solo-commit]
//           la primera transición de /arnes:ship en una llamada: anota start ship, corre check y lo
//           deja en el informe de la entrega. Si falta resolver, se detiene o no hay nada que entregar,
//           lo dice y para; listo, crea o reutiliza la rama (--rama, o la del issue, que es la actual)
//           y hace el stage de cada workspace en el orden de commit, y pide el mensaje de cada commit en
//           .tmp/harness/ship/mensajes.json: { "<ws>": { asunto, cuerpo, mr?: { titulo, descripcion } } }
//   deliver --commit
//           commitea cada workspace en su orden con su mensaje, solo con su verificación vigente (la
//           misma regla del guard para un git commit); deja en el informe el log --stat; comprueba lo
//           commiteado (committed) y, salvo con --solo-commit o con el merge local, arma el título y el
//           cuerpo de cada MR (zona de riesgo, qué cambia, criterios y prueba manual del plan, verify con
//           la frase y la línea de pruebas, la revisión y los enlaces a los otros repos) y dice la
//           pregunta del push, con una línea «pruebas: …» por repo antes: cuántos archivos cambiados
//           tienen una prueba que falla sin el cambio y cuáles quedaron sin demostrar, con su porqué
//           (lib/rojo.js, el resultado del paso en rojo solo si es del contenido que verificó la bandera,
//           medido contra HEAD y no contra el base de un merge; sin uno así, o si el paso no pudo medir
//           por algo del repo, no dice nada). No frena: es la decisión D3 del 2026-12-15
//   deliver --push
//           con una respuesta de la persona después del commit (la nota "respuesta" de
//           UserPromptSubmit): push de cada repo, nunca --force; abre cada MR con glab o gh si están
//           (el ejecutable, sin shell, para que el cuerpo pase entero) y enlaza los de los otros repos;
//           sin ellos, los cuerpos quedan en el informe para pegar. Deja el issue subido y anota end
//           ship. Con ese mismo sí cierra lo local, sin otra pregunta: borra lo que se creó para el
//           issue (issues.js clean --actual --write; el worktree de la sesión se borra saliendo de él)
//           y cierra los issues anteriores cuyo MR ya se mergeó (issues.js cerrar --mergeados). El MR
//           de GitLab se abre con --remove-source-branch: la rama remota la borra GitLab al mergear.
//           Con --dejar no borra lo del issue: la persona pidió conservar el worktree.
//           Sin MR (integration.merge "push", o --sin-mr y --a <rama> cuando la persona lo pide en su
//           mensaje): sube la rama del issue o, con destino (--a, o integration.targetBranch), la lleva
//           a esa rama como avance directo; no abre MR, el issue queda subido con lo que se hizo y lo
//           del issue se queda. El end ship ok anota los archivos entregados (entregados), que después
//           se retocan sin plan nuevo (lib/timeline.js retouchable)
//   deliver --sin-push
//           la persona no quiso subir: end ship ok, "commit sin push"
// Uso: node ship.js deliver [--rama <r>] [--solo-commit] | deliver --commit | deliver --push [--dejar] [--sin-mr] [--a <rama>] | deliver --sin-push
//      node ship.js check
//      node ship.js branch <rama>
//      node ship.js stage <ws>
//      node ship.js committed <ws>
//      node ship.js merge start|finish|abort
// Exit: 0 listo · 1 falta resolver (ship lo resuelve), nada que entregar, committed: el commit no
//       es lo verificado, o deliver que no pudo seguir (el motivo en stdout) · 2 uso inválido, sin
//       manifiesto, sin bandera o git falló · 3 se detiene: el gate en rojo, bloqueantes o una zona de
//       riesgo sin revisión humana

'use strict';

const fs = require('fs');
const path = require('path');
const { requireProject, selectWorkspaces, harnessDir, posix, MANIFEST } = require('./lib/manifest.js');
const { matchAny } = require('./lib/glob.js');
const { git, lines, firstLine, help, die } = require('./lib/exec.js');
const { refExists, unmerged } = require('./lib/branches.js');
const { list: worktreeList } = require('./lib/worktree-nativo.js');
const { touched, deleted, ahead } = require('./touched-files.js');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { checkFlag, flagPath, readLast } = require('./gate-flag.js');
const { checkReview, RISK } = require('./review.js');
const { append, read, tasks, deliveredAt, deliveredHeads } = require('./lib/timeline.js');
const { parseArgs } = require('util');
const { informe } = require('./informe.js');
const I = require('./lib/issues.js');
const entrega = require('./lib/entrega.js');
const { baselinePath, knownPath } = require('./test-baseline.js');
const { suspicious } = require('./hooks/guard.js');
const { configRoot } = require('./lib/configuracion.js');
const OWN = posix(MANIFEST);
const ledger = require('./worktree-ledger.js');
const { nativeWorktree, nativeRoot, key } = require('./lib/worktree-nativo.js');
const { readPlan, section, slugOf, unconfirmed, DEV } = require('./lib/plan.js');
const { estado } = require('./lib/ejemplos.js');
const { plan: publication, publish, devolver, podar } = require('./lib/ajustes-git.js');
const ajustes = require('./lib/ajustes.js');
const rojo = require('./lib/rojo.js');

// La configuración del proyecto (lib/configuracion.js) no entra al commit de un issue salvo que esté
// versionada en el repo y la persona haya aprobado su ajuste en esta entrega (ajuste.js aprueba).
// Desde la 0.9.0 (2026-12-14) esto vale solo para settings*.json, rules/ y hooks/, que aprobar abre para
// Edit. El .claude/harness.json no: lo aprobado vive en el almacén (lib/ajustes.js) y viaja con
// lib/ajustes-git.js publish, solo lo que a la rama le falta. Antes ship subía el archivo entero del
// árbol, y en 57995e1b era una copia vieja que le quitaba a develop unas 250 líneas; una nota vieja que
// todavía nombre el manifiesto no lo vuelve a meter.
const isManifest = (f) => path.basename(f) === 'harness.json' && path.basename(path.dirname(f)) === '.claude';
function approvedAjusteSet(project) {
  if (!project) return new Set();
  const entries = read(project.root);
  const lastShip = entries.map((e) => e.stage === 'ship' && e.event === 'end' && e.result === 'ok').lastIndexOf(true);
  const slice = lastShip >= 0 ? entries.slice(lastShip + 1) : entries;
  const files = slice.filter((e) => e.stage === 'ajuste' && e.result === 'aprobado' && Array.isArray(e.archivos)).flatMap((e) => e.archivos).filter((f) => !isManifest(f));
  return new Set(files.map((f) => key(path.resolve(project.root, f))));
}

function trackedIn(dir, rel) {
  return git(dir, ['ls-files', '--error-unmatch', '--', rel]).status === 0;
}

// Lo que no entra a un commit: un .env o un log que el repo no versiona. Uno que el repo ya versiona
// (el .env.public.development de Next.js, que no lleva secretos) sí entra: quedaba fuera, y la persona
// lo commiteaba a mano (sesión del 2026-11-23 en academico). Leerlo sigue enmascarado.
const outOfCommit = (ws, f) => suspicious(f) && !trackedIn(ws.dir, f);

function approvedConfigAt(project, gitRoot, absPath) {
  const set = approvedAjusteSet(project);
  return set.has(key(absPath)) && trackedIn(gitRoot, posix(path.relative(gitRoot, absPath)));
}

const isConfig = (ws, f, project = null) => Boolean(configRoot(path.join(ws.dir, f))) && !(project && approvedConfigAt(project, ws.gitRoot, path.join(ws.dir, f)));
// 2026-12-14: decía «la commitea la persona si la quiere», y la persona terminaba corriendo git por un
// archivo del arnés. Lo aprobado del harness.json viaja solo (publish); lo demás se queda como está.
const CONFIG_OUT = 'la configuración que no se aprobó se queda fuera del commit, tal como está';

const COMMITLINT = ['commitlint.config.js', 'commitlint.config.cjs', 'commitlint.config.mjs', 'commitlint.config.ts', '.commitlintrc', '.commitlintrc.json', '.commitlintrc.yml', '.commitlintrc.yaml', '.commitlintrc.js'];

// Lo que el arnés deja en un repo y no es del issue: su configuración, el .worktreeinclude, la línea
// base y las fallas conocidas, más lo que nunca entra a un commit (.env, logs).
function harnessFile(ws, f, project = null) {
  const rel = (p) => posix(path.relative(ws.dir, p));
  return isConfig(ws, f, project) || f === '.worktreeinclude' || f === rel(baselinePath(ws)) || f === rel(knownPath(ws)) || outOfCommit(ws, f);
}

// Workspaces adoptables con tocados, en orden de commit: proveen contrato (back) → sin contrato →
// lo consumen (front). Dentro de cada grupo, el orden del manifiesto. Un workspace cuyos cambios son
// todos del arnés no se entrega: va a `left`, si se pasa, con sus archivos, que se quedan como están
// (2026-12-14: antes decía que los commiteaba la persona); antes se colaba en ship, pedía verificarse y revisarse, y el stage fallaba sin nada que commitear.
// Un repo cuyo único cambio es un ajuste aprobado tampoco (2026-12-14): el ajuste no está en el árbol, y
// viaja con la entrega siguiente de ese repo que sí lleve cambios (stage, lib/ajustes-git.js publish).
function shipping(project, left = null) {
  const rank = (ws) => (ws.contract && ws.contract.provides ? 0 : ws.contract && ws.contract.consumes ? 2 : 1);
  const out = [];
  for (const ws of project.workspaces.filter((w) => w.adoptable)) {
    const t = touched(ws, 'HEAD', project);
    if (t.error) die(`ship: ${t.error}`);
    const d = deleted(ws, 'HEAD');
    if (d.error) die(`ship: ${d.error}`);
    const all = [...t.files, ...d.files];
    if (all.length && all.every((f) => harnessFile(ws, f, project))) {
      if (left) left.push({ ws, files: all });
      continue;
    }
    if (all.length) out.push({ ws, files: t.files, gone: d.files });
  }
  return out.map((x, i) => ({ ...x, i })).sort((a, b) => rank(a.ws) - rank(b.ws) || a.i - b.i);
}

function branchOf(ws) {
  const r = git(ws.gitRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return r.status === 0 ? r.stdout.trim() : null;
}

function defaultOf(ws) {
  return ws.defaultBranch || 'main';
}

function prefixOf(project) {
  return (project.integration && project.integration.branchPrefix) || '';
}

function convention(ws) {
  const found = COMMITLINT.filter((f) => fs.existsSync(path.join(ws.gitRoot, f)));
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ws.gitRoot, 'package.json'), 'utf8'));
    if (pkg.commitlint) found.push('package.json (campo commitlint)');
  } catch {
    /* sin package.json */
  }
  const ref = [`origin/${defaultOf(ws)}`, defaultOf(ws)].find((r) => refExists(ws.gitRoot, r)) || 'HEAD';
  const log = git(ws.gitRoot, ['log', '--format=%s', '-n', '8', ref, '--']);
  const claude = path.join(ws.repo, 'CLAUDE.md');
  return { commitlint: found, claude: fs.existsSync(claude) ? claude : null, ref, subjects: lines(log.stdout) };
}

// Sin nada que commitear: los commits de la rama actual que no están en ningún remoto, por repo. Es
// lo que queda cuando la persona commiteó a mano, o cuando ship ya commiteó y falta subir.
function unpushed(project) {
  const seen = new Set();
  return project.workspaces
    .filter((w) => w.adoptable && !seen.has(w.gitRoot) && seen.add(w.gitRoot))
    .map((ws) => ({ ws, branch: branchOf(ws), remote: hasOrigin(ws), n: Number(git(ws.gitRoot, ['rev-list', '--count', 'HEAD', '--not', '--remotes', '--']).stdout.trim()) || 0 }))
    .filter((x) => x.n && x.branch && x.branch !== 'HEAD' && x.branch !== defaultOf(x.ws));
}

const hasOrigin = (ws) => git(ws.gitRoot, ['remote', 'get-url', 'origin']).status === 0;

const mergeMode = (project) => (project.integration && project.integration.merge) || 'mr';
// Con la entrega push (integration.merge "push"), la rama a la que se sube: targetBranch, o null para
// subir la rama del issue.
const pushTarget = (project) => (mergeMode(project) === 'push' && project.integration.targetBranch) || null;

// Cómo llega lo entregado, en la línea «entrega:» de check.
function deliveryLine(project) {
  const mode = mergeMode(project);
  if (mode === 'local') return 'merge local en la rama por defecto, sin MR (integration.merge)';
  if (mode === 'push') return `push sin MR (integration.merge), ${pushTarget(project) ? `a ${pushTarget(project)} como avance directo` : 'de la rama del issue'}; el worktree se queda`;
  return 'push y MR';
}

// La pregunta del push, que hace el modelo después del commit. Con MR, el sí también borra el worktree;
// sin MR (la entrega push, o lo que la persona pida en su mensaje: --sin-mr o --a <rama>), se queda.
function pushQuestion(project, shown = '') {
  const tail = 'si en vez del sí pide una corrección, no cierres la entrega: corrige, que el plan sigue aprobado, y vuelve a ship.js deliver; con un no, ship.js deliver --sin-push';
  if (mergeMode(project) === 'push') {
    const to = pushTarget(project) ? `a ${pushTarget(project)}, como avance directo` : 'la rama del issue';
    return `siguiente: pregunta a la persona, en un solo mensaje, si subes ${to}, sin MR${shown}, y dile que el worktree se queda para seguir; con su sí, ship.js deliver --push; si pide otro destino («súbelo a dev»), ship.js deliver --push --a <rama>; ${tail}`;
  }
  return `siguiente: pregunta a la persona, en un solo mensaje, si subes las ramas y abres los MR${shown}, y dile que con su sí también se borra el worktree de este issue (todo queda en origin); con su sí, ship.js deliver --push (con --dejar si pidió conservarlo); si pide subir sin MR, ship.js deliver --push --sin-mr, y si nombra otra rama a la que llevarlo («súbelo a base-main»), ship.js deliver --push --a <rama>: las dos dejan el worktree; ${tail}`;
}

// La revisión humana de una zona de riesgo, cuando la entrega va sin MR: la persona escribe
// /arnes:ship --revisado <nombre> después de la última revisión, y UserPromptSubmit lo anota.
function reviewedBy(project) {
  let at = 0;
  try {
    at = Date.parse(JSON.parse(fs.readFileSync(path.join(harnessDir(project), 'review.json'), 'utf8')).at) || 0;
  } catch {
    /* sin revisión marcada */
  }
  const hit = read(project.root).filter((e) => e.stage === 'turno' && e.result === 'respuesta' && e.revisado && Date.parse(e.at) >= at).pop();
  return hit ? hit.revisado : null;
}

// Un plan que se aprobó solo, en el carril corto (plan-state.js corto), cuyo cambio real salió de él:
// más de un workspace, más archivos de los que admite, o una zona de riesgo. No frena: la persona lo
// lee en la pregunta del push, que es su sí. → la frase, o null
// Las riskPaths de lo que se entrega: los tocados y lo que la rama ya trae commiteado sin llegar a su
// destino (touched-files.js ahead), que antes pasaba como «ninguna».
const riskFiles = (project, ws, files) => [...new Set([...files, ...ahead(ws, project)])].filter((f) => matchAny(ws.riskPaths, f)).sort();

const CORTO_MAX = 5;
const NO_REVIEW = 'no hace falta: el plan es del carril corto y el cambio sigue dentro de él';
function shortLane(project) {
  const entries = read(project.root);
  const start = entries.map((e) => e.stage === 'plan' && e.event === 'start').lastIndexOf(true);
  const note = entries.slice(start + 1).filter((e) => e.stage === 'plan' && e.result === 'aprobado').pop();
  return Boolean(note && /^carril corto/.test(note.detail || ''));
}
// El carril corto mide el plan nuevo: de lo commiteado, solo lo posterior a la última entrega de este
// worktree, desde el HEAD que dejó (touched-files.js ahead). La zona de riesgo que dejó el pedido anterior,
// entregado sin fusionar, la sacaba del carril (2026-12-14, H15, 316146f7); el MR la sigue nombrando (riskFiles).
function shortOverflow(project, list) {
  if (!shortLane(project)) return null;
  const files = list.reduce((n, x) => n + x.files.length + x.gone.length, 0);
  const heads = deliveredHeads(read(project.root));
  const risk = list.flatMap((x) => [...new Set([...x.files, ...ahead(x.ws, project, heads)])].filter((f) => matchAny(x.ws.riskPaths, f)).sort());
  const why = [list.length > 1 && `tocó ${list.length} workspaces`, files > CORTO_MAX && `tocó ${files} archivos`, risk.length && `tocó zonas de riesgo (${risk.join(', ')})`].filter(Boolean);
  return why.length ? why.join(', ') : null;
}

// Los ejemplos del plan con su comprobación (lib/ejemplos.js). Una comprobación anterior a la última
// verificación en verde de lo que se entrega corrió sobre otro código: no cuenta.
function ejemplosDe(project, wss) {
  const since = Math.max(0, ...wss.map((ws) => {
    try {
      return Date.parse(JSON.parse(fs.readFileSync(flagPath(project, ws), 'utf8')).at) || 0;
    } catch {
      return 0;
    }
  }));
  return estado(project, readPlan(project) || '', since);
}

// La línea «pruebas: …» de un workspace que se entrega, o null (paso 5.4 de la etapa 5, 2026-12-15, sesión
// fc8c2e3f). El resultado del paso en rojo cuenta solo si su huella es la de la bandera: después del commit
// el contenido de ahora ya es otro, pero la bandera es la de lo commiteado (committed lo comprobó). Uno de
// otro contenido, o ninguno, no dice nada: no se inventa. Tampoco uno medido contra el base de un merge,
// que habla del trabajo de otros, ni uno que no midió (lib/rojo.js, 2026-12-15). Con varios repos, la
// línea lleva el nombre.
function pruebasDe(project, ws, many = false) {
  let flag = null;
  try {
    flag = JSON.parse(fs.readFileSync(flagPath(project, ws), 'utf8'));
  } catch {
    return null;
  }
  const line = rojo.paraLaPersona(rojo.deLaBandera(rojo.leer(project, ws), flag));
  return line && many ? line.replace(/^pruebas:/, `pruebas en ${ws.name}:`) : line;
}

function check(project) {
  const left = [];
  const list = shipping(project, left);
  for (const x of left) console.log(`- ${x.ws.name} no entra: solo cambió configuración o archivos del arnés (${x.files.join(', ')}), que se quedan como están`);
  if (!list.length) {
    const up = unpushed(project);
    const toMerge = mergeMode(project) === 'local' ? up.filter((x) => (unmerged(x.ws.gitRoot, x.branch, [defaultOf(x.ws)]) || []).length) : [];
    if (!toMerge.length && !up.some((x) => x.remote)) {
      console.log('ship: sin tocados en ningún workspace adoptable; nada que entregar');
      return 1;
    }
    for (const x of up.filter((y) => y.remote || toMerge.includes(y))) console.log(`- ${x.ws.name} · rama ${x.branch} · ${x.n} commit(s) sin ${x.remote ? 'subir' : 'mergear'}`);
    console.log(`entrega: ${deliveryLine(project)}`);
    if (toMerge.length) console.log('resultado: LISTO PARA MERGEAR\n  no hay nada que commitear: entregar es el merge local en la rama por defecto');
    else console.log('resultado: LISTO PARA SUBIR\n  no hay nada que commitear: entregar es el push, con el sí de la persona');
    return 0;
  }
  // La revisión que cuenta es la de lo que se entrega: un repo que quedó fuera no la pide.
  const reviews = new Map(checkReview(project).filter((r) => list.some((x) => x.ws.name === r.ws)).map((r) => [r.ws, r]));
  // El carril corto no pasa por el revisor (decisión de la persona del 2026-11-26): un repo, pocos
  // archivos y ninguna zona de riesgo, con la verificación igual. En los cambios de una línea de esa
  // semana el revisor no encontró nada y costó minutos. Si el cambio salió del carril, se revisa como
  // siempre; una revisión con bloqueantes de este contenido sigue deteniendo.
  const corto = shortOverflow(project, list);
  if (shortLane(project) && !corto) {
    for (const { ws } of list) {
      const r = reviews.get(ws.name);
      if (!r || (!r.ok && !/bloqueante/.test(r.reason))) reviews.set(ws.name, { ws: ws.name, ok: true, reason: NO_REVIEW });
    }
  }
  const fix = [];
  const stops = [];
  const local = mergeMode(project) === 'local';
  const revisado = local ? reviewedBy(project) : null;
  console.log(`ship · ${project.name} · ${list.length} workspace(s) con cambios`);
  for (const { ws, files, gone } of list) {
    const flag = checkFlag(project, ws);
    const last = flag.ok ? null : readLast(project, ws);
    const red = last && last.current && last.result === 'fail';
    const rev = reviews.get(ws.name) || { ok: false, reason: 'sin revisión' };
    const bad = files.filter((f) => outOfCommit(ws, f));
    const config = [...files, ...gone].filter((f) => isConfig(ws, f, project));
    const risk = riskFiles(project, ws, files);
    const baseline = files.includes(posix(path.relative(ws.dir, baselinePath(ws))));
    const conv = convention(ws);
    if (red) stops.push(entrega.gateStop(ws, last));
    else if (!flag.ok) fix.push(`verificar ${ws.name}`);
    if (risk.length && local && !revisado) stops.push(entrega.riskStop(ws, risk, defaultOf(ws)));
    console.log(`- ${ws.name} (${ws.dir}) · rama ${branchOf(ws) || '?'} · ${files.length} tocado(s), ${gone.length} borrado(s)`);
    console.log(`    bandera: ${flag.ok ? 'vigente' : red ? `la última verificación de este contenido quedó en rojo (${(last.first && last.first.step) || 'gate'})` : `falta: ${flag.reason || flag.error}`}`);
    console.log(`    revisión: ${rev.ok ? rev.reason : `falta: ${rev.reason}`}`);
    if (bad.length) console.log(`    se quedan fuera del commit: ${bad.join(', ')}`);
    if (config.length) console.log(`    ${CONFIG_OUT}: ${config.join(', ')}`);
    console.log(`    riskPaths tocadas: ${risk.length ? `${risk.join(', ')} → ${local ? (revisado ? `revisadas por ${revisado}` : 'sin revisión humana, y la entrega va sin MR') : mergeMode(project) === 'push' ? `${RISK} en la pregunta del push, que es la revisión: la entrega va sin MR` : `${RISK} en el MR`}` : 'ninguna'}`);
    console.log(`    línea base de tests: ${baseline ? 'cambia → el asunto del commit empieza con gates:' : 'no cambia'}`);
    console.log(`    convención: ${conv.commitlint.length ? `commitlint en ${conv.commitlint.join(', ')}` : 'sin commitlint'} · CLAUDE.md ${conv.claude || 'no hay'}`);
    console.log(`    últimos asuntos de ${conv.ref}:`);
    for (const s of conv.subjects) console.log(`      ${s}`);
  }
  // La rama del issue es la actual de cada workspace: los worktrees del registro apuntan a ella.
  const targets = [...new Set(list.map((x) => branchOf(x.ws)).filter((b) => b && b !== 'HEAD'))];
  const open = targets.flatMap((target) => ledger.pendingEntries(project, ledger.readLedger(project), { target }));
  const slugs = [...new Set(open.map((e) => e.name || e.branch.split('/').pop()))];
  // La revisión es de todo el árbol: con bloqueantes de este contenido detiene; si falta o es de otro,
  // se revisa después de verificar.
  const blocked = [...reviews.values()].find((r) => !r.ok && /bloqueante/.test(r.reason));
  if (blocked && !fix.some((f) => f.startsWith('verificar'))) {
    let rv = { blockers: 0, round: 1 };
    try {
      rv = JSON.parse(fs.readFileSync(path.join(harnessDir(project), 'review.json'), 'utf8'));
    } catch {
      /* sin marca */
    }
    const rep = path.join(harnessDir(project), 'review', `ronda-${rv.round}.md`);
    stops.push(entrega.blockersStop(rv, fs.existsSync(rep) ? fs.readFileSync(rep, 'utf8') : '', 3));
    // La regla tal cual para la propuesta de configuración: el modelo la agrega al borrador de ajuste.js
    // propone, y el «corrígelo» la aprueba (ajuste.js aprueba la guarda fuera del árbol).
    for (const c of rv.convenciones || []) console.log(`regla propuesta: ${c.ws} · ${c.manifest} · ${JSON.stringify(c.regla)}`);
  } else if ([...reviews.values()].some((r) => !r.ok)) fix.push('revisar');
  const todo = [...slugs.map((s) => `integrar ${s}`), ...fix];
  console.log(`worktrees abiertos del issue: ${open.length || 'ninguno'}`);
  for (const p of open) console.log(`    ${ledger.describe(p)}`);
  const folder = project.kind === 'folder' ? nativeRoot(project) : null;
  if (folder) console.log(`worktree nativo ${folder.name} de la carpeta: cada repo commitea en su rama del issue (${list.map((x) => `${branchOf(x.ws)} en ${x.ws.name}`).join(', ')}), y entregar es ${mergeMode(project) === 'push' ? 'el push, sin MR' : 'el push y el MR'}, no un merge local`);
  else for (const w of [...new Set(list.map((x) => x.ws.gitRoot))].map(nativeWorktree).filter(Boolean)) {
    console.log(`worktree nativo ${w.name}: la rama del issue es ${w.branch}; se commitea ahí, y entregar es ${mergeMode(project) === 'push' ? 'el push, sin MR' : 'el push y el MR'}, no un merge local`);
  }
  console.log(`orden de commit: ${list.map((x) => x.ws.name).join(' → ')}`);
  if (list.length > 1 && !project.workspaces.some((w) => w.contract && (w.contract.provides || w.contract.consumes))) {
    console.log('    aviso: ningún workspace declara contract (provides o consumes); el orden es el del manifiesto, no back → front');
  }
  const manual = section(readPlan(project) || '', /^prueba manual/i).split('\n').filter((l) => /^\s*\d+[.)]\s/.test(l));
  console.log(`prueba manual: ${manual.length ? `${manual.length} paso(s) en el plan; van textuales al cuerpo del MR` : 'el plan no trae'}`);
  const ej = ejemplosDe(project, list.map((x) => x.ws));
  if (ej.length) console.log(`ejemplos: ${ej.filter((e) => e.ok).length} de ${ej.length} del plan se comprobaron corriéndolos`);
  for (const e of ej.filter((x) => !x.ok)) console.log(`aviso: el ejemplo ${e.id} no está comprobado (${e.note}): ${e.text}; va en la pregunta del push, para que la persona lo pruebe o lo acepte antes de subir`);
  if (corto) console.log(`aviso: el plan se aprobó por reglas, en el carril corto, pero el cambio ${corto}; va en la pregunta del push, para que la persona lo sepa antes de subir`);
  console.log(`entrega: ${deliveryLine(project)}`);
  const prefix = prefixOf(project);
  console.log(`prefijo de rama: ${prefix ? `${prefix} (integration.branchPrefix)` : 'sin integration.branchPrefix en el manifiesto'}`);
  const current = [...new Set(list.map((x) => branchOf(x.ws)).filter((b, k) => b && b !== 'HEAD' && b !== defaultOf(list[k].ws)))];
  if (current.length === 1) console.log(`rama propuesta: ${current[0]} (la actual)`);
  else if (current.length) console.log(`rama propuesta: ninguna; los workspaces están en ramas distintas (${current.join(', ')}): elige una`);
  else console.log('rama propuesta: ninguna; nómbrala a partir del plan o del pedido');
  if (stops.length) {
    console.log('resultado: SE DETIENE\npara la persona:');
    console.log(stops.map(entrega.forPerson).join('\n\n'));
    return 3;
  }
  if (todo.length) {
    console.log(`resultado: FALTA RESOLVER\n${todo.map((p) => `  ${p}`).join('\n')}`);
    return 1;
  }
  console.log('resultado: LISTO');
  return 0;
}

function branch(project, wanted) {
  const prefix = prefixOf(project);
  const name = prefix && !wanted.startsWith(prefix) ? `${prefix}${wanted}` : wanted;
  if (git(project.root, ['check-ref-format', '--branch', name]).status !== 0) die(`ship: "${name}" no es un nombre de rama válido`);
  const list = shipping(project);
  if (!list.length) die('ship: sin tocados en ningún workspace adoptable', 1);
  let failed = false;
  const done = new Set();
  for (const { ws } of list) {
    if (done.has(ws.gitRoot)) continue;
    done.add(ws.gitRoot);
    const say = (msg) => console.log(`${ws.name}: ${msg}`);
    const native = nativeWorktree(ws.gitRoot) || (project.kind === 'folder' && nativeRoot(project));
    if (native) {
      say(`reutiliza ${branchOf(ws)}, la rama del worktree ${native.name}: ahí va el commit`);
      continue;
    }
    if (name === defaultOf(ws)) {
      say(`se niega: ${name} es la rama por defecto`);
      failed = true;
      continue;
    }
    if (branchOf(ws) === name) {
      say(`reutiliza ${name} (ya es la actual)`);
      continue;
    }
    if (refExists(ws.gitRoot, `refs/heads/${name}`)) {
      const at = git(ws.gitRoot, ['rev-parse', `refs/heads/${name}`]).stdout.trim();
      const head = git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim();
      if (at !== head) {
        say(`se niega: ${name} ya existe en ${at.slice(0, 10)} y HEAD está en ${head.slice(0, 10)}; cambiarse vencería la bandera. Decide tú cómo integrarla`);
        failed = true;
        continue;
      }
      const r = git(ws.gitRoot, ['switch', name]);
      if (r.status !== 0) die(`ship: git switch ${name} falló en ${ws.name}: ${firstLine(r.stderr)}`);
      say(`reutiliza ${name} (existía en el mismo commit)`);
      continue;
    }
    const r = git(ws.gitRoot, ['switch', '-c', name]);
    if (r.status !== 0) die(`ship: git switch -c ${name} falló en ${ws.name}: ${firstLine(r.stderr)}`);
    say(`crea ${name} desde ${git(ws.gitRoot, ['rev-parse', '--short', 'HEAD']).stdout.trim()}`);
  }
  console.log(`rama: ${name}`);
  return failed ? 1 : 0;
}

function stage(project, wsName) {
  const [ws] = selectWorkspaces(project, [wsName]);
  const item = shipping(project).find((x) => x.ws.name === ws.name);
  if (!item) die(`ship: ${ws.name} no tiene cambios que commitear`, 1);
  const bad = item.files.filter((f) => outOfCommit(ws, f));
  const config = [...item.files, ...item.gone].filter((f) => isConfig(ws, f, project));
  const keep = item.files.filter((f) => !outOfCommit(ws, f) && !isConfig(ws, f, project));
  const gone = item.gone.filter((f) => !isConfig(ws, f, project));
  if (bad.length) console.log(`${ws.name}: se quedan fuera del commit, porque no deben entrar: ${bad.join(', ')}`);
  if (!keep.length && !gone.length) die(`ship: ${ws.name} no tiene nada que commitear fuera de lo que no debe entrar`, 1);
  // Un borrado puede seguir en el índice o haber salido ya (git rm --cached): rm --ignore-unmatch
  // sirve para los dos, y git add fallaría en el segundo.
  for (const [args, files] of [[['add', '--'], keep], [['rm', '-q', '--cached', '--ignore-unmatch', '--'], gone]]) {
    for (let i = 0; i < files.length; i += 200) {
      const r = git(ws.dir, [...args, ...files.slice(i, i + 200)]);
      if (r.status !== 0) die(`ship: git ${args[0]} falló en ${ws.name}: ${firstLine(r.stderr)}`);
    }
  }
  // El commit lleva el índice entero del repo, también lo que está fuera de la carpeta del workspace
  // (en un monorepo, la configuración vive en la raíz): la que alguien dejó en el stage antes también
  // sale, buscada desde la raíz y sin --relative. Las rutas del aviso y del reporte son desde ahí.
  const before = lines(git(ws.gitRoot, ['diff', '--cached', '--name-only']).stdout).filter((f) => configRoot(path.join(ws.gitRoot, f)) && !approvedConfigAt(project, ws.gitRoot, path.join(ws.gitRoot, f)));
  if (before.length) {
    const r = git(ws.gitRoot, ['reset', '-q', '--', ...before]);
    if (r.status !== 0) die(`ship: no pude sacar del stage la configuración de ${ws.name}: ${firstLine(r.stderr)}`);
  }
  // Lo aprobado del manifiesto de este repo que la rama todavía no trae, sobre el archivo de HEAD (paso 1.6,
  // 2026-12-14). Va después de sacar del stage la configuración: lo que alguien dejó ahí del manifiesto
  // sale, y entra solo lo publicado. El manifiesto de composición de una carpeta no es el de ningún
  // workspace: sus ajustes quedan locales.
  // Aquí solo se dice: el archivo se escribe justo antes del commit (deliverCommit, lib/ajustes-git.js
  // publish), así que una entrega preparada que nunca llega al commit no lo deja modificado (2026-12-14).
  const pub = ws.manifest ? publication(ws.manifest) : null;
  const published = Boolean(pub && pub.detalles.length && (pub.state === 'escribe' || pub.state === 'escrito'));
  const ownRel = ws.manifest ? posix(path.relative(ws.gitRoot, ws.manifest)) : null;
  const fromRoot = (f) => posix(path.relative(ws.gitRoot, path.join(ws.dir, f)));
  const out = [...new Set([...config.map(fromRoot), ...before])].filter((f) => !(published && f === ownRel)).sort();
  if (out.length) console.log(`${ws.name}: ${CONFIG_OUT}: ${out.join(', ')}`);
  if (published) console.log(`${ws.name}: viaja en el commit la configuración aprobada: ${pub.detalles.join('; ')}`);
  for (const n of pub ? pub.notes : []) console.log(n);
  const staged = git(ws.gitRoot, ['diff', '--cached', '--name-status']);
  console.log(`${ws.name}: ${lines(staged.stdout).length} archivo(s) en el stage`);
  for (const l of lines(staged.stdout)) console.log(`  ${l}`);
  return 0;
}

function committed(project, wsName) {
  const [ws] = selectWorkspaces(project, [wsName]);
  let flag = null;
  try {
    flag = JSON.parse(fs.readFileSync(flagPath(project, ws), 'utf8'));
  } catch {
    die(`ship: ${ws.name} no tiene bandera legible en ${flagPath(project, ws)}`);
  }
  if (!flag.blobs) die(`ship: la bandera de ${ws.name} no trae los blobs de sus archivos (es de una versión anterior): no se puede comparar`);
  // Solo cuenta lo que entró al commit: un tocado que la skill dejó fuera a propósito (un
  // .claude/harness.json, que no es código) es una nota, no una falla.
  const diff = git(ws.dir, ['diff-tree', '-r', '-z', '--no-commit-id', '--name-only', '--relative', '--root', 'HEAD']);
  if (diff.status !== 0) die(`ship: git diff-tree falló en ${ws.name}: ${firstLine(diff.stderr)}`);
  const entered = new Set(diff.stdout.split('\0').filter(Boolean));
  const tree = git(ws.dir, ['ls-tree', '-r', 'HEAD']);
  if (tree.status !== 0) die(`ship: git ls-tree falló en ${ws.name}: ${firstLine(tree.stderr)}`);
  // Una línea de ls-tree: <modo> <tipo> <blob>\t<ruta relativa a la carpeta>.
  const inHead = new Map(lines(tree.stdout).map((l) => [l.slice(l.indexOf('\t') + 1), l.slice(0, l.indexOf('\t')).split(' ')[2]]));
  const head = git(ws.gitRoot, ['rev-parse', '--short', 'HEAD']).stdout.trim();
  const files = Object.keys(flag.blobs).filter((f) => entered.has(f));
  const left = Object.keys(flag.blobs).filter((f) => !entered.has(f));
  const differ = files.filter((f) => inHead.get(f) !== flag.blobs[f]);
  // Lo que solo cambió los fines de línea, como los normaliza git al guardar un archivo de texto,
  // es lo mismo que se verificó.
  const eolOnly = differ.filter((f) => {
    if (!flag.eol || !flag.eol[f] || !inHead.get(f)) return false;
    const blob = spawnSync('git', ['cat-file', 'blob', inHead.get(f)], { cwd: ws.gitRoot, encoding: 'latin1', maxBuffer: 1 << 28 });
    return blob.status === 0 && crypto.createHash('sha256').update(blob.stdout.replace(/\r\n/g, '\n')).digest('hex') === flag.eol[f];
  });
  const changed = differ.filter((f) => !eolOnly.includes(f));
  if (changed.length) console.log(`FALLA ${ws.name}: el commit ${head} no lleva el contenido que verificó la bandera. Cambió después de verificar, quizá por un hook pre-commit: ${changed.join(', ')}`);
  else console.log(`${ws.name}: el commit ${head} lleva el contenido que verificó la bandera (${files.length} archivo(s))`);
  for (const f of eolOnly) console.log(`    nota: en ${f} solo cambiaron los fines de línea, como los normaliza git`);
  for (const f of left) console.log(`    nota: quedó sin commitear: ${f}`);
  if (!changed.length) I.setState(project, 'entregado', `${ws.name} ${head}`);
  return changed.length ? 1 : 0;
}

// ---------- merge local (integration.merge: "local") ----------

const mergeFile = (project) => path.join(harnessDir(project), 'merge.json');

function mergeStart(project) {
  const seen = new Set();
  const done = [];
  const todo = project.workspaces
    .filter((w) => w.adoptable && !seen.has(w.gitRoot) && seen.add(w.gitRoot))
    .map((ws) => ({ ws, issue: branchOf(ws), def: defaultOf(ws) }))
    .filter(({ ws, issue, def }) => issue && issue !== 'HEAD' && issue !== def && (unmerged(ws.gitRoot, issue, [def]) || []).length);
  for (const { ws } of todo) {
    const dirty = lines(git(ws.gitRoot, ['status', '--porcelain', '--untracked-files=no']).stdout).map((l) => l.slice(3).trim()).filter((f) => !configRoot(path.join(ws.gitRoot, f)));
    if (dirty.length) die(`ship: ${ws.name} tiene cambios sin commitear (${dirty.slice(0, 3).join(', ')}); commitéalos antes de mergear`, 1);
  }
  for (const { ws, issue, def } of todo) {
    const before = git(ws.gitRoot, ['rev-parse', def]).stdout.trim();
    const sw = git(ws.gitRoot, ['switch', '-q', '--detach', def]);
    if (sw.status !== 0) die(`ship: no pude pararme en ${def} en ${ws.name}: ${firstLine(sw.stderr)}`);
    const m = git(ws.gitRoot, ['merge', '--no-ff', '--no-edit', '-m', `Merge branch '${issue}'`, issue]);
    if (m.status !== 0) {
      const conflicts = lines(git(ws.gitRoot, ['diff', '--name-only', '--diff-filter=U']).stdout);
      git(ws.gitRoot, ['merge', '--abort']);
      git(ws.gitRoot, ['switch', '-q', issue]);
      for (const d of done) git(d.gitRoot, ['switch', '-q', d.issue]);
      console.log(`resultado: SE DETIENE\npara la persona:\nNo pude mergear ${issue} en ${def} porque choca con lo que entró a ${def} después${conflicts.length ? `, en ${conflicts.join(', ')}` : ''}.\n1. Trae ${def} a tu rama: escribe \`/arnes:sync\`, que lo hace con un respaldo, y resuelve los choques.\n2. Después escribe \`/arnes:ship\` otra vez.`);
      return 3;
    }
    const merge = git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim();
    done.push({ ws: ws.name, gitRoot: posix(ws.gitRoot), issue, def, before, merge });
    console.log(`${ws.name}: ${issue} mergeada sobre ${def} (${merge.slice(0, 7)}), sin mover ${def} todavía`);
  }
  if (!done.length) {
    console.log('nada que mergear: la rama del issue no tiene commits fuera de la por defecto');
    return 1;
  }
  fs.mkdirSync(harnessDir(project), { recursive: true });
  fs.writeFileSync(mergeFile(project), JSON.stringify({ at: new Date().toISOString(), repos: done }, null, 2) + '\n');
  console.log('verifica el merge con --base HEAD^1, su primer padre; en verde, merge finish; en rojo, merge abort');
  return 0;
}

function mergeEnd(project, finish) {
  let st;
  try {
    st = JSON.parse(fs.readFileSync(mergeFile(project), 'utf8'));
  } catch {
    die('ship: no hay un merge local empezado');
  }
  for (const r of st.repos) {
    if (finish) {
      const head = git(r.gitRoot, ['rev-parse', 'HEAD']).stdout.trim();
      const at = worktreeList(r.gitRoot).find((x) => x.branch === r.def);
      const up = at ? git(at.path, ['merge', '--ff-only', '--quiet', head]) : git(r.gitRoot, ['update-ref', `refs/heads/${r.def}`, head, r.before]);
      if (up.status !== 0) {
        console.log(`resultado: SE DETIENE\npara la persona:\nNo pude adelantar ${r.def} al merge de ${r.issue}${at ? ` porque el checkout de ${posix(at.path)} tiene cambios que chocan con él` : ''}.\n1. ${at ? `Commitea o guarda (git stash) esos cambios en ${posix(at.path)}` : `Revisa que nadie haya movido ${r.def}`}.\n2. Después escribe \`/arnes:ship\` otra vez.`);
        return 3;
      }
      console.log(`${r.ws}: ${r.def} avanzó a ${head.slice(0, 7)}, el merge de ${r.issue}`);
    }
    git(r.gitRoot, ['switch', '-q', r.issue]);
    if (!finish) console.log(`${r.ws}: de vuelta en ${r.issue}; ${r.def} no se movió`);
  }
  fs.rmSync(mergeFile(project), { force: true });
  if (finish) I.setState(project, 'mergeado', 'merge local');
  return 0;
}

// ---------- deliver: las transiciones de /arnes:ship, una llamada cada una ----------

const shipDir = (project) => path.join(harnessDir(project), 'ship');
const deliveryFile = (project) => path.join(shipDir(project), 'entrega.json');
const messagesFile = (project) => path.join(shipDir(project), 'mensajes.json');

function self(args) {
  const r = spawnSync(process.execPath, [__filename, ...args], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 1 << 28 });
  return { status: r.status == null ? -1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trimEnd() };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function shipOpen(entries) {
  const i = entries.map((e) => e.stage === 'ship' && e.event === 'start').lastIndexOf(true);
  return i >= 0 && !entries.slice(i + 1).some((e) => e.stage === 'ship' && e.event === 'end');
}

function addToReport(file, title, text) {
  fs.appendFileSync(file, `\n## ${title}\n\n\`\`\`\n${String(text).trimEnd()}\n\`\`\`\n`);
}

// Los archivos que esta entrega commiteó o sube, por workspace: el end ship ok los anota, y son lo que
// después se puede retocar sin plan nuevo (lib/timeline.js retouchable).
function delivered(d, name, files) {
  // El manifiesto que publicó la entrega no es trabajo del pedido que se retoque sin plan (2026-12-14).
  files = files.filter((f) => f !== OWN);
  if (!files.length) return;
  d.entregados = { ...(d.entregados || {}), [name]: [...new Set([...((d.entregados || {})[name] || []), ...files])].sort() };
}

function finish(project, d, result, detail, say, shown = false) {
  const entregados = result === 'ok' && d && d.entregados && Object.keys(d.entregados).length ? d.entregados : undefined;
  // cabezas: el HEAD de cada workspace, desde donde el carril corto mide el plan siguiente (touched-files.js ahead).
  const cabezas = result === 'ok' ? Object.fromEntries(project.workspaces.filter((w) => w.adoptable).map((w) => [w.name, git(w.gitRoot, ['rev-parse', 'HEAD']).stdout.trim()]).filter(([, h]) => h)) : undefined;
  append(project.root, { event: 'end', stage: 'ship', result, detail, entregados, cabezas });
  if (d && d.informe && !shown) say(`informe: ${posix(d.informe)}`);
  if (d && d.informe) say(d.frase ? 'frase: dila' : 'frase: ya se dijo en esta corrida');
  const list = tasks(read(project.root));
  if (list) say(`tareas: ${JSON.stringify(list)}`);
}

function cleanUrl(url) {
  return url.replace(/^(https?:\/\/)[^@/]+@/, '$1');
}

function deliverPrepare(project, o, say) {
  if (!shipOpen(read(project.root))) append(project.root, { event: 'start', stage: 'ship', detail: o.soloCommit ? 'solo commit' : undefined });
  const prev = readJsonFile(deliveryFile(project));
  const fresh = !prev || !prev.informe || !fs.existsSync(prev.informe) || !shipOpenSince(project, prev.at);
  const rep = fresh ? informe(project.root, 'ship') : { file: prev.informe, first: prev.frase };
  if (fresh) {
    fs.writeFileSync(rep.file, '# Entrega\n');
    I.record(project, { files: [rep.file] });
  }
  // Los ajustes que viajaron en un commit de una entrega anterior que no se subió (la persona dijo que no
  // al push) siguen esperando su marca: se marcan cuando ese commit salga en un push (2026-12-14).
  const waiting = prev && Array.isArray(prev.viajaron) ? prev.viajaron.filter((v) => !v.subido) : [];
  // ultimoCommit: cuándo commiteó ship por última vez en este worktree, para no tomar después el mismo
  // mensajes.json (deliverCommit, 2026-12-14).
  const d = { at: fresh ? new Date().toISOString() : prev.at, informe: rep.file, frase: rep.first, soloCommit: Boolean(o.soloCommit), viajaron: waiting.length ? waiting : undefined, ultimoCommit: (prev && prev.ultimoCommit) || undefined };
  const save = (extra = {}) => {
    fs.mkdirSync(shipDir(project), { recursive: true });
    fs.writeFileSync(deliveryFile(project), JSON.stringify({ ...d, ...extra }, null, 2) + '\n');
  };
  const c = self(['check']);
  addToReport(rep.file, 'Comprobación', c.out);
  say(c.out);
  say(`informe: ${posix(rep.file)}`);
  if (c.status === 3) {
    save();
    finish(project, d, 'fail', 'se detiene: gate en rojo, bloqueantes o zona de riesgo sin revisión humana', say, true);
    return 3;
  }
  if (/nada que entregar/.test(c.out)) {
    save();
    finish(project, d, 'ok', 'nada que entregar', say, true);
    return 1;
  }
  if (c.status === 1) {
    save();
    say('siguiente: resuelve cada línea de FALTA RESOLVER en su orden (verify.js run, review.js round) y vuelve a correr ship.js deliver');
    return 1;
  }
  if (/LISTO PARA MERGEAR/.test(c.out)) {
    save({ order: [] });
    say('siguiente: el merge local: ship.js merge start, verify.js run --base HEAD^1, y merge finish en verde o merge abort en rojo');
    return 0;
  }
  if (/LISTO PARA SUBIR/.test(c.out)) {
    const order = unpushed(project).filter((x) => x.remote).map((x) => x.ws.name);
    save({ order, committedAt: new Date().toISOString(), risk: {} });
    if (o.soloCommit) {
      finish(project, d, 'ok', 'nada que commitear', say, true);
      return 0;
    }
    say(pushQuestion(project));
    return 0;
  }
  const list = shipping(project);
  const current = list.map((x) => branchOf(x.ws)).find((b) => b && b !== 'HEAD' && !list.some((x) => b === defaultOf(x.ws)));
  const name = o.rama || current || slugOf(readPlan(project) || '') || 'cambio';
  const b = self(['branch', name]);
  addToReport(rep.file, 'Rama', b.out);
  say(b.out);
  if (b.status !== 0) {
    save();
    finish(project, d, 'fail', 'la rama no quedó lista', say, true);
    return 1;
  }
  for (const { ws } of list) {
    const s = self(['stage', ws.name]);
    addToReport(rep.file, `Stage de ${ws.name}`, s.out);
    say(s.out);
    if (s.status !== 0) {
      save();
      finish(project, d, 'fail', `el stage de ${ws.name} falló`, say, true);
      return 1;
    }
  }
  const risk = Object.fromEntries(list.map(({ ws, files }) => [ws.name, riskFiles(project, ws, files)]));
  // Lo que viaja de la configuración aprobada lo escribe deliver --commit, y ahí se anota (publicado).
  save({ order: list.map((x) => x.ws.name), risk, sinRevisor: c.out.includes(NO_REVIEW) || undefined });
  const order = list.map((x) => `"${x.ws.name}"`).join(', ');
  say(`siguiente: escribe con Write ${posix(messagesFile(project))} con un mensaje por workspace (${order}): { "<ws>": { "asunto": "…", "cuerpo": "…"${o.soloCommit ? '' : ', "mr": { "titulo": "…", "descripcion": "qué cambia" }'} } }, con la convención de commits de arriba, y corre ship.js deliver --commit`);
  return 0;
}

function shipOpenSince(project, at) {
  const entries = read(project.root);
  const i = entries.map((e) => e.stage === 'ship' && e.event === 'start').lastIndexOf(true);
  return i >= 0 && shipOpen(entries) && Date.parse(entries[i].at) <= Date.parse(at) + 1000;
}

function deliverCommit(project, say) {
  const d = readJsonFile(deliveryFile(project));
  if (!d || !Array.isArray(d.order)) die('ship: primero ship.js deliver, que comprueba, prepara la rama y hace el stage');
  const msgs = readJsonFile(messagesFile(project));
  if (!msgs) die(`ship: falta ${posix(messagesFile(project))} con el mensaje de cada workspace`);
  const done = [];
  // El commit propio de cada workspace queda anotado: correr --commit otra vez (o después de una falla
  // a medias) no lo repite ni lo toma por un HEAD movido, y sigue a la pregunta del push.
  const commits = d.commits || {};
  // Un mensajes.json anterior a la última entrega o al último commit de ship es de otro commit: nada lo
  // borra, porque el push lee de ahí el título del MR. 2026-12-14, H19: en 316146f7 un commit salió con el
  // mensaje de la entrega anterior.
  const pending = d.order.filter((name) => {
    const ws = project.workspaces.find((w) => w.name === name);
    return !(ws && commits[name] && commits[name] === git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim());
  });
  // Si esta misma corrida ya commiteó algún workspace con él, el archivo es el de esta entrega: tras una falla a
  // medias, repetir --commit no lo rechaza por la hora de ese commit (2026-12-14).
  const begun = pending.length < d.order.length;
  const since = Math.max(Date.parse(deliveredAt(read(project.root))) || 0, (!begun && Date.parse(d.ultimoCommit)) || 0);
  if (pending.length && fs.statSync(messagesFile(project)).mtimeMs <= since) {
    say(`ship: ${posix(messagesFile(project))} es de un commit anterior: escríbelo de nuevo con Write, con el mensaje de este cambio, y vuelve a correr ship.js deliver --commit`);
    return 1;
  }
  for (const name of d.order) {
    const ws = project.workspaces.find((w) => w.name === name);
    const m = msgs[name];
    if (!ws || !m || !m.asunto || !String(m.asunto).trim()) die(`ship: falta el asunto de ${name} en ${posix(messagesFile(project))}`);
    if (commits[name] && commits[name] === git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim()) {
      say(`${name}: ya commiteado en ${commits[name].slice(0, 10)}; no lo repito`);
      done.push(name);
      continue;
    }
    const flag = checkFlag(project, ws);
    if (!flag.ok) {
      say(`FALLA ${name}: sin verificación vigente (${flag.reason || flag.error}); no commiteo`);
      finish(project, d, 'fail', `${name} sin verificación vigente`, say);
      return 1;
    }
    // Lo aprobado del manifiesto que a la rama le falta se escribe aquí, justo antes del commit, y no al
    // preparar (2026-12-14): una entrega preparada que nunca llega al commit (el turno terminó, o algo
    // falló antes) no deja el archivo modificado. No vence la bandera: el manifiesto no es un tocado y la
    // configuración efectiva es la misma. En un monorepo, el segundo workspace del mismo repo ya no tiene
    // nada que publicar: lo llevó el primero.
    const pub = ws.manifest ? publish(ws.manifest) : null;
    const viaja = Boolean(pub && pub.detalles.length && (pub.state === 'escribe' || pub.state === 'escrito'));
    const r = git(ws.dir, ['commit', '-m', String(m.asunto).trim(), ...(m.cuerpo && String(m.cuerpo).trim() ? ['-m', String(m.cuerpo).trim()] : [])]);
    if (r.status !== 0) {
      if (viaja) devolver(ws.manifest, pub.text);
      say(`FALLA ${name}: el commit no se hizo:\n${(r.stderr || r.stdout).trim()}`);
      say('siguiente: si un hook del repo rechazó el mensaje (commitlint), corrige mensajes.json y repite ship.js deliver --commit una vez; si rechazó otra cosa, dilo en una línea y decide la persona');
      finish(project, d, 'fail', `el commit de ${name} falló`, say);
      return 1;
    }
    // Qué ajustes viajaron y en qué commit, antes de comprobar lo commiteado: el commit ya los lleva. Se
    // marcan publicados cuando su push salga bien (deliverPush), no aquí: un commit que nunca sale no
    // publicó nada (2026-12-14).
    if (viaja) {
      d.publicado = [...(d.publicado || []), `${pub.name} · configuración: ${pub.detalles.join('; ')}`];
      d.viajaron = [...(d.viajaron || []), { manifest: posix(ws.manifest), repo: posix(ws.gitRoot), ids: pub.ids, sha: git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim() }];
      fs.writeFileSync(deliveryFile(project), JSON.stringify({ ...d, commits }, null, 2) + '\n');
    }
    const log = git(ws.dir, ['log', '-1', '--stat']);
    addToReport(d.informe, `Commit de ${name}`, log.stdout);
    const k = self(['committed', name]);
    addToReport(d.informe, `Lo commiteado en ${name}`, k.out);
    const files = lines(git(ws.dir, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']).stdout).length;
    say(`${name}: ${git(ws.gitRoot, ['rev-parse', '--short', 'HEAD']).stdout.trim()} ${String(m.asunto).trim()} · ${files} archivo(s)`);
    say(k.out);
    if (k.status !== 0) {
      finish(project, d, 'fail', 'el commit no es lo verificado', say);
      return 1;
    }
    commits[name] = git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim();
    d.ultimoCommit = new Date().toISOString();
    delivered(d, name, lines(git(ws.dir, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--relative', 'HEAD']).stdout));
    fs.writeFileSync(deliveryFile(project), JSON.stringify({ ...d, commits }, null, 2) + '\n');
    done.push(name);
  }
  fs.writeFileSync(deliveryFile(project), JSON.stringify({ ...d, commits, committedAt: d.committedAt || new Date().toISOString() }, null, 2) + '\n');
  // La configuración aprobada que viajó en estos commits, con el detalle que aprobó la persona.
  const publicado = Array.isArray(d.publicado) ? d.publicado : [];
  for (const l of publicado) say(l);
  if (d.soloCommit) {
    finish(project, d, 'ok', `solo commit: ${done.join(', ')}`, say);
    return 0;
  }
  if (mergeMode(project) === 'local') {
    say('siguiente: el merge local: ship.js merge start, verify.js run --base HEAD^1, y merge finish en verde o merge abort en rojo');
    return 0;
  }
  if (!done.some((name) => hasOrigin(project.workspaces.find((w) => w.name === name)))) {
    say(`${done.join(', ')}: sin remoto origin, así que no hay push ni MR: la entrega termina en el commit`);
    finish(project, d, 'ok', `commit, sin remoto: ${done.join(', ')}`, say);
    return 0;
  }
  const push = mergeMode(project) === 'push';
  for (const name of done) {
    const ws = project.workspaces.find((w) => w.name === name);
    const url = git(ws.gitRoot, ['remote', 'get-url', 'origin']);
    const to = push && pushTarget(project) ? ` → ${pushTarget(project)}, como avance directo y sin MR` : push ? ', sin MR' : '';
    say(`${name}: rama ${branchOf(ws)}${to} → ${url.status === 0 ? cleanUrl(url.stdout.trim()) : 'sin remoto origin'}`);
  }
  if (!push) {
    const bodies = mrBodies(project, d, msgs, {});
    for (const [name, b] of Object.entries(bodies)) addToReport(d.informe, `MR de ${name}: ${b.title}`, b.body);
    say(`MR: ${Object.entries(bodies).map(([name, b]) => `${name} «${b.title}»`).join(' · ')}; los cuerpos están en el informe`);
  }
  for (const [name, list] of Object.entries(d.risk || {}).filter(([, l]) => push && l.length)) say(`aviso: ${name} toca zonas de riesgo (${list.join(', ')}) y la entrega va sin MR: ${RISK}, y el sí de la persona es esa revisión`);
  for (const l of unconfirmed(readPlan(project))) say(`aviso: el dev decidió algo que el plan no decía y nadie confirmó: ${l.replace(DEV, '').trim()}`);
  for (const l of (d.sinRevisor ? {} : readJsonFile(path.join(harnessDir(project), 'review.json')) || {}).defectos || []) say(`aviso: la revisión vio un posible defecto de lógica, que no bloquea: ${l}`);
  for (const name of done) {
    const l = pruebasDe(project, project.workspaces.find((w) => w.name === name), done.length > 1);
    if (l) say(l);
  }
  const config = 'con la configuración aprobada que viaja en el commit';
  say(pushQuestion(project, mergeMode(project) === 'push' ? (publicado.length ? `, ${config} (lo de arriba)` : '') : publicado.length ? ` (lo de arriba, ${config})` : ' (lo de arriba)'));
  return 0;
}

function mrBodies(project, d, msgs, links) {
  const plan = readPlan(project) || '';
  const criteria = section(plan, /^criterios/i).split('\n').filter((l) => /^\s*(?:[-*]|\d+[.)]|C\d+)/.test(l));
  const manual = section(plan, /^prueba manual/i).split('\n').filter((l) => /^\s*\d+[.)]\s/.test(l));
  const devs = unconfirmed(plan).map((l) => `- ${l.replace(DEV, '').trim()}`);
  const ej = ejemplosDe(project, project.workspaces.filter((w) => d.order.includes(w.name))).map((e) => `- ${e.id} ${e.text} · ${e.ok ? `comprobado: ${e.note}` : `SIN COMPROBAR: ${e.note}`}`);
  const rv =readJsonFile(path.join(harnessDir(project), 'review.json')) || {};
  const out = {};
  for (const name of d.order) {
    const m = msgs[name] || {};
    const mr = m.mr || {};
    const risk = (d.risk || {})[name] || [];
    const others = Object.entries(links).filter(([n]) => n !== name).map(([n, l]) => `- ${n}: ${l}`);
    const ws = project.workspaces.find((w) => w.name === name);
    const pruebas = ws && pruebasDe(project, ws);
    out[name] = {
      title: String(mr.titulo || m.asunto || name).trim(),
      body: [
        ...(risk.length ? [`${RISK}: ${risk.join(', ')}`, ''] : []),
        String(mr.descripcion || m.cuerpo || m.asunto || '').trim(),
        ...(criteria.length ? ['', '## Criterios', ...criteria] : []),
        ...(ej.length ? ['', '## Ejemplos', ...ej] : []),
        ...(manual.length ? ['', '## Prueba manual', ...manual] : []),
        ...(devs.length ? ['', '## Decisiones del dev, por confirmar', ...devs] : []),
        '',
        '## Verificación',
        'Verificado por el arnés: typecheck, convenciones, lint y tests de lo tocado contra la línea base. Verde significa que cumple convenciones y compila/testea; nunca que sea correcto en el negocio.',
        ...(pruebas ? [pruebas] : []),
        '',
        '## Revisión',
        d.sinRevisor ? 'Sin revisión del arnés: es un cambio del carril corto (un repo, pocos archivos y ninguna zona de riesgo), verificado igual.' : `Revisión del arnés sin bloqueantes${rv.round ? ` (ronda ${rv.round}, ${rv.mode || 'completa'})` : ''}.`,
        ...(!d.sinRevisor && (rv.defectos || []).length ? ['', '## Posibles defectos de lógica, para mirar', ...rv.defectos.map((l) => `- ${l}`)] : []),
        ...(others.length ? ['', '## En los otros repos', ...others] : []),
      ].join('\n'),
    };
  }
  return out;
}

function executable(name) {
  const file = `${name}${process.platform === 'win32' ? '.exe' : ''}`;
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) if (fs.existsSync(path.join(dir, file))) return path.join(dir, file);
  return null;
}

function hostCli(ws) {
  const url = git(ws.gitRoot, ['config', '--get', 'remote.origin.url']).stdout.trim();
  const name = /gitlab/i.test(url) ? 'glab' : /github/i.test(url) ? 'gh' : null;
  const bin = name && executable(name);
  return bin ? { name, bin } : null;
}

function openMr(cli, ws, title, body) {
  const branch = branchOf(ws);
  const args = cli.name === 'glab'
    ? ['mr', 'create', '--source-branch', branch, '--target-branch', defaultOf(ws), '--title', title, '--description', body, '--remove-source-branch', '--yes']
    : ['pr', 'create', '--head', branch, '--base', defaultOf(ws), '--title', title, '--body', body];
  const r = spawnSync(cli.bin, args, { cwd: ws.gitRoot, encoding: 'utf8' });
  const url = ((r.stdout || '').match(/https?:\/\/\S+/g) || []).pop();
  return r.status === 0 && url ? { url, ref: (url.match(/(\d+)\/?$/) || [null, url])[1] } : { error: firstLine(r.stderr || r.stdout || (r.error && r.error.message) || 'sin salida') };
}

function updateMr(cli, ws, ref, body) {
  const args = cli.name === 'glab' ? ['mr', 'update', ref, '--description', body] : ['pr', 'edit', ref, '--body', body];
  return spawnSync(cli.bin, args, { cwd: ws.gitRoot, encoding: 'utf8' }).status === 0;
}

// El checkout principal del repo del workspace: lo que se anota de un issue tiene que seguir sirviendo
// cuando su worktree ya no existe.
const mainOf = (ws) => posix(ledger.mainCheckout(ws.gitRoot));

// La poda al cerrar una entrega (paso 1.7, 2026-12-14): de los ajustes guardados de cada repo subido se
// quita lo que ya está en origin/<rama por defecto> y en el HEAD de su checkout principal (lib/ajustes-git.js
// podar, que sin ajustes no lanza git). Lo de esta entrega todavía no llegó a la rama por defecto: se
// quita en una entrega o un arranque posteriores. No le dice nada a la persona: una nota en la timeline.
function pruneDelivered(project, wss) {
  const seen = new Set();
  for (const ws of wss) {
    if (!ws.manifest || seen.has(ws.manifest)) continue;
    seen.add(ws.manifest);
    try {
      const r = podar(ws.manifest, ws.defaultBranch || null);
      if (r.quitados.length) append(project.root, { event: 'note', stage: 'ajuste', result: 'podado', detail: `${ws.name}: ${r.quitados.join('; ')} · ya está en origin y en el checkout principal` });
    } catch {
      /* la poda nunca frena la entrega */
    }
  }
}

// Un ajuste se publica una vez (2026-12-14): los que viajaron en un commit de este repo quedan marcados en
// el almacén cuando su push sale bien, con la rama subida y el commit que los llevó, y ship ya no los
// vuelve a escribir (lib/ajustes-git.js plan). Sin la marca, un ajuste que llegó a develop y que el equipo
// después quitó ahí volvía en cada entrega siguiente desde esta máquina. Solo si ese commit está en lo que
// se subió; uno de una entrega anterior que todavía no salió espera a su push. Nunca frena la entrega.
function markTraveled(project, d, ws, rama) {
  const mine = (d.viajaron || []).filter((v) => !v.subido && key(v.repo) === key(ws.gitRoot));
  if (!mine.length) return;
  for (const v of mine) {
    if (git(ws.gitRoot, ['merge-base', '--is-ancestor', v.sha, 'HEAD']).status !== 0) continue;
    try {
      ajustes.marcar(path.dirname(path.dirname(v.manifest)), v.ids, { rama, sha: v.sha });
      v.subido = true;
    } catch {
      /* sin marca, el ajuste vuelve a viajar en la entrega siguiente, como antes */
    }
  }
  const saved = readJsonFile(deliveryFile(project));
  if (saved) fs.writeFileSync(deliveryFile(project), JSON.stringify({ ...saved, viajaron: d.viajaron }, null, 2) + '\n');
}

// opts: { sinMr, a }. Sin MR, por la entrega push del manifiesto o porque la persona lo pidió en su
// mensaje («solo sube sin MR», «súbelo a base-main»): sube la rama del issue, o con un destino (--a, o
// integration.targetBranch) la lleva a esa rama como avance directo, nunca con force; no abre MR, el
// issue queda subido con lo que se hizo y el worktree se queda. La rama destino no se anota como rama
// del issue: el cierre de lo mergeado borra de origin las ramas anotadas, y feature/base-main es de
// todos (el incidente de la 0.8.7 fue eso con la rama de la sesión).
function deliverPush(project, say, keep = false, opts = {}) {
  const d = readJsonFile(deliveryFile(project));
  if (!d || !d.committedAt || !Array.isArray(d.order)) die('ship: no hay commits de esta entrega; corre ship.js deliver y deliver --commit');
  const target = opts.a || pushTarget(project);
  const noMr = Boolean(opts.sinMr || opts.a || mergeMode(project) === 'push');
  if (target && git(project.root, ['check-ref-format', '--branch', target]).status !== 0) die(`ship: "${target}" no es un nombre de rama válido`);
  const answered = read(project.root).some((e) => e.stage === 'turno' && e.result === 'respuesta' && Date.parse(e.at) > Date.parse(d.committedAt));
  if (!answered) die('ship: el push y los MR necesitan el sí de la persona en un mensaje suyo, después del commit; pregúntale y espera su respuesta', 1);
  const msgs = readJsonFile(messagesFile(project)) || {};
  // Sube también lo que una vuelta anterior de esta entrega commiteó y no subió: tras un «corrige primero»,
  // la vuelta nueva puede commitear en un solo repo, y el commit del otro se quedaba en local sin MR.
  const sent = new Set(d.order.map((n) => project.workspaces.find((w) => w.name === n)).filter(Boolean).map(branchOf));
  d.order = [...new Set([...d.order, ...unpushed(project).filter((x) => sent.has(x.branch)).map((x) => x.ws.name)])];
  const all = d.order.map((n) => project.workspaces.find((w) => w.name === n)).filter(Boolean);
  for (const ws of all.filter((w) => !hasOrigin(w))) say(`${ws.name}: sin remoto origin; su commit queda en local`);
  const wss = all.filter(hasOrigin);
  d.order = wss.map((w) => w.name);
  // Las zonas de riesgo de lo que se sube sin haber pasado por el stage de esta entrega (un commit a mano,
  // o el de una vuelta anterior): sin esto el MR salía sin su línea de revisión humana.
  d.risk = d.risk || {};
  for (const ws of wss) {
    const sent = lines(git(ws.dir, ['log', '--format=', '--name-only', '--relative', 'HEAD', '--not', '--remotes', '--']).stdout);
    d.risk[ws.name] = [...new Set([...(d.risk[ws.name] || []), ...riskFiles(project, ws, sent)])];
    delivered(d, ws.name, sent);
  }
  for (const ws of wss.filter((w) => !msgs[w.name])) {
    const [asunto, ...cuerpo] = git(ws.gitRoot, ['log', '--reverse', '--format=%s%n%b%x00', 'HEAD', '--not', '--remotes', '--']).stdout.split('\0')[0].trim().split('\n');
    if (asunto) msgs[ws.name] = { asunto, cuerpo: cuerpo.join('\n').trim() };
  }
  const seen = new Set();
  for (const ws of wss.filter((w) => !seen.has(w.gitRoot) && seen.add(w.gitRoot))) {
    const p = git(ws.gitRoot, target ? ['push', 'origin', `HEAD:refs/heads/${target}`] : ['push', '-u', 'origin', branchOf(ws)]);
    addToReport(d.informe, `Push de ${ws.name}`, `${p.stdout}${p.stderr}`);
    if (p.status !== 0) {
      const why = lines(p.stderr).find((l) => /rejected|error:|fatal:/i.test(l)) || firstLine(p.stderr);
      say(`FALLA ${ws.name}: el push no salió: ${why.trim()}`);
      if (/rejected|non-fast-forward|fetch first/i.test(p.stderr)) {
        say(target
          ? `siguiente: origin/${target} tiene commits que esta rama no trae: díselo a la persona y, con su sí, trae origin/${target} a la rama del issue (git fetch y git merge origin/${target}), verifica y vuelve a /arnes:ship`
          : 'siguiente: la rama de origin tiene commits que esta no: dile a la persona que escriba /arnes:sync para traerla, y después /arnes:ship otra vez');
      }
      finish(project, d, 'fail', `el push de ${ws.name} falló`, say);
      return 1;
    }
    markTraveled(project, d, ws, target || branchOf(ws));
    if (target) {
      say(`${ws.name}: ${branchOf(ws)} subida a origin/${target}, como avance directo y sin MR`);
      continue;
    }
    I.record(project, { pushed: [{ repo: mainOf(ws), branch: branchOf(ws), sha: git(ws.gitRoot, ['rev-parse', 'HEAD']).stdout.trim() }] });
    say(`${ws.name}: ${branchOf(ws)} subida a origin${noMr ? ', sin MR' : ''}`);
  }
  pruneDelivered(project, wss);
  const issues = (args) => (spawnSync(process.execPath, [path.join(__dirname, 'issues.js'), ...args], { cwd: process.cwd(), encoding: 'utf8' }).stdout || '').trimEnd();
  if (noMr) {
    const how = target ? `push a ${target}, sin MR` : 'push sin MR';
    I.setState(project, 'subido', how);
    finish(project, d, 'ok', how, say);
    // Desde la 0.9.1 lo subido sin MR se cierra solo cuando su rama llega a su destino (lib/issues.js landed),
    // en una entrega que no sea la suya (issues.js mergeados) y después de una semana sin tocarse
    // (lib/issues.js closesAt); antes no se cerraba nunca (2026-12-14).
    say('lo que se creó para este issue se queda: la entrega va sin MR, y el worktree sigue para un retoque o el próximo pedido; con su rama en su destino y una semana sin tocarlo, se cierra solo en otra entrega, o antes con /arnes:cerrar');
    say(issues(['cerrar', '--mergeados', '--write']).replace(/^ningún issue mergeado.*$/m, ''));
    return 0;
  }
  I.setState(project, 'subido', 'push');
  const links = {};
  const opened = [];
  let toPaste = false;
  for (const ws of wss) {
    const cli = hostCli(ws);
    const b = mrBodies(project, d, msgs, links)[ws.name];
    if (!cli) {
      toPaste = true;
      addToReport(d.informe, `MR de ${ws.name}, para pegar: ${b.title}`, b.body);
      say(`${ws.name}: sin glab ni gh para su remoto; el título y el cuerpo del MR quedaron en el informe, listos para pegar`);
      continue;
    }
    const r = openMr(cli, ws, b.title, b.body);
    const same = (p) => p.branch === branchOf(ws) && path.resolve(p.repo).toLowerCase() === path.resolve(mainOf(ws)).toLowerCase();
    const prior = r.error && /already exists|ya existe|\b409\b/i.test(r.error) && I.list(project).find((o) => o.state === 'subido' && [...(o.pushed || []), ...(o.branches || [])].some(same) && (o.mr || []).some((m) => path.resolve(m.repo).toLowerCase() === path.resolve(mainOf(ws)).toLowerCase()));
    const priorRef = prior ? prior.mr.find((m) => path.resolve(m.repo).toLowerCase() === path.resolve(mainOf(ws)).toLowerCase()).ref : null;
    if (prior && I.mrState({ repo: mainOf(ws), ref: priorRef }) === 'open') {
      const ref = priorRef;
      I.record(project, { mr: [{ repo: mainOf(ws), ref }] });
      I.setState(project, 'subido', `MR ${ref}`);
      opened.push({ ws, cli, ref, prior: true });
      say(`${ws.name}: el MR ${ref} de esta rama ya estaba abierto (${prior.slug}); el push lo actualizó`);
      continue;
    }
    if (r.error) {
      toPaste = true;
      addToReport(d.informe, `MR de ${ws.name}, para pegar: ${b.title}`, b.body);
      say(`${ws.name}: ${cli.name} no abrió el MR (${r.error}); el cuerpo quedó en el informe, listo para pegar`);
      continue;
    }
    links[ws.name] = r.url;
    opened.push({ ws, cli, ref: r.ref });
    I.record(project, { mr: [{ repo: mainOf(ws), ref: r.ref }] });
    I.setState(project, 'subido', `MR ${r.ref}`);
    say(`${ws.name}: MR ${r.url}`);
  }
  for (const o of opened.filter((x) => !x.prior && Object.keys(links).some((n) => n !== x.ws.name))) {
    if (!updateMr(o.cli, o.ws, o.ref, mrBodies(project, d, msgs, links)[o.ws.name].body)) say(`${o.ws.name}: no pude agregar al MR los enlaces de los otros repos`);
  }
  // El MR recién abierto no se consulta en esta misma entrega: su registro queda como recién consultado.
  const mine = opened.length && I.current(project) ? I.readIssue(project, I.current(project).slug) : null;
  if (mine) fs.writeFileSync(I.fileOf(project, mine.slug), JSON.stringify({ ...mine, checkedAt: new Date().toISOString() }, null, 2) + '\n');
  finish(project, d, 'ok', opened.length ? `MR ${opened.map((o) => o.ref).join(', ')}` : 'push sin MR: cuerpos para pegar', say);
  // El sí del push cierra también lo local: subir es donde termina la sesión, y volver después a
  // escribir /arnes:cerrar era un paso que nadie daba.
  // Con un MR por pegar a mano, su cuerpo está en el informe: borrarlo ahora dejaría a la persona sin él.
  if (toPaste) say('lo que se creó para este issue se queda por ahora: el cuerpo del MR está en el informe, para pegarlo; /arnes:cerrar lo borra después');
  else if (keep) say('lo que se creó para este issue se queda, como pidió la persona; /arnes:cerrar lo borra cuando quiera');
  else say(issues(['clean', '--actual', '--write']));
  say(issues(['cerrar', '--mergeados', '--write']).replace(/^ningún issue mergeado.*$/m, ''));
  if (!keep && !toPaste) say('siguiente: si arriba dice «falta … sal de él», sal del worktree con ExitWorktree y action "remove" (si no te deja porque la sesión no es su dueña, sal con action "keep" y no lo borres a mano: se borra solo cuando el issue cierre); el informe se fue con lo del issue, así que a la persona dile los enlaces de los MR. No hay más pasos: cuando el MR se mergee, el issue se cierra solo con la próxima entrega');
  return 0;
}

function deliver(project, o) {
  const say = (l) => {
    if (l) console.log(l);
  };
  if (o.commit) return deliverCommit(project, say);
  if (o.push) return deliverPush(project, say, o.dejar, { sinMr: o.sinMr, a: o.a });
  if (o.sinPush) {
    finish(project, readJsonFile(deliveryFile(project)), 'ok', 'commit sin push', say);
    return 0;
  }
  return deliverPrepare(project, o, say);
}

module.exports = { shipping, mrBodies };

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) help(__filename);
  const [mode, arg, extra] = argv;
  const usage = 'uso: ship.js deliver [--rama <r>] [--solo-commit] | deliver --commit | deliver --push [--dejar] [--sin-mr] [--a <rama>] | deliver --sin-push | check | branch <rama> | stage <ws> | committed <ws> | merge start|finish|abort';
  if (mode === 'deliver') {
    let o;
    try {
      o = parseArgs({ args: argv.slice(1), options: { rama: { type: 'string' }, 'solo-commit': { type: 'boolean' }, commit: { type: 'boolean' }, push: { type: 'boolean' }, 'sin-push': { type: 'boolean' }, dejar: { type: 'boolean' }, 'sin-mr': { type: 'boolean' }, a: { type: 'string' } } }).values;
    } catch {
      die(usage);
    }
    const phases = [o.commit, o.push, o['sin-push']].filter(Boolean).length;
    if (phases > 1 || (phases && (o.rama || o['solo-commit'])) || ((o.dejar || o['sin-mr'] || o.a !== undefined) && !o.push) || o.a === '') die(usage);
    process.exit(deliver(requireProject(), { rama: o.rama, soloCommit: o['solo-commit'], commit: o.commit, push: o.push, sinPush: o['sin-push'], dejar: o.dejar, sinMr: o['sin-mr'], a: o.a }));
  }
  if (mode === 'merge') {
    if (extra || !['start', 'finish', 'abort'].includes(arg)) die(usage);
    const project = requireProject();
    process.exit(arg === 'start' ? mergeStart(project) : mergeEnd(project, arg === 'finish'));
  }
  if (extra || !['check', 'branch', 'stage', 'committed'].includes(mode) || (mode === 'check') === Boolean(arg)) die(usage);
  const project = requireProject();
  if (mode === 'check') process.exit(check(project));
  if (mode === 'branch') process.exit(branch(project, arg));
  if (mode === 'committed') process.exit(committed(project, arg));
  process.exit(stage(project, arg));
}

if (require.main === module) main();
