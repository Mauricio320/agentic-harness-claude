#!/usr/bin/env node
// Un cambio de configuración que la persona aprueba en el chat (docs/PLAN.md §6.2), sin teclear
// /arnes:init --ajustar. Como el plan: el modelo lo propone por escrito, termina el turno, y solo la
// respuesta de la persona lo aprueba.
//
// Un .claude/harness.json no se abre para Edit desde la 0.9.0 (2026-12-14): lo aprobado es una lista de
// operaciones que se guarda fuera del árbol (lib/ajustes.js) y que manifest.js read aplica encima del
// archivo de la rama, en el checkout principal y en todos los worktrees del repo. Reescribir el archivo
// dejaba «M .claude/harness.json», git se negaba a cambiar de rama, traer o mezclar, y la persona
// terminaba corriendo git (57995e1b, 9ad32965, c97beca0). Los demás archivos de configuración
// (settings*.json, rules/, hooks/) siguen como antes: aprobar los abre ese turno. Un harness.json que no
// se puede leer ni de HEAD también, porque no hay sobre qué guardar.
//
//   propone --archivo <ruta>... --detalle <qué cambia y por qué> [--local]
//            los archivos tienen que ser configuración de este proyecto (lib/configuracion.js).
//            Por cada harness.json, un borrador en .tmp/harness/ajuste/<repo>.json: sin borrador, o con
//            uno igual a la configuración efectiva, lo escribe con la efectiva, imprime "borrador: <ruta>"
//            y "siguiente: edita el borrador con Edit y vuelve a correr esto mismo", y sale con 3 sin
//            anotar nada. Un borrador más viejo que el último turno de la persona (su nota "respuesta") es
//            de otra conversación y cuenta como si no existiera. Con uno distinto, sus operaciones son
//            diff(efectiva, borrador); si el borrador no es JSON o no valida contra el schema lo dice y no
//            anota nada (1).
//            Anota la propuesta (nota "propuesta" de la etapa ajuste: archivos, detalle, local y, por cada
//            harness.json, manifiestos [{ archivo, borrador, ops, huella }]), borra el borrador y la
//            imprime con el cambio en
//            palabras («api · defaultBranch: main → develop», «api · riskPaths: 3 más (…)»). El modelo se
//            la dice a la persona en una o dos frases, sin tecnicismos, y termina el turno.
//            --local: el ajuste es de esta máquina (un puerto, una ruta) y nunca se publica en el repo
//   aprueba  si después de la última propuesta, sin aprobar todavía, la última respuesta es de la persona
//            escrita en el composer (la nota "respuesta" de UserPromptSubmit con origen composer, el que
//            deja arnes-mod, su sha256 y sin marcas). Un agente, un mensaje de bridge o sdk, una respuesta
//            sin propuesta previa o una propuesta ya aprobada no aprueban nada (1).
//            Guarda en el almacén las operaciones anotadas al proponer, no las del borrador de ahora,
//            sobre el archivo de la rama, y borra el borrador: el harness.json no cambia. Los demás
//            archivos los abre solo durante este turno (start ajuste, que cuenta como init en curso,
//            timeline.js PREP), y el Stop los cierra al terminar el turno y anota qué cambió.
//            Anota la nota "aprobado" con la respuesta: archivos (los que abrió) y guardados (los
//            harness.json)
//   guarda --archivo <harness.json>... --detalle <texto> [--local]
//            lo que corre /arnes:init --ajustar sobre un harness.json: el mismo borrador que propone, y
//            con init o setup en curso (los abrió la persona) guarda sin propuesta ni respuesta; sin
//            init en curso, 1. Anota la nota "guardado"
//   resuelve [--archivo <harness.json>]
//            un harness.json en conflicto en el índice de git (un merge, un rebase o un cherry-pick), o
//            con las marcas ya en el stage por un git add (lo devuelve al conflicto con checkout -m):
//            escribe merge3(base, nuestro, el que llega), con el fin de línea del archivo, lo agrega al
//            stage y dice en una línea qué eligió. Las listas de textos quedan con la unión; un valor que
//            cambiaron los dos lados lo gana el que llega. Sin --archivo, los de los repos del proyecto y
//            del cwd. Anota la nota "resuelto". Sin ninguno en conflicto, o con un lado borrado o que no
//            es JSON, 1
// Uso: node ajuste.js propone --archivo <ruta>... --detalle <texto> [--local]
//      node ajuste.js aprueba
//      node ajuste.js guarda --archivo <ruta>... --detalle <texto> [--local]
//      node ajuste.js resuelve [--archivo <ruta>]
// Exit: 0 anotada, aprobada, guardada o resuelta · 1 aprueba o guarda negados, borrador que no es JSON o
//       no valida, o nada que resolver (el motivo en stderr) · 2 uso inválido, sin manifiesto o un archivo
//       que no es configuración del proyecto · 3 borrador escrito: falta editarlo con Edit

