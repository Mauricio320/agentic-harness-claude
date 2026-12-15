#!/usr/bin/env node
// El paso en rojo (docs/PLAN.md §6.1): los specs nuevos o modificados respecto del base se corren
// contra el código del base, en una copia, para saber cuáles fallan sin el cambio. Un spec que afirma
// lo que devuelve su propio mock pasa en verde con el arreglo y sin él; el gate no lo distingue de uno
// que prueba algo (2026-12-15, sesión fc8c2e3f: «el arnés cumple pero no garantiza en pruebas»).
// No pone rojo y no entra en ci-gate ni en la bandera: es información para verify, el revisor y ship.
//   - Corre solo donde el comando de tests filtra por spec ({specs}) y tiene adaptador de resultados
//     (test-baseline.js runnerOf), y si el cambio toca código que ya existía en el base. Con todo el
//     código tocado nuevo no corre: contra el base esos specs no compilan y ese rojo no demuestra nada.
//     Karma no se corre: levantar el builder de Angular sobre una copia tarda minutos.
//   - La copia sale de lib/copia-base.js (la misma de la foto del typecheck de ci-gate): git archive
//     del base y node_modules enlazado. Encima se copian solo los specs candidatos del árbol de trabajo;
//     ni fixtures ni código de producción, que harían pasar un spec que debía fallar. La corrida va en
//     un proceso aparte con un tope de TOPE_MS (5 min): sobre la copia, la caché del runner (ts-jest)
//     arranca fría, y unos pocos specs no deberían pasar de un par de minutos; si se pasa, se mata el
//     árbol de procesos y el estado es «no se pudo medir». La copia se limpia siempre, en un finally.
//   - Cada spec queda en: demostrado (al menos un test, con nombre, falla en el base) · no corrió en el
//     base (la suite no llegó a correr: usa un símbolo o un fixture que el base no tiene; no se sabe) ·
//     pasa sin el cambio (todos sus tests pasan en el base) · no se pudo medir (tope, o sin resultados).
//   - Cada archivo de código modificado que ya existía en el base toma el estado de su spec según
//     specPattern (test-select.js candidates); si el spec existe y no se tocó, «sin prueba nueva»; si
//     no tiene, «sin spec».
// Deja el resultado en .tmp/harness/gate/<ws>-rojo.json, registrado en el issue (lib/issues.js) para que
// el cierre lo limpie: { version, at, ws, base, head, touchedHash, contentHash (lib/huella.js stateOf,
// para saber si es del mismo contenido), ran, reason?, runner?, timeoutMs?, ms?, warning?,
// files: [{ file, spec, state }], specs: [{ spec, state, failed: [nombre], detail? }] }.
//
// Uso: node test-red.js --ws <nombre> [--base <ref>]
//   --base  ref contra el que se compara y del que sale la copia; por defecto HEAD
//      node test-red.js --en-copia <trabajo.json>
//        interno: el proceso aparte que corre los specs en la copia (test-baseline.js runTests)
// Salida: «paso en rojo: <por qué no corre>» en una línea, o una cabecera con el base y una línea por
// archivo de código modificado (y por spec candidato que no es de ninguno), con su estado en palabras.
// Exit: 0 corrió, o dijo por qué no (nunca pone rojo) · 2 uso inválido, sin manifiesto, workspace
//       desconocido o no adoptable, base irresoluble, o git falló

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');
const { requireProject, selectWorkspaces } = require('./lib/manifest.js');
const { matchAny } = require('./lib/glob.js');
const { quote, runTimed, firstLine, tail, help, die } = require('./lib/exec.js');
const { linksUnder, unlink } = require('./lib/links.js');
const { touched, added } = require('./touched-files.js');
const { patternRegExp, candidates } = require('./test-select.js');
const { resolveRef } = require('./typecheck-baseline.js');
const tbl = require('./test-baseline.js');
const { SUITE_FAILED } = require('./lib/node-test-reporter.js');
const { stateOf } = require('./lib/huella.js');
const copiaBase = require('./lib/copia-base.js');
const issues = require('./lib/issues.js');
const rojo = require('./lib/rojo.js');

const TOPE_MS = 5 * 60 * 1000;
// Los estados, la ruta del json y sus líneas viven en lib/rojo.js, que leen también verify, build,
// review y ship (2026-12-15).
const { ESTADOS, rojoPath } = rojo;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Por qué no corre en este workspace, o null.
function whyNot(ws) {
  const cmd = ws.commands.testJson || ws.commands.test;
  if (!cmd) return 'no corre, el workspace no declara commands.test ni commands.testJson';
  const runner = tbl.runnerOf(cmd, ws);
  if (runner === 'karma') return 'no se corre con karma';
  if (!ws.specPattern) return 'no corre, el workspace no declara specPattern';
  if (!cmd.includes('{specs}')) return 'no corre, el comando de tests no filtra por spec (le falta {specs})';
  if (!runner) return `no corre, no hay adaptador de resultados para ${cmd}`;
  return null;
}

