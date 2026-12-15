#!/usr/bin/env node
// Specs que corresponden a los archivos tocados de un workspace, según su specPattern (string o
// lista; placeholders {dir}, {ancestor} y {name}, docs/PLAN.md §5). {ancestor} prueba la carpeta
// del archivo y después cada ancestro hasta la raíz del workspace, y gana el spec más cercano. Un
// archivo que ya es un spec se elige tal cual. Si algún archivo cae en sharedPaths, no se filtra: hay que correr la suite completa,
// porque los dependientes de código compartido no se derivan del nombre del archivo.
// Specs relacionados (2026-12-15, H24, sesión fc8c2e3f): si el workspace declara commands.relatedSpecs, a
// los de nombre se suman los que ese comando imprime, uno por línea, para los tocados de código que existen
// ({files}). Con jest es `npx jest --findRelatedTests {files} --listTests`. El arnés no conoce el runner:
// de la salida vale solo una línea que sea un archivo del workspace que existe y cumple specPattern; una
// ruta absoluta pasa a relativa, y las barras invertidas a normales. Si el comando falla, se pasa del tope
// (RELATED_MS) o no devuelve ningún spec, quedan los de nombre y una línea lo dice (note); nunca es rojo.
//
// Uso: node test-select.js --ws <nombre> [--base <ref>] [--missing] [archivo ...]
//   sin archivos, usa los tocados del workspace respecto de --base (por defecto HEAD)
//   archivos: relativos a la carpeta del workspace, o absolutos
//   --missing  en vez de specs, el código nuevo sin spec: de los archivos dados, o de los nuevos
//              respecto de --base (agregados o sin trackear), los que caen en codeGlobs, no son un
//              spec y no tienen ninguno en disco según specPattern. Es lo que decide si verify
//              lanza test-writer; sharedPaths no cuenta aquí
// Salida: un spec por línea, relativo al workspace; solo los que existen en disco. La línea de los
// relacionados, si la hay, va a stderr. Con --missing, un archivo por línea, relativo al workspace.
// Exit: 0 specs elegidos (la lista puede quedar vacía) · 3 suite completa obligatoria (el motivo
//       va a stderr) · 2 uso inválido, sin manifiesto, workspace desconocido o no adoptable,
//       sin specPattern, o git falló

'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { requireProject, selectWorkspaces, posix } = require('./lib/manifest.js');
const { matchAny } = require('./lib/glob.js');
const { spawnSync } = require('child_process');
const { expand, lines, firstLine, help, die } = require('./lib/exec.js');
const { touched, added } = require('./touched-files.js');

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// '{dir}/' o '{ancestor}/' al inicio se vuelve opcional, para archivos en la raíz del workspace.
function patternRegExp(pattern) {
  const lead = pattern.match(/^\{(dir|ancestor)\}\//);
  let re = lead ? '(?:.*/)?' : '';
  re += pattern
    .slice(lead ? lead[0].length : 0)
    .split(/(\{dir\}|\{ancestor\}|\{name\})/)
    .map((part) => (part === '{name}' ? '[^/]+' : part === '{dir}' || part === '{ancestor}' ? '.*' : escapeRe(part)))
    .join('');
  return new RegExp(`^${re}$`);
}

function fill(pattern, dir, name) {
  const c = pattern.split('{dir}').join(dir).split('{ancestor}').join(dir).split('{name}').join(name);
  return path.posix.normalize(c).replace(/^(\.\/|\/)+/, '');
}

// Rutas candidatas en orden de preferencia: una para {dir}; para {ancestor}, la carpeta del
// archivo y cada ancestro hasta la raíz del workspace, del más cercano al más lejano.
function candidates(pattern, file) {
  const base = path.posix.basename(file);
  const name = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
  const dir = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
  if (!pattern.includes('{ancestor}')) return [fill(pattern, dir, name)];
  const out = [];
  for (let d = dir; ; d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '') {
    out.push(fill(pattern, d, name));
    if (!d) return out;
  }
}

// Tope de commands.relatedSpecs, para todos sus trozos juntos. Medido el 2026-12-15 en renova365/api
// (jest 30.5.2, 1564 specs) sobre diez commits de main: el listado tarda 24 s con la caché de jest fría
// y entre 4 y 5 s con ella caliente. Dos minutos son cinco veces el peor caso con la máquina cargada;
// más que eso ya no es listar, es un comando colgado, y el gate sigue con los de nombre.
const RELATED_MS = 120000;

// Lo corre un node hijo con runTimed, que al vencer mata el árbol entero (taskkill /T en Windows): un
// spawnSync con timeout mata solo el shell, y el jest de debajo seguía con la salida abierta. El hijo
// devuelve en JSON { status, stdout, timedOut }.
const CHILD = `const job = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const { runTimed } = require(job.exec);
(async () => {
  const end = Date.now() + job.ms;
  let stdout = '';
  for (const c of job.cmds) {
    const r = await runTimed(c, job.cwd, Math.max(1, end - Date.now()));
    stdout += r.stdout;
    if (r.timedOut || r.status !== 0) return process.stdout.write(JSON.stringify({ status: r.status, stdout, timedOut: r.timedOut, out: r.out }));
  }
  process.stdout.write(JSON.stringify({ status: 0, stdout, timedOut: false }));
})();`;

function runRelated(cmd, cwd, files, ms) {
  const job = { exec: path.join(__dirname, 'lib', 'exec.js'), cmds: expand(cmd, { files }), cwd, ms };
  const r = spawnSync(process.execPath, ['-e', CHILD], { input: JSON.stringify(job), encoding: 'utf8', maxBuffer: 1 << 28, timeout: ms + 30000, windowsHide: true });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { status: r.status == null ? -1 : r.status, stdout: '', timedOut: Boolean(r.error && r.error.code === 'ETIMEDOUT'), out: r.stderr || '' };
  }
}