'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { loadProject, posix, read: readManifest, validate, harnessDir, kebab } = require('./lib/manifest.js');
const { append, read, prepOpen } = require('./lib/timeline.js');
const { configRoot, configHome } = require('./lib/configuracion.js');
const ajustes = require('./lib/ajustes.js');
const { git, lines, help, die } = require('./lib/exec.js');

const isProposal = (e) => e.stage === 'ajuste' && e.event === 'note' && e.result === 'propuesta';
const isAnswer = (e) => e.stage === 'turno' && e.result === 'respuesta';
const isManifest = (f) => path.basename(f) === 'harness.json' && path.basename(path.dirname(f)) === '.claude';
const rootOf = (f) => path.dirname(path.dirname(f));
const MANIFEST_RE = /(^|\/)\.claude\/harness\.json$/;

const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const same = (a, b) => (process.platform === 'win32' ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));

// Los archivos de --archivo, que tienen que ser configuración de este proyecto. → [{ abs, rel }]
function configFiles(project, archivos) {
  const files = archivos.map((a) => path.resolve(a));
  const bad = files.filter((f) => !configRoot(f) || !same(configHome(configRoot(f)), project.root));
  if (bad.length) die(`ajuste: ${bad.map(posix).join(', ')} no es configuración de este proyecto (un .claude/harness.json, settings*.json, rules/ o hooks/)`);
  return files.map((abs) => ({ abs, rel: posix(path.relative(real(project.root), real(abs))) || '.' }));
}

// Un harness.json va por el almacén si se puede leer, del árbol o de HEAD (manifest.js read).
const stored = (f) => isManifest(f.abs) && readManifest(f.abs).data !== undefined;

// El borrador de ese manifiesto: .tmp/harness/ajuste/<repo>.json del proyecto, con el nombre del repo
// dentro de la carpeta, o el del manifiesto si es el de la raíz.
function draftOf(project, abs, data) {
  const rel = posix(path.relative(project.root, rootOf(abs)));
  const name = kebab(rel && !rel.startsWith('..') ? rel : String((data && data.name) || path.basename(rootOf(abs)))) || 'manifiesto';
  return path.join(harnessDir(project), 'ajuste', `${name}.json`);
}

// Cuándo empezó el último turno de la persona (su nota "respuesta"), en ms, o null si no hay ninguna.
function lastTurn(project) {
  const last = read(project.root).filter(isAnswer).pop();
  const at = last ? Date.parse(last.at) : NaN;
  return Number.isNaN(at) ? null : at;
}

// Los borradores de esos manifiestos. Si falta alguno, o alguno es igual a la efectiva, los escribe,
// dice qué sigue y devuelve null. Si no, → [{ rel, abs, draft, base, ops, words }]; un borrador que no
// es JSON o no valida sale con 1 sin anotar nada.
// Un borrador más viejo que el último turno de la persona es de otra conversación y no vale: se
// reescribe como si no existiera. Uno abandonado (la persona dijo que no, o no contestó) se colaba días
// después en la propuesta siguiente, con el detalle nuevo y sin que nadie lo editara esa vez (2026-12-14).
function changes(project, files) {
  const out = [];
  const fresh = [];
  const since = lastTurn(project);
  for (const f of files) {
    const m = readManifest(f.abs);
    const draft = draftOf(project, f.abs, m.data);
    let text = null;
    try {
      if (since === null || fs.statSync(draft).mtimeMs >= since) text = fs.readFileSync(draft, 'utf8');
    } catch {
      /* sin borrador todavía */
    }
    let data = null;
    if (text !== null) {
      try {
        data = JSON.parse(text.replace(/^﻿/, ''));
      } catch (e) {
        die(`ajuste: el borrador ${posix(draft)} no es JSON (${e.message}); corrígelo con Edit y vuelve a correr esto mismo. No anoté nada.`, 1);
      }
    }
    // Igual a la efectiva es sin operaciones: reordenar los workspaces, por ejemplo, no es un cambio.
    if (data === null || !ajustes.diff(m.data, data).length) {
      fs.mkdirSync(path.dirname(draft), { recursive: true });
      fs.writeFileSync(draft, `${JSON.stringify(m.data, null, 2)}\n`);
      fresh.push(draft);
      continue;
    }
    const errs = validate(data);
    if (errs.length) die(`ajuste: el borrador ${posix(draft)} no valida; no anoté nada:\n  ${errs.join('\n  ')}`, 1);
    const ops = ajustes.diff(m.data, data);
    out.push({ ...f, draft, base: m.data, ops, words: ajustes.changeText(m.data, ops) });
  }
  if (!fresh.length) return out;
  for (const d of fresh) console.log(`borrador: ${posix(d)}`);
  console.log('siguiente: edita el borrador con Edit y vuelve a correr esto mismo; lo que cambie respecto de la configuración de ahora es la propuesta. El harness.json no se edita.');
  return null;
}

