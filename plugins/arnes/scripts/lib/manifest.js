#!/usr/bin/env node
// Manifiesto del arnés (docs/PLAN.md §5): lo busca subiendo desde un directorio, compone el de
// repo con la composición de carpeta que lo liste, valida contra schema/harness.schema.json y
// resuelve a qué workspace pertenece una ruta. Se busca desde el `cwd` recibido, nunca desde
// CLAUDE_PROJECT_DIR: dentro de un worktree, solo el cwd sigue a Claude.
//
//
// Lo que se lee es la configuración efectiva (read): el archivo de la rama más los ajustes que la
// persona aprobó, guardados fuera del árbol (lib/ajustes.js). Un ajuste con el que el manifiesto deja
// de validar se salta y se dice; un archivo que no parsea (marcas de conflicto) se lee de HEAD. El
// proyecto lleva ajustes (los aplicados, con su file), skipped y fromHead (una línea cada uno).
// En un worktree enlazado de un repo que no versiona su manifiesto, se lee el de su checkout principal
// (sourceOf), y el proyecto sigue siendo el del worktree: su raíz, sus workspaces y su timeline.
//
// Uso: node manifest.js validate [archivo]   valida un harness.json; sin archivo, el proyecto que
//                                            se resuelve subiendo desde el cwd
//      node manifest.js which <ruta>          workspace al que pertenece una ruta
//      node manifest.js show                  proyecto resuelto: raíz y workspaces, y aparte los ajustes
//                                             guardados que lo componen
//      node manifest.js show <archivo>        ese manifiesto efectivo, en JSON por stdout; sus ajustes, los
//                                             saltados y la versión de HEAD, por stderr
//      node manifest.js show --json           lo mismo en JSON, para los mods (docs/PLAN.md §6.5b): cada
//                                             workspace con sus carpetas, sus comandos, sus riskPaths y
//                                             codeGlobs, y esos globs ya en regex (re.risk, re.code),
//                                             para que nadie más los traduzca; y ajustes, skipped y fromHead
// Exit: 0 ok · 1 manifiesto inválido, o ruta fuera de todo workspace · 2 uso inválido o sin manifiesto

'use strict';

const fs = require('fs');
const path = require('path');
const SCHEMA = require('../../schema/harness.schema.json');
const { globToRegExp } = require('./glob.js');
const ajustes = require('./ajustes.js');

const MANIFEST = path.join('.claude', 'harness.json');
const DEFAULT_CODE_GLOBS = ['**/*.{ts,tsx,js,jsx,vue,svelte,php,sql,py,go,cs,java,kt,rb,rs}'];

// ---------- validación: el subconjunto de JSON Schema que usa el schema del arnés ----------

function deref(s) {
  while (s && s.$ref) s = s.$ref.slice(2).split('/').reduce((o, k) => o[k], SCHEMA);
  return s;
}

function isType(v, t) {
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
  if (t === 'integer') return Number.isInteger(v);
  return typeof v === t;
}

// extra junta los campos que el schema no conoce, cada uno como { at, field }.
// No son errores: el manifiesto de un proyecto puede traer un campo de otra versión del arnés, o uno
// que alguien agregó a mano, y un arnés que se apaga entero por eso deja a la sesión sin nada.
function check(v, schema, at, errs, extra) {
  const s = deref(schema);
  const here = at || '(raíz)';
  if (s.type && !isType(v, s.type)) {
    errs.push(`${here}: debe ser ${s.type}`);
    return;
  }
  if ('const' in s && v !== s.const) errs.push(`${here}: debe ser ${JSON.stringify(s.const)}`);
  if (typeof v === 'number' && 'minimum' in s && v < s.minimum) errs.push(`${here}: debe ser ≥ ${s.minimum}`);
  if (typeof v === 'string') {
    if (s.minLength && v.length < s.minLength) errs.push(`${here}: no puede estar vacío`);
    if (s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${here}: "${v}" no cumple ${s.pattern}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems && v.length < s.minItems) errs.push(`${here}: necesita al menos ${s.minItems} elemento(s)`);
    if (s.items) v.forEach((x, i) => check(x, s.items, `${at}[${i}]`, errs, extra));
  }
  if (isType(v, 'object')) {
    for (const k of s.required || []) if (!(k in v)) errs.push(`${here}: falta "${k}"`);
    for (const [k, x] of Object.entries(v)) {
      const sub = s.properties && s.properties[k];
      if (sub) check(x, sub, at ? `${at}.${k}` : k, errs, extra);
      else if (s.additionalProperties === false) extra.push({ at: here, field: k });
      else if (isType(s.additionalProperties, 'object')) check(x, s.additionalProperties, at ? `${at}["${k}"]` : `["${k}"]`, errs, extra);
    }
  }
  for (const kw of ['anyOf', 'oneOf']) {
    if (!s[kw]) continue;
    const results = s[kw].map((b) => {
      const r = { errs: [], extra: [] };
      check(v, b, at, r.errs, r.extra);
      return r;
    });
    const passing = results.filter((r) => !r.errs.length);
    if (kw === 'oneOf' && passing.length > 1) errs.push(`${here}: coincide con más de una forma`);
    if (passing.length) {
      extra.push(...passing[0].extra);
      continue;
    }
    const onlyRequired = s[kw].every((b) => Object.keys(b).length === 1 && b.required);
    if (onlyRequired) errs.push(`${here}: necesita al menos uno de ${s[kw].flatMap((b) => b.required).join(', ')}`);
    // La forma más cercana es la que menos choca, contando también lo que no conoce.
    else errs.push(...results.reduce((a, b) => (b.errs.length + b.extra.length < a.errs.length + a.extra.length ? b : a)).errs);
  }
}