// Una línea de la salida → la ruta relativa al workspace, o null si no es un spec del workspace que
// existe. jest en Windows imprime rutas absolutas con barras invertidas (C:\…\src\a.spec.ts). Si el
// workspace se nombró con la ruta corta (MAURIC~1), se compara también con la real.
function specOf(ws, res, line) {
  const raw = line.trim().replace(/^"(.*)"$/, '$1');
  if (!raw) return null;
  let rel = raw.replace(/\\/g, '/');
  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    rel = posix(path.relative(ws.dir, raw));
    if (rel.startsWith('../') || path.isAbsolute(rel)) {
      try {
        rel = posix(path.relative(fs.realpathSync.native(ws.dir), fs.realpathSync.native(raw)));
      } catch {
        return null;
      }
    }
  }
  rel = path.posix.normalize(rel).replace(/^\.\//, '');
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return null;
  if (!res.some((re) => re.test(rel))) return null;
  const st = fs.statSync(path.join(ws.dir, rel), { throwIfNoEntry: false });
  return st && st.isFile() ? rel : null;
}

// Una vez por proceso y por lista: ci-gate llama a planTests hasta tres veces con los mismos tocados.
const relatedSeen = new Map();
const secs = (ms) => `${String(ms / 1000).replace('.', ',')} s`;

// → null (sin comando o sin código tocado) | { specs, failed?, why }
function relatedSpecs(ws, files, ms = RELATED_MS) {
  const cmd = (ws.commands || {}).relatedSpecs;
  if (!cmd) return null;
  const res = [].concat(ws.specPattern || []).map(patternRegExp);
  const code = files.filter((f) => matchAny(ws.codeGlobs, f) && !res.some((re) => re.test(f)) && fs.existsSync(path.join(ws.dir, f)));
  if (!code.length) return null;
  const key = `${ws.dir}\0${cmd}\0${ms}\0${code.join('\0')}`;
  if (relatedSeen.has(key)) return relatedSeen.get(key);
  const r = runRelated(cmd, ws.dir, code, ms);
  let out;
  if (r.timedOut) out = { specs: [], failed: true, why: `el comando pasó de ${secs(ms)} y se cortó` };
  else if (r.status !== 0) out = { specs: [], failed: true, why: `el comando falló (exit ${r.status}${firstLine(r.out || '') ? `: ${firstLine(r.out)}` : ''})` };
  else {
    const specs = [...new Set(lines(r.stdout || '').map((l) => specOf(ws, res, l)).filter(Boolean))];
    out = specs.length ? { specs } : { specs, failed: true, why: 'el comando no devolvió ningún spec del workspace' };
  }
  relatedSeen.set(key, out);
  return out;
}