function propone(project, archivos, detalle, local) {
  const files = configFiles(project, archivos);
  const ready = changes(project, files.filter(stored));
  if (!ready) return 3;
  const rel = files.map((f) => f.rel);
  const manifiestos = ready.map((r) => ({ archivo: r.rel, borrador: posix(r.draft), ops: r.ops, huella: ajustes.fingerprint(r.ops) }));
  append(project.root, {
    event: 'note',
    stage: 'ajuste',
    result: 'propuesta',
    detail: `${rel.join(', ')} · ${detalle}`,
    archivos: rel,
    detalle,
    manifiestos: manifiestos.length ? manifiestos : undefined,
    local: local || undefined,
  });
  // Lo anotado es lo que aprueba guarda: el borrador ya no sirve, y dejarlo era lo que se colaba después.
  for (const r of ready) fs.rmSync(r.draft, { force: true });
  const shown = files.flatMap((f) => [`- ${f.rel}`, ...((ready.find((r) => r.abs === f.abs) || {}).words || []).map((w) => `  ${w}`)]);
  console.log(['propuesta de configuración:', ...shown, `cambio: ${detalle}`, ...(local ? ['solo esta máquina: no se publica en el repo'] : [])].join('\n'));
  console.log(`siguiente: dile a la persona en una o dos frases qué cambia y por qué, con sus palabras y sin nombres de scripts${local ? ', que es solo de esta máquina,' : ''} y que lo aprueba respondiendo que sí; termina el turno. Con su sí, corre ajuste.js aprueba.`);
  return 0;
}

// Guarda en el almacén de cada manifiesto sus operaciones, sobre el archivo de la rama, y borra su
// borrador. → las líneas "<archivo> · <cambio en palabras>"
function save(list, detalle, local) {
  const all = list.map((s) => ({ ...s, m: readManifest(s.abs) }));
  const unread = all.find((s) => s.m.branch === undefined);
  if (unread) die(`ajuste: ${unread.rel} no se puede leer, ni del árbol ni de HEAD; no guardé nada`, 1);
  return all.map((s) => {
    ajustes.record(rootOf(s.abs), { detalle, local: Boolean(local), ops: s.ops }, s.m.branch);
    if (s.draft) fs.rmSync(s.draft, { force: true });
    return `${s.rel} · ${ajustes.changeText(s.m.data, s.ops).join('; ')}`;
  });
}

const SAVED = 'el harness.json no cambia: vale desde ya en este checkout y en los worktrees de ese repo. Di en una línea qué cambió.';

function aprueba(project) {
  const entries = read(project.root);
  const i = entries.map(isProposal).lastIndexOf(true);
  if (i < 0) die('ajuste: no hay una propuesta de configuración; propónla primero con ajuste.js propone y espera la respuesta de la persona', 1);
  const after = entries.slice(i + 1);
  if (after.some((e) => e.stage === 'ajuste' && e.result === 'aprobado')) die('ajuste: esa propuesta ya se aprobó y se cerró; un cambio nuevo es otra propuesta', 1);
  const last = entries.filter(isAnswer).pop();
  const fromPerson = last && after.includes(last) && last.origen === 'composer' && /^[0-9a-f]{64}$/.test(last.hash || '') && !last.marcas && !last.comando;
  if (!fromPerson) {
    die('ajuste: la aprobación tiene que venir de la persona, escrita en el chat después de la propuesta. Un agente, un mensaje remoto o del host (bridge, sdk) no aprueban; ella también puede escribir /arnes:init --ajustar.', 1);
  }
  const p = entries[i];
  const manifiestos = Array.isArray(p.manifiestos) ? p.manifiestos : [];
  if (manifiestos.some((s) => !Array.isArray(s.ops) || ajustes.fingerprint(s.ops) !== s.huella)) die('ajuste: la propuesta anotada no cuadra con su huella; propón el cambio otra vez', 1);
  const todos = p.archivos || [];
  const archivos = todos.filter((a) => !manifiestos.some((s) => s.archivo === a));
  const saved = save(manifiestos.map((s) => ({ rel: s.archivo, abs: path.resolve(project.root, s.archivo), draft: s.borrador && path.resolve(s.borrador), ops: s.ops })), p.detalle || p.detail, p.local);
  append(project.root, {
    event: 'note',
    stage: 'ajuste',
    result: 'aprobado',
    detail: `${todos.join(', ')} · respuesta ${last.hash.slice(0, 12)}`,
    archivos,
    guardados: manifiestos.length ? manifiestos.map((s) => s.archivo) : undefined,
    hash: last.hash,
  });
  for (const s of saved) console.log(`guardado: ${s}`);
  if (saved.length) console.log(SAVED);
  if (!archivos.length) return 0;
  append(project.root, { event: 'start', stage: 'ajuste', detail: archivos.join(', ') });
  console.log(`configuración abierta solo este turno: ${archivos.join(', ')}. Aplica el cambio con Edit, valida con lib/manifest.js show si es un harness.json, y di en una línea qué cambió; al terminar el turno se vuelve a cerrar.`);
  return 0;
}