// known: "spec\0nombre" de tests/known-failures.txt del workspace. Un test de ahí falla también con el
// cambio (el gate lo deja pasar como preexistente): que falle en el base no demuestra nada (2026-12-15).
// Un saltado no es una falla en ningún lado.
function classify(specs, tests, known = new Set()) {
  return new Map(
    specs.map((s) => {
      const mine = tests.filter((t) => t.file === s);
      const failed = mine.filter((t) => t.status === 'falla' && t.name !== SUITE_FAILED && !known.has(`${t.file}\0${t.name}`)).map((t) => t.name);
      if (failed.length) return [s, { state: ESTADOS.DEMOSTRADO, failed }];
      if (!mine.length || mine.some((t) => t.name === SUITE_FAILED)) return [s, { state: ESTADOS.NO_CORRIO, failed: [] }];
      return [s, { state: ESTADOS.PASA, failed: [] }];
    }),
  );
}

// Una carpeta propia del temporal (la del trabajo del proceso aparte, y su TMP): solo archivos, pero si
// algo dejó un enlace adentro se quita sin seguirlo antes de borrar; si no se puede, se deja y se dice.
function dropOwn(dir) {
  const left = linksUnder(dir, 6).map(unlink).filter(Boolean);
  if (left.length) return `queda ${dir} para borrar a mano: ${left[0]}`;
  fs.rmSync(dir, { recursive: true, force: true });
  return null;
}

// En Windows, tras matar el árbol de procesos por el tope, los archivos de la copia siguen abiertos unos
// instantes y borrar da EBUSY. Se reintenta: limpiar es idempotente (un enlace ya quitado no está).
async function clean(fn, what) {
  for (let i = 0; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= 9) return `no se pudo borrar ${what}: ${e.message}`;
      await wait(300);
    }
  }
}

// Corre los specs en la copia del base, en un proceso aparte con tope. → { by: Map(spec → { state,
// failed, detail? }), warnings: [texto] }
async function measure(ws, hash, cmd, specs, timeoutMs) {
  const all = (detail) => new Map(specs.map((s) => [s, { state: ESTADOS.SIN_MEDIR, failed: [], detail }]));
  // Todo lo que sigue a la copia va dentro del try (2026-12-15): la carpeta propia se creaba fuera, y si
  // fallaba, la copia quedaba en el temporal con su enlace vivo al node_modules de verdad.
  let copia = null;
  let own = null;
  let by;
  let warnings = [];
  try {
    try {
      copia = copiaBase.extraer(ws, hash);
    } catch (e) {
      return { by: all(`no se pudo armar la copia del base: ${e.message}`), warnings: [] };
    }
    own = fs.mkdtempSync(path.join(os.tmpdir(), 'arnes-rojo-'));
    const job = path.join(own, 'trabajo.json');
    const out = path.join(own, 'resultado.json');
    if (copia.error) by = all(copia.error);
    else {
      for (const s of specs) {
        const dst = path.join(copia.dir, s);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.join(ws.dir, s), dst);
      }
      fs.writeFileSync(job, JSON.stringify({ ws: { ...ws, dir: copia.dir }, cmd, specs, out }));
      // El temporal del proceso aparte es la carpeta propia: lo que deje el runner (el archivo de su
      // reporter, si el tope lo mata antes de borrarlo) se va con ella.
      const env = { ...process.env, TMPDIR: own, TMP: own, TEMP: own };
      const r = await runTimed(`${quote(process.execPath)} ${quote(__filename)} --en-copia ${quote(job)}`, copia.dir, timeoutMs, env);
      let got = null;
      try {
        got = JSON.parse(fs.readFileSync(out, 'utf8'));
      } catch {}
      if (r.timedOut) by = all(`la corrida en la copia del base pasó del tope de ${Math.round(timeoutMs / 1000)} s`);
      else if (!got) by = all(`la corrida en la copia del base no dejó resultados (exit ${r.status}): ${firstLine(tail(r.out, 5)) || 'sin salida'}`);
      else if (!got.res || got.res.error) by = all(got.res ? got.res.error : 'el runner no dejó resultados');
      else by = classify(specs, got.res.tests, new Set(tbl.readKnown(ws).entries.map((k) => `${k.spec}\0${k.name}`)));
    }
  } catch (e) {
    by = all(`no se pudo correr en la copia del base: ${e.message}`);
  } finally {
    if (copia) warnings.push(await clean(() => copiaBase.limpiar(copia), copia.tmp));
    if (own) warnings.push(await clean(() => dropOwn(own), own));
    warnings = warnings.filter(Boolean);
  }
  return { by, warnings };
}