// Los campos que el schema no conoce, [{ at, field }]: se ignoran, y el manifiesto vale igual.
const unknownText = (x) => `${x.at}: campo desconocido "${x.field}"`;

function unknown(data) {
  const extra = [];
  check(data, SCHEMA, '', [], extra);
  return extra;
}

// Valida contra el schema y además lo que el schema no expresa: nombres y rutas sin repetir.
function validate(data) {
  const errs = [];
  check(data, SCHEMA, '', errs, []);
  if (errs.length) return errs;
  if (data.workspaces) {
    const seen = new Set();
    for (const ws of data.workspaces) {
      if (seen.has(ws.name)) errs.push(`workspaces: nombre repetido "${ws.name}"`);
      seen.add(ws.name);
    }
  }
  if (data.repos) {
    const seen = new Set();
    for (const r of data.repos) {
      const key = path.normalize(r.path).toLowerCase();
      if (seen.has(key)) errs.push(`repos: ruta repetida "${r.path}"`);
      seen.add(key);
    }
  }
  return errs;
}

// Valida contra una definición de $defs, para los archivos del arnés que no son el manifiesto
// (por ejemplo, la línea base de tests). Esos los escribe el arnés: un campo de más sí es un error.
function validateDef(name, data) {
  const errs = [];
  const extra = [];
  check(data, SCHEMA.$defs[name], '', errs, extra);
  return [...errs, ...extra.map(unknownText)];
}

// ---------- búsqueda y composición ----------

// Un manifiesto tiene dos rutas: la que identifica al repo o al worktree (<raíz>/.claude/harness.json,
// de donde salen la raíz del proyecto, sus workspaces y su timeline) y la que se lee (sourceOf). Son la
// misma salvo en un worktree enlazado de un repo que no versiona su manifiesto: el worktree nace sin
// él y se lee el de su checkout principal. Hasta la 0.8.11 el arnés se lo copiaba (lib/config-propia.js
// carry), y la copia dejaba «M .claude/harness.json» y contaba como trabajo al cerrar (2026-12-14).

// El checkout principal del worktree enlazado con raíz root, o null (root es el principal, un
// submódulo o no es un repo). Sin lanzar git, como lib/ajustes.js commonDir: findUp y read corren en
// cada llamada de herramienta.
function linkedMain(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, '.git'), 'utf8');
  } catch {
    return null; // sin .git, o .git es la carpeta del principal
  }
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!m) return null;
  const own = path.resolve(root, m[1]);
  let common;
  try {
    common = path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim());
  } catch {
    return null; // un submódulo: su carpeta de git no tiene commondir
  }
  return path.basename(common) === '.git' ? path.dirname(common) : null;
}

// El archivo que se lee para el manifiesto file: él mismo si existe; si no, el de su checkout principal
// cuando su raíz es un worktree enlazado y allá está. → la ruta, o null si no hay ninguno.
function sourceOf(file) {
  if (fs.existsSync(file)) return file;
  if (!isManifest(file)) return null;
  const main = linkedMain(rootOf(file));
  const other = main && path.join(main, MANIFEST);
  return other && fs.existsSync(other) ? other : null;
}