// /arnes:init --ajustar lo pide la persona: con init o setup en curso, un harness.json se guarda igual
// que con aprueba, sin propuesta ni respuesta.
function guarda(project, archivos, detalle, local) {
  const files = configFiles(project, archivos);
  const other = files.find((f) => !stored(f));
  if (other) die(`ajuste: guarda es para un .claude/harness.json que se puede leer; ${other.rel} se edita con Edit mientras init está en curso`);
  const ready = changes(project, files);
  if (!ready) return 3;
  if (!['init', 'setup'].includes(prepOpen(read(project.root)))) {
    die('ajuste: guarda corre solo con /arnes:init --ajustar en curso, que lo pide la persona. Fuera de init, propón el cambio con ajuste.js propone y espera su sí.', 1);
  }
  const saved = save(ready, detalle, local);
  append(project.root, { event: 'note', stage: 'ajuste', result: 'guardado', detail: `${ready.map((r) => r.rel).join(', ')} · ${detalle}`, guardados: ready.map((r) => r.rel), local: local || undefined });
  for (const s of saved) console.log(`guardado: ${s}`);
  console.log(SAVED);
  return 0;
}

const topOf = (dir) => {
  if (!fs.existsSync(dir)) return null;
  const r = git(dir, ['rev-parse', '--show-toplevel']);
  return r.status === 0 ? path.resolve(r.stdout.trim()) : null;
};

// Los harness.json en conflicto en el índice: el de --archivo, o los de los repos del proyecto y del cwd.
// → [{ repo, rel }]
function conflicted(project, archivo) {
  const found = [];
  if (archivo) {
    const abs = path.resolve(archivo);
    const top = topOf(path.dirname(abs));
    if (top) found.push({ repo: top, rel: posix(path.relative(top, abs)) });
  } else {
    const tops = [process.cwd(), ...(project ? [project.root, ...project.workspaces.map((w) => w.gitRoot)] : [])].map(topOf).filter(Boolean);
    for (const repo of [...new Set(tops)]) {
      const r = git(repo, ['diff', '--name-only', '--diff-filter=U']);
      for (const rel of lines(r.stdout).filter((l) => MANIFEST_RE.test(l))) found.push({ repo, rel });
      if (!found.some((t) => t.repo === repo && t.rel === '.claude/harness.json')) found.push({ repo, rel: '.claude/harness.json' });
    }
  }
  for (const t of found) reopen(t.repo, t.rel);
  return found.filter((t) => lines(git(t.repo, ['ls-files', '-u', '--', t.rel]).stdout).length);
}

// Un git add -A en medio del merge deja el manifiesto con las marcas en el stage, ya sin conflicto en el
// índice, y el guard niega el commit que lo lleva y manda aquí (2026-12-14). git guarda los tres lados al
// resolver (resolve-undo) y checkout -m los devuelve. Solo si lo del stage no es JSON: lo que parsea no se
// toca. Y solo si el árbol es igual al stage: sin lados guardados, checkout -m no falla sino que copia el
// stage al árbol, y una edición del árbol se perdía (2026-12-14).
function reopen(repo, rel) {
  const staged = git(repo, ['show', `:0:${rel}`]);
  if (staged.status !== 0 || git(repo, ['diff', '--quiet', '--', rel]).status !== 0) return;
  try {
    JSON.parse(staged.stdout.replace(/^﻿/, ''));
  } catch {
    git(repo, ['checkout', '-m', '--', rel]);
  }
}