function save(project, ws, hash, data, now) {
  const s = stateOf(project, ws, hash);
  const file = rojoPath(project, ws);
  const full = { version: 1, at: now.toISOString(), ws: ws.name, base: hash, ...(s.error ? {} : { head: s.head, touchedHash: s.touchedHash, contentHash: s.contentHash }), ...data };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(full, null, 2) + '\n');
  issues.record(project, { files: [file] });
  return { file, data: full };
}

// El paso en rojo de un workspace. → Promise { ran, lines: [texto], file, data } o { error }.
// lines es lo que se imprime; data, lo que quedó en <ws>-rojo.json.
async function pasoEnRojo(project, ws, { base = 'HEAD', timeoutMs = TOPE_MS, now = new Date() } = {}) {
  const hash = resolveRef(base, ws.gitRoot);
  if (!hash) return { error: `base irresoluble: ${base}` };
  const t = touched(ws, hash, project);
  if (t.error) return { error: t.error };
  const fresh = added(ws, hash, project);
  if (fresh.error) return { error: fresh.error };
  const skip = (reason) => ({ ran: false, lines: [`paso en rojo: ${reason}`], ...save(project, ws, hash, { ran: false, reason, files: [], specs: [] }, now) });

  const why = whyNot(ws);
  if (why) return skip(why);
  const cmd = ws.commands.testJson || ws.commands.test;
  const patterns = [].concat(ws.specPattern);
  const res = patterns.map(patternRegExp);
  const isSpec = (f) => res.some((re) => re.test(f));
  const exists = (f) => fs.existsSync(path.join(ws.dir, f));
  const files = t.files.filter(exists);
  const code = files.filter((f) => matchAny(ws.codeGlobs, f) && !isSpec(f));
  const nuevos = new Set(fresh.files);
  const viejos = code.filter((f) => !nuevos.has(f));
  if (!code.length) return skip('no corre, el cambio no toca código');
  if (!viejos.length) return skip('no corre, todo el código tocado es nuevo; contra el base sus specs no compilan y ese rojo no demuestra nada');

  const specs = files.filter(isSpec);
  const t0 = Date.now();
  const { by, warnings } = specs.length ? await measure(ws, hash, cmd, specs, timeoutMs) : { by: new Map(), warnings: [] };
  const ms = Date.now() - t0;
  const rows = viejos.map((f) => {
    const hits = patterns.map((p) => candidates(p, f).find(exists)).filter(Boolean);
    const spec = hits.find((s) => by.has(s)) || hits[0] || null;
    return { file: f, spec, state: !spec ? ESTADOS.SIN_SPEC : by.has(spec) ? by.get(spec).state : ESTADOS.SIN_PRUEBA };
  });
  const specRows = specs.map((s) => ({ spec: s, ...by.get(s) }));
  const data = { ran: true, runner: tbl.runnerOf(cmd, ws), timeoutMs, ms, ...(warnings.length ? { warning: warnings.join('; ') } : {}), files: rows, specs: specRows };
  const saved = save(project, ws, hash, data, now);
  return { ran: true, lines: rojo.lineas(saved.data), ...saved };
}

// El proceso aparte: corre los specs en la copia con test-baseline.js runTests y deja lo que leyó.
function enCopia(jobFile) {
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  const r = tbl.runTests(job.ws, job.cmd, job.specs);
  fs.writeFileSync(job.out, JSON.stringify({ runner: r.runner, status: r.run.status, res: r.res }));
}

module.exports = { TOPE_MS, ESTADOS, rojoPath, whyNot, pasoEnRojo };

async function main() {
  let args;
  try {
    args = parseArgs({ options: { ws: { type: 'string' }, base: { type: 'string', default: 'HEAD' }, 'en-copia': { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  } catch (e) {
    die(`test-red: ${e.message}`);
  }
  const o = args.values;
  if (o.help) help(__filename);
  if (o['en-copia']) return enCopia(o['en-copia']);
  if (!o.ws) die('uso: test-red.js --ws <nombre> [--base <ref>]');
  const project = requireProject();
  const [ws] = selectWorkspaces(project, [o.ws]);
  if (!ws.adoptable) die(`${ws.name}: workspace no adoptable todavía (sin .claude/harness.json propio)`);
  const r = await pasoEnRojo(project, ws, { base: o.base });
  if (r.error) die(`test-red: ${r.error}`);
  console.log(r.lines.join('\n'));
}

if (require.main === module) main();