// → la ruta que identifica al manifiesto más cercano subiendo (sourceOf dice cuál se lee), o null
function findUp(startDir) {
  let dir = path.resolve(startDir);
  for (;;) {
    const f = path.join(dir, MANIFEST);
    if (sourceOf(f)) return f;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

function rootOf(file) {
  return path.dirname(path.dirname(file));
}

// Solo el manifiesto de una carpeta (<raíz>/.claude/harness.json) lleva ajustes y se lee de HEAD; otro
// archivo que se valida a mano (un borrador, un fixture) es lo que dice el archivo.
const isManifest = (file) => path.basename(file) === 'harness.json' && path.basename(path.dirname(file)) === '.claude';
const parse = (text) => JSON.parse(text.replace(/^\uFEFF/, ''));

// La versión de HEAD del checkout de ese manifiesto, o null si no hay o tampoco parsea. Es lo único
// de read que lanza git, y solo corre cuando el archivo del árbol no parsea.
function headVersion(file) {
  const r = require('./exec.js').git(rootOf(file), ['show', `HEAD:./${posix(MANIFEST)}`]);
  if (r.status !== 0) return null;
  try {
    return parse(r.stdout);
  } catch {
    return null;
  }
}

// El manifiesto efectivo: el archivo de la rama más los ajustes guardados (lib/ajustes.js).
// → { file, source, data, branch, fromHead, ajustes, skipped, errors, ignored }
//   file      el que se pidió, que identifica al repo o al worktree; source, el que se leyó (sourceOf):
//             el mismo, o el del checkout principal si el worktree no lo tiene
//   data      la efectiva; branch, el archivo de la rama sin ajustes (el del árbol, o el de HEAD)
//   fromHead  null, o la línea que dice por qué se leyó la versión de HEAD
//   ajustes   los que se aplicaron, en orden; skipped, una línea por ajuste u operación que se saltó
// read lo llama el guard en cada llamada de herramienta: en el camino normal es leer y parsear el
// archivo y, si existe, el almacén; nada de git.
function read(file) {
  const source = sourceOf(file) || file;
  let data;
  let fromHead = null;
  try {
    data = parse(fs.readFileSync(source, 'utf8'));
  } catch (e) {
    const why = `${source}: JSON ilegible (${e.message})`;
    // 9ad32965 (renova365, 2026-12): un merge dejó marcas de conflicto en el harness.json, el proyecto
    // quedó invalid y prompt-context anunció «ninguna etapa corre». Un archivo que no parsea no apaga el
    // arnés: vale el de HEAD hasta que el conflicto se resuelva (2026-12-14). Si no se pudo leer (sin el
    // archivo, una carpeta), o HEAD tampoco trae uno válido, el error de siempre.
    const head = !e.code && isManifest(source) ? headVersion(source) : null;
    if (!head || validate(head).length) return { file, source, errors: [why], ignored: [], ajustes: [], skipped: [], fromHead: null };
    data = head;
    fromHead = `${why}; se usa la versión de HEAD`;
  }
  // Lo mismo con uno que parsea pero no valida (una edición a mano, un merge que dejó algo raro): si el de
  // HEAD valida, vale ese (2026-12-14). Si HEAD tampoco valida, o no hay HEAD (el que init acaba de crear,
  // sin versionar), queda el del árbol con sus errores, para que un ajuste pueda arreglarlo. Solo aquí se
  // lanza git: con el archivo válido, validate es todo lo que cuesta.
  const own = fromHead || !isManifest(source) ? [] : validate(data);
  if (own.length) {
    const head = headVersion(source);
    if (head && !validate(head).length) {
      data = head;
      fromHead = `${source}: no valida (${own[0]}); se usa la versión de HEAD`;
    }
  }
  const branch = data;
  let applied = [];
  const skipped = [];
  if (isManifest(file)) {
    const store = ajustes.load(rootOf(file));
    if (store.error) skipped.push(store.error);
    if (store.ajustes.length) {
      const r = ajustes.effective(branch, store.ajustes, validate);
      data = r.data;
      applied = r.applied;
      skipped.push(...r.skipped.map((s) => `${file}: ${s}`));
    }
  }
  const errors = validate(data).map((e) => `${file}: ${e}`);
  return { file, source, data, branch, fromHead, ajustes: applied, skipped, errors, ignored: errors.length ? [] : unknown(data).map((x) => ({ file, ...x })) };
}

// Lo que el proyecto junta de cada manifiesto que leyó.
function readInfo(...ms) {
  return {
    ajustes: ms.flatMap((m) => (m.ajustes || []).map((a) => ({ file: m.file, ...a }))),
    skipped: ms.flatMap((m) => m.skipped || []),
    fromHead: ms.map((m) => m.fromHead).filter(Boolean),
  };
}

function samePath(a, b) {
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// La ruta real, sin enlaces: git y las herramientas pueden dar la real, y el cwd la de un enlace.
function real(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}


function posix(p) {
  return p.split(path.sep).join('/');
}

function kebab(s) {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function resolvedWorkspace(root, repoDir, file, ws, contract) {
  const dir = path.resolve(repoDir, ws.path);
  return {
    ...ws,
    commands: ws.commands || {},
    contract: contract || ws.contract,
    codeGlobs: ws.codeGlobs || DEFAULT_CODE_GLOBS,
    adoptable: true,
    manifest: file,
    repo: repoDir,
    dir,
    rel: posix(path.relative(root, dir)),
    gitRoot: path.resolve(dir, ws.git),
  };
}

function notAdoptable(root, repoDir) {
  return {
    name: kebab(path.basename(repoDir)),
    path: '.',
    git: '.',
    commands: {},
    codeGlobs: DEFAULT_CODE_GLOBS,
    adoptable: false,
    manifest: null,
    repo: repoDir,
    dir: repoDir,
    rel: posix(path.relative(root, repoDir)),
    gitRoot: repoDir,
  };
}

function fromRepo(m) {
  const root = rootOf(m.file);
  return {
    kind: 'repo',
    file: m.file,
    root,
    name: m.data.name,
    integration: m.data.integration,
    memory: m.data.memory,
    plan: m.data.plan,
    testEnvironments: m.data.testEnvironments,
    workspaces: m.data.workspaces.map((ws) => resolvedWorkspace(root, root, m.file, ws)),
    errors: [],
    ignored: m.ignored,
    ...readInfo(m),
  };
}

function fromFolder(m) {
  const root = rootOf(m.file);
  const project = {
    kind: 'folder',
    file: m.file,
    root,
    name: m.data.name,
    integration: m.data.integration,
    memory: m.data.memory,
    plan: m.data.plan,
    testEnvironments: m.data.testEnvironments,
    repoPlans: [],
    repoEnvironments: [],
    workspaces: [],
    errors: [],
    ignored: [...m.ignored],
    ...readInfo(m),
  };
  for (const entry of m.data.repos) {
    const repoDir = path.resolve(root, entry.path);
    const file = path.join(repoDir, MANIFEST);
    if (!sourceOf(file)) {
      project.workspaces.push(notAdoptable(root, repoDir));
      continue;
    }
    const rm = read(file);
    const info = readInfo(rm);
    project.ajustes.push(...info.ajustes);
    project.skipped.push(...info.skipped);
    project.fromHead.push(...info.fromHead);
    if (rm.errors.length) {
      project.errors.push(...rm.errors);
      continue;
    }
    if (!rm.data.workspaces) {
      project.errors.push(`${file}: un repo listado en la composición no puede ser otra composición`);
      continue;
    }
    project.ignored.push(...rm.ignored);
    if (rm.data.plan) project.repoPlans.push(rm.data.plan);
    if (rm.data.testEnvironments) project.repoEnvironments.push(...rm.data.testEnvironments);
    for (const ws of rm.data.workspaces) {
      if (entry.contract && ws.contract) project.errors.push(`${file}: contract de "${ws.name}" declarado también en la composición`);
      project.workspaces.push(resolvedWorkspace(root, repoDir, file, ws, entry.contract));
    }
  }
  const seen = new Set();
  for (const ws of project.workspaces) {
    if (seen.has(ws.name)) project.errors.push(`${m.file}: dos repos declaran el workspace "${ws.name}"`);
    seen.add(ws.name);
  }
  return project;
}

// Proyecto resuelto desde startDir, o null si no hay manifiesto subiendo. Un manifiesto de repo
// listado por una composición más arriba se resuelve como esa composición, para ver a sus hermanos,
// también si el del repo tiene errores: la composición los trae, y su raíz es la de la sesión.
function loadProject(startDir = process.cwd()) {
  const file = findUp(startDir);
  if (!file) return null;
  const m = read(file);
  if (!m.errors.length && m.data.repos) return fromFolder(m);
  const repoDir = rootOf(file);
  for (let above = findUp(path.dirname(repoDir)); above; above = findUp(path.dirname(rootOf(above)))) {
    const fm = read(above);
    if (fm.errors.length || !fm.data.repos) continue;
    if (fm.data.repos.some((r) => samePath(path.resolve(rootOf(above), r.path), repoDir))) return fromFolder(fm);
  }
  return m.errors.length ? { kind: 'invalid', file, root: rootOf(file), workspaces: [], errors: m.errors, ignored: [], ...readInfo(m) } : fromRepo(m);
}

// Cómo planifica el proyecto: las referencias de negocio de la composición y de cada repo, sin
// repetir nombres, decide (el de la composición, o el de un repo, o preguntar) y los ambientes de
// prueba manual (los de la composición, o los de los repos).
function planConfig(project) {
  const all = [project.plan || {}, ...(project.repoPlans || [])];
  const unique = (list) => {
    const seen = new Set();
    return list.filter((r) => !seen.has(r.name.toLowerCase()) && seen.add(r.name.toLowerCase()));
  };
  const references = unique(all.flatMap((p) => p.references || []));
  const decide = (all.find((p) => p.decide) || {}).decide || 'preguntar';
  const environments = unique([...(project.testEnvironments || []), ...(project.repoEnvironments || [])]);
  return { references, decide, environments };
}

function harnessDir(project) {
  return path.join(project.root, '.tmp', 'harness');
}

// Workspace que contiene la ruta (absoluta o relativa al cwd): el de carpeta más larga. Se compara por
// la ruta real, para que dé lo mismo llegar por un enlace, o con un nombre corto de Windows, que por la
// ruta de verdad.
function realParent(p) {
  for (let d = p, rest = ''; ; rest = path.join(path.basename(d), rest), d = path.dirname(d)) {
    if (fs.existsSync(d)) return path.join(real(d), rest);
    if (path.dirname(d) === d) return p;
  }
}

function resolveWorkspace(project, p) {
  const abs = realParent(path.resolve(p));
  let best = null;
  for (const ws of project.workspaces) {
    const rel = path.relative(fs.existsSync(ws.dir) ? real(ws.dir) : ws.dir, abs);
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (inside && (!best || ws.dir.length > best.ws.dir.length)) best = { ws, rel: posix(rel) };
  }
  return best;
}

// Un manifiesto inválido para todas las etapas menos la que lo arregla: ajuste.js corre igual.
const REPARAR = `siguiente: ese archivo es configuración del proyecto y el arnés no corre hasta que quede válido. Propón el arreglo: corre node "${path.resolve(__dirname, '..', 'ajuste.js').split(path.sep).join('/')}" propone --archivo <ese archivo> --detalle "<qué campo sobra o falta y qué cambia>", muéstrale la propuesta a la persona y termina el turno.`;

// Para los CLI: proyecto válido o salida en 2 con el motivo.
function requireProject(startDir = process.cwd()) {
  const project = loadProject(startDir);
  if (!project) {
    process.stderr.write(`sin manifiesto: no hay ${posix(MANIFEST)} subiendo desde ${path.resolve(startDir)}\n`);
    process.exit(2);
  }
  if (project.errors.length) {
    process.stderr.write(`manifiesto inválido:\n  ${project.errors.join('\n  ')}\n${REPARAR}\n`);
    process.exit(2);
  }
  return project;
}

function selectWorkspaces(project, names) {
  if (!names || !names.length) return project.workspaces;
  return names.map((n) => {
    const ws = project.workspaces.find((w) => w.name === n);
    if (!ws) {
      process.stderr.write(`workspace desconocido "${n}"; disponibles: ${project.workspaces.map((w) => w.name).join(', ')}\n`);
      process.exit(2);
    }
    return ws;
  });
}

function shown(project) {
  const res = (globs) => (globs || []).map((g) => globToRegExp(g).source);
  return {
    name: project.name,
    kind: project.kind,
    root: posix(project.root),
    workspaces: project.workspaces.map((ws) => ({
      name: ws.name,
      rel: ws.rel || '.',
      dir: posix(ws.dir),
      gitRoot: posix(ws.gitRoot),
      repo: posix(ws.repo),
      adoptable: ws.adoptable,
      stack: ws.stack || null,
      commands: ws.commands,
      riskPaths: ws.riskPaths || [],
      codeGlobs: ws.codeGlobs,
      re: { risk: res(ws.riskPaths), code: res(ws.codeGlobs) },
    })),
    ajustes: (project.ajustes || []).map((a) => ({ file: posix(a.file), fecha: a.fecha, detalle: a.detalle, local: a.local })),
    skipped: project.skipped || [],
    fromHead: project.fromHead || [],
  };
}

// Las líneas de show que dicen de qué está hecha la efectiva: los ajustes guardados, los que se
// saltaron y los manifiestos leídos de HEAD. Sin nada de eso, ninguna.
function ajustesLines(root, info) {
  const out = [];
  if (info.ajustes.length) {
    out.push(`ajustes guardados en esta máquina, encima del archivo de la rama (${info.ajustes.length}):`);
    for (const a of info.ajustes) out.push(`  ${posix(path.relative(root, a.file)) || posix(MANIFEST)} · ${ajustes.describe(a)}`);
  }
  for (const s of info.skipped) out.push(`se saltó: ${s}`);
  for (const s of info.fromHead) out.push(`versión de HEAD: ${s}`);
  return out;
}

module.exports = {
  MANIFEST,
  DEFAULT_CODE_GLOBS,
  shown,
  validate,
  unknown,
  validateDef,
  findUp,
  read,
  loadProject,
  requireProject,
  selectWorkspaces,
  resolveWorkspace,
  real,
  planConfig,
  harnessDir,
  kebab,
  posix,
};

function main() {
  const { help, die } = require('./exec.js');
  const [mode, arg] = process.argv.slice(2);
  if (!mode || mode === '--help' || mode === '-h') help(__filename);
  if (mode === 'validate' && arg) {
    const m = read(path.resolve(arg));
    if (m.errors.length) die(`inválido:\n  ${m.errors.join('\n  ')}`, 1);
    console.log(`válido: ${arg} (${m.data.repos ? 'composición de carpeta' : 'manifiesto de repo'})`);
    for (const x of m.ignored) console.log(`se ignora: ${unknownText(x)}`);
    for (const l of ajustesLines(rootOf(m.file), readInfo(m))) console.log(l);
    process.exit(0);
  }
  if (mode === 'show' && arg && arg !== '--json') {
    const m = read(path.resolve(arg));
    if (m.errors.length) die(`inválido:\n  ${m.errors.join('\n  ')}`, 1);
    // stdout es solo el JSON, para que se pueda pasar por un pipe a un parser; de qué está hecha la
    // efectiva va a stderr (2026-12-14).
    console.log(JSON.stringify(m.data, null, 2));
    const lines = ajustesLines(rootOf(m.file), readInfo(m));
    if (lines.length) process.stderr.write(`${lines.join('\n')}\n`);
    process.exit(0);
  }
  const project = loadProject();
  if (!project) die(`sin manifiesto: no hay ${posix(MANIFEST)} subiendo desde ${process.cwd()}`);
  if (mode === 'validate') {
    if (project.errors.length) die(`inválido:\n  ${project.errors.join('\n  ')}`, 1);
    console.log(`válido: ${project.file} (${project.kind === 'folder' ? 'composición' : 'repo'}, ${project.workspaces.length} workspace(s))`);
    for (const x of project.ignored) console.log(`se ignora: ${x.file}: ${unknownText(x)}`);
    process.exit(0);
  }
  if (project.errors.length) die(`manifiesto inválido:\n  ${project.errors.join('\n  ')}`);
  if (mode === 'show' && arg === '--json') {
    console.log(JSON.stringify(shown(project)));
    process.exit(0);
  }
  if (mode === 'show') {
    console.log(`${project.name} · ${project.kind === 'folder' ? 'carpeta' : 'repo'} · raíz ${project.root}`);
    for (const ws of project.workspaces) {
      console.log(`  ${ws.name.padEnd(22)} ${(ws.rel || '.').padEnd(24)} ${ws.adoptable ? ws.stack || '' : 'no adoptable todavía'}`);
    }
    for (const l of ajustesLines(project.root, project)) console.log(l);
    process.exit(0);
  }
  if (mode === 'which' && arg) {
    const hit = resolveWorkspace(project, arg);
    if (!hit) die(`${arg}: fuera de todo workspace`, 1);
    console.log(`${hit.ws.name}\t${hit.rel}`);
    process.exit(0);
  }
  die(`uso inválido; ver --help`);
}

if (require.main === module) main();