// 57995e1b (2026-12): con el harness.json en conflicto, propone no lo reconocía y la sesión terminó
// pidiéndole git a la persona. resuelve junta los dos lados sin preguntar (2026-12-14).
function resuelve(project, archivo) {
  const list = conflicted(project, archivo);
  if (!list.length) die('ajuste: no hay ningún .claude/harness.json en conflicto que resolver', 1);
  const done = [];
  for (const t of list) {
    const abs = path.join(t.repo, t.rel);
    const shown = posix(path.relative(project ? project.root : t.repo, abs)) || t.rel;
    const side = (n) => {
      const r = git(t.repo, ['show', `:${n}:${t.rel}`]);
      return r.status === 0 ? r.stdout : null;
    };
    const [base, ours, theirs] = [1, 2, 3].map(side);
    if (ours === null || theirs === null) die(`ajuste: ${shown}: un lado lo borró y el otro lo cambió; eso no lo junto`, 1);
    const parse = (text, which) => {
      try {
        return JSON.parse(text.replace(/^﻿/, ''));
      } catch {
        return die(`ajuste: ${shown}: ${which} no es JSON; no lo junto`, 1);
      }
    };
    const r = ajustes.merge3(base === null ? {} : parse(base, 'la versión común'), parse(ours, 'nuestro lado'), parse(theirs, 'el lado que llega'));
    const errs = validate(r.data);
    if (errs.length) die(`ajuste: ${shown}: lo juntado no valida; no lo escribí:\n  ${errs.join('\n  ')}`, 1);
    // El fin de línea y el salto final, los del archivo del árbol (con autocrlf, el blob trae LF).
    let now = ours;
    try {
      now = fs.readFileSync(abs, 'utf8');
    } catch {
      /* sin archivo en el árbol: el de nuestro lado */
    }
    const eol = now.includes('\r\n') ? '\r\n' : '\n';
    fs.writeFileSync(abs, `${JSON.stringify(r.data, null, 2).replace(/\n/g, eol)}${/\n$/.test(ours) ? eol : ''}`);
    const add = git(t.repo, ['add', '--', t.rel]);
    if (add.status !== 0) die(`ajuste: ${shown}: escrito, pero git add falló: ${add.stderr.trim()}`, 1);
    done.push(shown);
    console.log(`resuelto ${shown}: junté los dos lados (las listas quedan con las rutas de ambos)${[...r.conflicts, ...r.skipped.map((s) => `se saltó ${s}`)].map((c) => `; ${c}`).join('')}`);
  }
  append(project ? project.root : list[0].repo, { event: 'note', stage: 'ajuste', result: 'resuelto', detail: done.join(', ') });
  return 0;
}

module.exports = { propone, aprueba, guarda, resuelve };

function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { archivo: { type: 'string', multiple: true }, detalle: { type: 'string' }, local: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (e) {
    die(`ajuste: ${e.message}`);
  }
  if (args.values.help) help(__filename);
  const [mode, extra] = args.positionals;
  const o = args.values;
  const usage = 'uso: ajuste.js propone --archivo <ruta>... --detalle <texto> [--local] | aprueba | guarda --archivo <ruta>... --detalle <texto> [--local] | resuelve [--archivo <ruta>]';
  if (extra || !['propone', 'aprueba', 'guarda', 'resuelve'].includes(mode)) die(usage);
  if (['propone', 'guarda'].includes(mode) && !(o.archivo && o.archivo.length && o.detalle && o.detalle.trim())) die(usage);
  if (mode === 'aprueba' && (o.archivo || o.detalle || o.local)) die(usage);
  if (mode === 'resuelve' && ((o.archivo && o.archivo.length > 1) || o.detalle || o.local)) die(usage);
  // Con el manifiesto inválido también: arreglarlo es un ajuste, y nada más corre hasta entonces. Un
  // conflicto se resuelve aunque no haya proyecto que cargar.
  const project = loadProject();
  if (!project && mode !== 'resuelve') die(`sin manifiesto: no hay .claude/harness.json subiendo desde ${posix(process.cwd())}`);
  const run = {
    propone: () => propone(project, o.archivo, o.detalle.trim(), o.local),
    aprueba: () => aprueba(project),
    guarda: () => guarda(project, o.archivo, o.detalle.trim(), o.local),
    resuelve: () => resuelve(project, o.archivo && o.archivo[0]),
  };
  process.exit(run[mode]());
}

if (require.main === module) main();