// La línea que el gate dice de los relacionados, o undefined si el workspace no los pide o no hubo código.
function relatedNote(rel, byName) {
  if (!rel) return undefined;
  if (rel.failed) return `specs relacionados: ${rel.why}; quedan los de nombre (commands.relatedSpecs)`;
  const more = rel.specs.filter((s) => !byName.has(s)).length;
  return `specs relacionados: ${more} más que los de nombre (commands.relatedSpecs)`;
}

// → { mode: 'all', reason } | { mode: 'specs', specs, note? }. opts.relatedMs cambia el tope (los tests).
function selectSpecs(ws, files, opts = {}) {
  const patterns = [].concat(ws.specPattern || []);
  const res = patterns.map(patternRegExp);
  const shared = files.filter((f) => matchAny(ws.sharedPaths, f));
  if (shared.length) return { mode: 'all', reason: `toca código compartido (sharedPaths): ${shared.join(', ')}` };
  const specs = new Set();
  for (const f of files) {
    if (res.some((re) => re.test(f))) {
      if (fs.existsSync(path.join(ws.dir, f))) specs.add(f);
      continue;
    }
    for (const p of patterns) {
      const hit = candidates(p, f).find((c) => fs.existsSync(path.join(ws.dir, c)));
      if (hit) specs.add(hit);
    }
  }
  const rel = relatedSpecs(ws, files, opts.relatedMs);
  const note = relatedNote(rel, specs);
  for (const s of (rel && rel.specs) || []) specs.add(s);
  return note ? { mode: 'specs', specs: [...specs].sort(), note } : { mode: 'specs', specs: [...specs].sort() };
}

// Código sin spec: en codeGlobs, existe, no es un spec y ningún patrón encuentra el suyo en disco. Sin
// specPattern no se sabe dónde va el spec de nada (Maven: src/main y src/test), y la lista sería todo lo
// tocado, specs incluidos: queda vacía.
function missingSpecs(ws, files) {
  const patterns = [].concat(ws.specPattern || []);
  if (!patterns.length) return [];
  const res = patterns.map(patternRegExp);
  return files.filter(
    (f) =>
      matchAny(ws.codeGlobs, f) &&
      fs.existsSync(path.join(ws.dir, f)) &&
      !res.some((re) => re.test(f)) &&
      !patterns.some((p) => candidates(p, f).some((c) => fs.existsSync(path.join(ws.dir, c)))),
  );
}

module.exports = { patternRegExp, candidates, selectSpecs, missingSpecs, relatedSpecs, RELATED_MS };

function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { ws: { type: 'string' }, base: { type: 'string', default: 'HEAD' }, missing: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (e) {
    die(`test-select: ${e.message}`);
  }
  const o = args.values;
  if (o.help) help(__filename);
  if (!o.ws) die('uso: test-select.js --ws <nombre> [--base <ref>] [archivo ...]');

  const project = requireProject();
  const [ws] = selectWorkspaces(project, [o.ws]);
  if (!ws.adoptable) die(`${ws.name}: workspace no adoptable todavía (sin .claude/harness.json propio)`);
  if (!ws.specPattern) die(`${ws.name}: el manifiesto no declara specPattern`);

  let files = args.positionals.map((f) => (path.isAbsolute(f) ? posix(path.relative(ws.dir, f)) : f.replace(/\\/g, '/')));
  if (!files.length) {
    const r = (o.missing ? added : touched)(ws, o.base, project);
    if (r.error) die(`test-select: ${r.error}`);
    files = r.files;
  }
  if (o.missing) {
    const out = missingSpecs(ws, files);
    process.stdout.write(out.length ? out.join('\n') + '\n' : '');
    return;
  }
  const sel = selectSpecs(ws, files);
  if (sel.mode === 'all') die(`suite completa: ${sel.reason}`, 3);
  if (sel.note) process.stderr.write(`${sel.note}\n`);
  process.stdout.write(sel.specs.length ? sel.specs.join('\n') + '\n' : '');
}

if (require.main === module) main();
