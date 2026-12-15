#!/usr/bin/env node
// La transición de /arnes:verify en una llamada (docs/PLAN.md §6.3): lo determinista de la skill,
// adentro, y una sola salida.
//   run [--base <commit>] [--tras-tests [--sin-caso "<archivo>: <por qué>"]...]
//     anota start verify y busca los workspaces con tocados respecto del base (HEAD, o el primer padre
//     de un merge ya commiteado, que la skill pasa con --base; en un repo donde ese commit no existe, HEAD,
//     y lo dice en una línea). Sin --tras-tests, si algún workspace
//     adoptable tiene código nuevo sin spec (test-select.js --missing; sin specPattern no busca y lo
//     dice), o código que ya existía y cambió cuyo spec existe y no se tocó (2026-12-15, H25, sesión
//     fc8c2e3f: el arreglo típico, que no lanzaba a nadie y su spec viejo pasaba en verde), arma su
//     entrada de test-writer (build.js input --para test-writer, con --files y --cambiados) y se
//     detiene: la skill lanza un test-writer por cada entrada y vuelve con --tras-tests, que ya no se
//     detiene y deja en el informe lo que siga sin spec. Un cambiado ya pedido con este mismo contenido
//     en el plan (la nota "test-writer" de la timeline) no se pide otra vez. En el carril corto o con un
//     plan trivial el código que cambió no se pide ni se devuelve (2026-12-15): el paso en rojo lo mide y
//     lo que quede va al informe. --sin-caso trae lo que el test-writer contestó «sin caso nuevo: <por
//     qué>», partido en el primer «: », con la ruta relativa al workspace, a la raíz o absoluta: queda en
//     una nota y en el porqué de ese archivo.
//     Después corre el gate de cada workspace adoptable (ci-gate.js --ws <ws> --base <base>),
//     escribe su bandera solo si salió con 0 (gate-flag.js write --result pass) y, en verde, corre el
//     paso en rojo (test-red.js, lib/rojo.js): sus líneas van a la sección del workspace y el veredicto
//     dice cuántos archivos cambiados tienen una prueba que falla sin el cambio. No pone rojo ni toca la
//     bandera; si no corre, su línea dice por qué. Un spec que quedó en «pasa sin el cambio» vuelve al
//     test-writer una sola vez por plan (la nota "devuelto", lib/timeline.js devueltos), y solo si su
//     archivo no se le pidió ya en este plan: esa entrada traía con qué comprobar el caso. Con todos en
//     verde, sale con 3 y sus líneas test-writer: sin anotar el fin; lo que siga queda en el informe
//     como «Sin demostrar», con su porqué. Con --base (después de un merge) no pide test-writer para el
//     código que cambió ni devuelve specs: eso se hizo donde se hizo el cambio. Al final anota end verify,
//     ok solo si todos salieron con 0. Escribe el informe de la etapa (informe.js), con la salida de
//     ci-gate de cada workspace tal cual, el paso en rojo, lo que quedó sin spec o sin demostrar y la
//     línea de cada bandera.
//     Imprime la sección de ci-gate de cada workspace, una línea por workspace con su veredicto, la
//     ruta del informe, si toca decir la frase del verde y la lista de tareas de la corrida.
//     Un workspace que ya quedó verde con este mismo contenido no se vuelve a correr (fresh): al
//     corregir el rojo de otro, verify repetía el gate y el test-writer de todos. Tampoco repite el
//     paso en rojo: el informe trae el resultado que quedó, si es de este contenido.
//     Ya no copia el manifiesto del checkout principal al worktree antes de correr (2026-12-14: desde la
//     0.9.0 lo aprobado vive fuera del árbol, lib/ajustes.js, y un ajuste aprobado después de crear el
//     worktree ya llega por la lectura; la copia dejaba «M .claude/harness.json» en los dos lados).
//   run --integracion
//     el plan pide pruebas de integración que el test-writer no escribió: arma su entrada de
//     integración (build.js input --integracion) con el código tocado de cada workspace, fuera de sus
//     specs, y sale con 3 con una línea test-writer: por cada una; la skill lo lanza y vuelve con
//     --tras-tests
//   La línea "siguiente:" que manda lanzar los test-writer trae el model y el effort de las
//   preferencias de la persona cuando difieren de la definición (lib/agentes.js launchFor), con un
//   aviso antes por cada valor ignorado; sin preferencias, la de siempre
// Uso: node verify.js run [--base <commit>] [--tras-tests [--sin-caso "<archivo>: <por qué>"]... | --integracion]
// Exit: 0 verde, o nada que verificar · 1 algún workspace en rojo · 3 falta escribir tests (código sin
//       spec, código que cambió con su spec sin tocar, o un spec que pasa sin el cambio): lanza el
//       test-writer de cada entrada y vuelve con --tras-tests · 2 uso inválido o sin manifiesto

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseArgs } = require('util');
const { requireProject, harnessDir, posix, MANIFEST } = require('./lib/manifest.js');
const { git, firstLine, help, die } = require('./lib/exec.js');
const { checkFlag, flagPath } = require('./gate-flag.js');
const { append, read, tasks, redStreak, RED_CAP, devueltos, planState } = require('./lib/timeline.js');
const { touched, added, deleted } = require('./touched-files.js');
const { missingSpecs, patternRegExp, candidates } = require('./test-select.js');
const { matchAny } = require('./lib/glob.js');
const { informe } = require('./informe.js');
const issues = require('./lib/issues.js');
const adopcion = require('./lib/adopcion.js');
const agentes = require('./lib/agentes.js');
const rojo = require('./lib/rojo.js');
const { fileHash } = require('./lib/huella.js');

function node(script, args) {
  const r = spawnSync(process.execPath, [path.join(__dirname, script), ...args], { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 1 << 28 });
  return { status: r.status == null ? -1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// La línea que manda lanzar los test-writer, con el model y el effort de las preferencias de la persona
// cuando difieren de la definición (lib/agentes.js launchFor, 2026-12-14), y antes sus avisos.
function launchLines() {
  const l = agentes.launchFor('test-writer');
  return [...l.avisos, `siguiente: lanza un arnes:test-writer por cada entrada, con su carpeta y su entrada, ${l.text ? `${l.text}, ` : ''}y vuelve con verify.js run --tras-tests`];
}

function gateSection(out) {
  const ls = out.split(/\r?\n/);
  const from = ls.findIndex((l) => l.startsWith('== '));
  const to = ls.findIndex((l) => l.startsWith('resultado: '));
  return ls.slice(from < 0 ? 0 : from, to < 0 ? ls.length : to).join('\n').trimEnd();
}

function firstRed(section) {
  const l = section.split('\n').find((x) => /^\s{2}\S+\s+FALLA\b/.test(x));
  return l ? l.trim().replace(/\s+FALLA\s+·\s*/, ': ') : 'el gate salió en rojo';
}

// Verde con este mismo contenido: la bandera está vigente (el mismo HEAD, los mismos archivos y la misma
// configuración del gate) y es del mismo base.
function fresh(project, ws, base) {
  if (!checkFlag(project, ws).ok) return false;
  let flag;
  try {
    flag = JSON.parse(fs.readFileSync(flagPath(project, ws), 'utf8'));
  } catch {
    return false;
  }
  const want = base === 'HEAD' ? 'HEAD' : git(ws.gitRoot, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).stdout.trim();
  return Boolean(flag.rules) && (flag.base || 'HEAD') === want;
}

// El base de cada workspace: el que pasó la skill, o HEAD en un repo donde ese commit no existe. En una
// carpeta de varios repos la skill pasa el primer padre del merge de uno, y en los demás git respondía
// «bad object» y verify no corría (2026-12-14, H18, d9cade80 y c97beca0). Lo dice una vez por workspace.
function basesOf(base) {
  const seen = new Map();
  return (ws) => {
    if (base === 'HEAD') return base;
    if (!seen.has(ws.name)) {
      const ok = git(ws.gitRoot, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]).status === 0;
      if (!ok && ws.adoptable) console.log(`${ws.name}: el base ${base.slice(0, 10)} no existe en este repo; lo verifico contra HEAD`);
      seen.set(ws.name, ok ? base : 'HEAD');
    }
    return seen.get(ws.name);
  };
}

// El código que ya existía y cambió, cuyo spec existe según specPattern y no está entre los tocados: el
// arreglo típico (2026-12-15, H25). Se sabe sin correr nada.
function cambiadosDe(ws, files, nuevos) {
  const patterns = [].concat(ws.specPattern || []);
  const res = patterns.map(patternRegExp);
  const touchedSet = new Set(files);
  return files.filter((f) => {
    if (!matchAny(ws.codeGlobs, f) || res.some((re) => re.test(f)) || nuevos.has(f)) return false;
    const spec = patterns.map((p) => candidates(p, f).find((c) => fs.existsSync(path.join(ws.dir, c)))).find(Boolean);
    return Boolean(spec) && !touchedSet.has(spec);
  });
}

// Las notas de verify de un workspace desde el último start de plan, con su resultado.
function notasDelPlan(entries, ws, result) {
  const i = entries.map((e) => e.stage === 'plan' && e.event === 'start').lastIndexOf(true);
  return entries.slice(i + 1).filter((e) => e.stage === 'verify' && e.event === 'note' && e.result === result && e.ws === ws);
}

// Los cambiados que ya se le pidieron al test-writer en este plan: { archivo → sha256 de su contenido
// entonces }. Con el mismo contenido no se piden otra vez: un refactor volvía al test-writer en cada
// verificación de ship.
const pedidos = (entries, ws) => new Map(notasDelPlan(entries, ws, 'test-writer').flatMap((e) => Object.entries(e.archivos || {})));

// El plan de la corrida se aprobó por el carril corto (plan-state.js corto) o es trivial (plan-state.js
// trivial): lo dice su nota "aprobado", como la lee ship.js shortLane. 2026-12-15, cierre de la etapa 5: el
// arreglo de una línea por ahí lanzaba un test-writer que antes no se lanzaba, y lo chico no puede ser
// engorroso. Sin plan, o con uno cancelado, es un plan normal.
function chico(entries) {
  const p = planState(entries);
  if (!p.open && !p.delivered) return false;
  const i = entries.map((e) => e.stage === 'plan' && e.event === 'start').lastIndexOf(true);
  const note = entries.slice(i + 1).filter((e) => e.stage === 'plan' && e.result === 'aprobado').pop();
  return Boolean(note && /^(carril corto|trivial)\b/.test(note.detail || ''));
}

// El archivo de un --sin-caso entre los tocados de un workspace: la ruta relativa al workspace, la relativa
// a la raíz del proyecto (con el prefijo del repo) o la absoluta, con barras de cualquier tipo (2026-12-15:
// partía en el primer «:» y C:\repo\src\a.ts no coincidía con nada). → la ruta del workspace, o null
function tocadoDe(project, ws, files, file) {
  const f = file.replace(/\\/g, '/');
  const at = path.isAbsolute(f) ? [f] : [path.join(ws.dir, f), path.join(project.root, f)];
  return at.map((a) => posix(path.relative(ws.dir, a))).find((rel) => files.includes(rel)) || null;
}

// Lo que el test-writer contestó «sin caso nuevo: <por qué>», por archivo, con el contenido de entonces.
const sinCasoDe = (entries, ws) => new Map(notasDelPlan(entries, ws, 'sin caso').map((e) => [e.detail, { porque: e.porque, hash: e.hash }]));

// El porqué del test-writer en cada fila del resultado del paso en rojo, si es del contenido de ahora;
// queda en el json, que leen build, review y ship. → data
function conPorque(project, ws, data) {
  if (!data || !data.ran) return data;
  const said = sinCasoDe(read(project.root), ws.name);
  let changed = false;
  for (const row of data.files || []) {
    const x = said.get(row.file);
    const porque = x && x.hash === fileHash(ws, row.file) ? x.porque : undefined;
    if (porque !== row.porque) {
      if (porque) row.porque = porque;
      else delete row.porque;
      changed = true;
    }
  }
  if (changed) rojo.guardar(project, ws, data);
  return data;
}

// El paso en rojo de un workspace en verde, en un proceso aparte (test-red.js). Si no corre, su línea
// dice por qué y verify sigue. → { lines, data }
function pasoEnRojo(project, ws, base) {
  const r = node('test-red.js', ['--ws', ws.name, '--base', base]);
  if (r.status !== 0) return { lines: [`paso en rojo: no se pudo correr (${firstLine(r.out.trim()) || `exit ${r.status}`})`], data: null };
  const data = conPorque(project, ws, rojo.leer(project, ws));
  return { lines: data ? rojo.lineas(data) : r.out.trim().split(/\r?\n/), data };
}

const entradaDe = (project, ws) => posix(path.join(harnessDir(project), 'build', `${ws.name}-test-writer-input.md`));

function run(project, base, afterTests, integration = false, sinCaso = []) {
  adopcion.begin(project.root, 'verify');
  if (!afterTests) append(project.root, { event: 'start', stage: 'verify', detail: base === 'HEAD' ? undefined : `base ${base}` });
  const baseOf = basesOf(base);
  const found = [];
  for (const ws of project.workspaces) {
    if (!fs.existsSync(ws.dir)) continue;
    const t = touched(ws, baseOf(ws), project);
    if (t.error && !ws.adoptable) continue;
    if (t.error) die(`verify: ${t.error}`);
    const gone = t.files.length ? [] : deleted(ws, baseOf(ws)).files || [];
    if (t.files.length || gone.length) found.push({ ws, files: t.files.filter((f) => fs.existsSync(path.join(ws.dir, f))) });
  }
  const say = (l) => console.log(l);
  const listTasks = () => {
    const list = tasks(read(project.root));
    if (list) say(`tareas: ${JSON.stringify(list)}`);
  };
  if (!found.length) {
    append(project.root, { event: 'end', stage: 'verify', result: 'ok', detail: 'sin tocados' });
    say('nada que verificar: ningún workspace tiene cambios');
    listTasks();
    return 0;
  }
  for (const { ws } of found.filter((x) => !x.ws.adoptable)) say(`${ws.name}: no adoptable todavía; tiene cambios, pero no se verifica`);
  const adoptable = found.filter((x) => x.ws.adoptable);
  const kept = new Set(adoptable.filter((x) => fresh(project, x.ws, baseOf(x.ws))).map((x) => x.ws.name));
  const fresh0 = new Map(adoptable.map(({ ws }) => [ws.name, new Set(added(ws, baseOf(ws), project).files || [])]));
  const unspecced = (ws, files) => missingSpecs(ws, files.filter((f) => fresh0.get(ws.name).has(f)));
  const missing = new Map(adoptable.map(({ ws, files }) => [ws.name, unspecced(ws, files)]));
  for (const { file, porque } of sinCaso) {
    const hit = adoptable.map((x) => ({ ws: x.ws, rel: tocadoDe(project, x.ws, x.files, file) })).find((x) => x.rel);
    if (!hit) say(`sin caso nuevo: ${file.replace(/\\/g, '/')} no está entre los tocados de ningún workspace; no lo anoto`);
    else append(project.root, { event: 'note', stage: 'verify', ws: hit.ws.name, result: 'sin caso', detail: hit.rel, porque, hash: fileHash(hit.ws, hit.rel) });
  }
  if (integration) {
    const writers = [];
    for (const { ws, files } of adoptable) {
      const specs = [].concat(ws.specPattern || []).map(patternRegExp);
      const code = files.filter((f) => matchAny(ws.codeGlobs, f) && !specs.some((re) => re.test(f)));
      if (!code.length) continue;
      const r = node('build.js', ['input', '--ws', ws.name, '--para', 'test-writer', '--integracion', '--files', ...code]);
      if (r.status !== 0) die(`verify: no pude armar la entrada de integración de ${ws.name}:\n${r.out.trim()}`);
      writers.push(`test-writer: ${ws.name} · pruebas de integración para ${code.length} archivo(s) (${code.join(', ')}) · carpeta ${posix(ws.dir)} · entrada ${posix(path.join(harnessDir(project), 'build', `${ws.name}-test-writer-input.md`))}`);
    }
    if (!writers.length) say('nada para pruebas de integración: ningún workspace tiene código tocado fuera de sus specs');
    writers.forEach(say);
    if (writers.length) launchLines().forEach(say);
    return writers.length ? 3 : 0;
  }
  if (!afterTests) {
    for (const { ws, files } of adoptable.filter((x) => !kept.has(x.ws.name) && ![].concat(x.ws.specPattern || []).length)) {
      if (files.some((f) => matchAny(ws.codeGlobs, f))) say(`${ws.name}: sin specPattern en el manifiesto, no sé dónde va el spec de cada archivo; no pido specs nuevos`);
    }
    const writers = [];
    const entries = read(project.root);
    const corto = chico(entries);
    for (const { ws, files: touchedFiles } of adoptable) {
      if (kept.has(ws.name)) continue;
      const files = missing.get(ws.name);
      const asked = pedidos(entries, ws.name);
      // Con --base (después de un merge) lo tocado es lo que trajo el merge, y su caso ya se pidió donde
      // se hizo: aquí sería pedirle al test-writer pruebas del trabajo de otros, a mitad del merge. En el
      // carril corto o con un plan trivial, tampoco: el paso en rojo lo mide y lo que quede va al informe.
      const camb = baseOf(ws) !== 'HEAD' || corto ? [] : cambiadosDe(ws, touchedFiles, fresh0.get(ws.name)).filter((f) => asked.get(f) !== fileHash(ws, f));
      if (!files.length && !camb.length) continue;
      const base = baseOf(ws) === 'HEAD' ? [] : ['--base', baseOf(ws)];
      const r = node('build.js', ['input', '--ws', ws.name, '--para', 'test-writer', ...base, ...files.flatMap((f) => ['--files', f]), ...camb.flatMap((f) => ['--cambiados', f])]);
      if (r.status !== 0) die(`verify: no pude armar la entrada del test-writer de ${ws.name}:\n${r.out.trim()}`);
      if (camb.length) append(project.root, { event: 'note', stage: 'verify', ws: ws.name, result: 'test-writer', archivos: Object.fromEntries(camb.map((f) => [f, fileHash(ws, f)])) });
      const what = [files.length && `${files.length} archivo(s) sin spec (${files.join(', ')})`, camb.length && `${camb.length} archivo(s) que cambiaron con su spec sin tocar (${camb.join(', ')})`].filter(Boolean);
      writers.push(`test-writer: ${ws.name} · ${what.join(' · ')} · carpeta ${posix(ws.dir)} · entrada ${entradaDe(project, ws)}`);
    }
    if (writers.length) {
      writers.forEach(say);
      launchLines().forEach(say);
      return 3;
    }
  }
  const results = [];
  for (const { ws } of adoptable) {
    if (kept.has(ws.name)) {
      const section = `== ${ws.name}\n  verde con este mismo contenido en una verificación anterior: no se corrió de nuevo`;
      // El paso en rojo no se repite; el informe trae el que quedó, si es de este contenido.
      const data = conPorque(project, ws, rojo.vigente(project, ws));
      results.push({ ws, ok: true, kept: true, section, flag: 'vigente, de una verificación anterior de este mismo contenido', left: [], red: data ? { lines: rojo.lineas(data), data } : null });
      continue;
    }
    const gate = node('ci-gate.js', ['--ws', ws.name, '--base', baseOf(ws)]);
    const section = gateSection(gate.out);
    let flag = 'sin bandera: el gate salió en rojo';
    let moved = '';
    let red = null;
    if (gate.status === 0) {
      // Un spec renombrado pasa a su nombre nuevo en la línea base antes de la bandera, que así la
      // cubre, y el commit la lleva con gates: (test-baseline.js renombra).
      moved = node('test-baseline.js', ['renombra', ws.name]).out.trim();
      const w = node('gate-flag.js', ['write', ws.name, '--result', 'pass', ...(baseOf(ws) === 'HEAD' ? [] : ['--base', baseOf(ws)])]);
      flag = w.status === 0 ? w.out.trim() : `la bandera no se escribió: ${w.out.trim()}`;
      // Después del verde y de la bandera, que no toca (2026-12-15, H26).
      red = pasoEnRojo(project, ws, baseOf(ws));
    }
    const full = [section, moved, ...(red ? red.lines : [])].filter(Boolean).join('\n');
    results.push({ ws, ok: gate.status === 0, section: full, flag, red, left: afterTests ? unspecced(ws, adoptable.find((x) => x.ws === ws).files) : [] });
  }
  // Un spec que quedó en «pasa sin el cambio» vuelve al test-writer una vez por plan, con todos en verde:
  // el rojo se corrige antes. A la segunda queda en el informe como sin demostrar. Un archivo que el
  // test-writer ya tuvo en este plan no vuelve: su entrada traía con qué comprobar su caso, y esa fue su
  // vuelta (2026-12-15: el arreglo de una línea lanzaba dos test-writers). Después de un merge, tampoco, ni
  // en el carril corto o con un plan trivial (chico).
  const back = [];
  const entries = read(project.root);
  if (results.every((r) => r.ok) && !chico(entries)) {
    for (const r of results.filter((x) => !x.kept && x.red && x.red.data && x.red.data.ran && baseOf(x.ws) === 'HEAD')) {
      const done = devueltos(entries, r.ws.name);
      const asked = pedidos(entries, r.ws.name);
      const rows = r.red.data.files.filter((x) => x.state === rojo.ESTADOS.PASA && !x.porque && !done.has(x.spec) && !asked.has(x.file));
      if (rows.length) back.push({ ws: r.ws, rows });
    }
  }
  if (back.length) {
    const writers = [];
    for (const { ws, rows } of back) {
      const b = baseOf(ws) === 'HEAD' ? [] : ['--base', baseOf(ws)];
      const r = node('build.js', ['input', '--ws', ws.name, '--para', 'test-writer', ...b, ...rows.flatMap((x) => ['--cambiados', x.file])]);
      if (r.status !== 0) die(`verify: no pude armar la entrada del test-writer de ${ws.name}:\n${r.out.trim()}`);
      for (const x of rows) append(project.root, { event: 'note', stage: 'verify', ws: ws.name, result: 'devuelto', detail: x.spec });
      writers.push(`test-writer: ${ws.name} · ${rows.length} spec(s) que pasan también sin el cambio, vuelven una sola vez (${rows.map((x) => x.spec).join(', ')}) · carpeta ${posix(ws.dir)} · entrada ${entradaDe(project, ws)}`);
    }
    for (const r of results) say(r.section);
    writers.forEach(say);
    launchLines().forEach(say);
    return 3;
  }
  const ok = results.every((r) => r.ok);
  const rojos = results.filter((r) => !r.ok).map((r) => r.ws.name);
  append(project.root, { event: 'end', stage: 'verify', result: ok ? 'ok' : 'fail', detail: results.map((r) => `${r.ws.name}: ${r.ok ? 'ok' : 'fail'}`).join(', '), rojos: rojos.length ? rojos : undefined });
  const capped = rojos.filter((n) => redStreak(read(project.root), n) >= RED_CAP);
  const rep = informe(project.root, 'verify');
  const body = ['# Verificación', '', `Base: ${base}`, ''];
  for (const r of results) {
    const shown = r.kept && r.red ? [r.section, ...r.red.lines].join('\n') : r.section;
    body.push(`## ${r.ws.name}`, '', '```', shown, '```', '', `Bandera: ${r.flag}`);
    if (r.left.length) body.push(`Sin spec después del test-writer: ${r.left.join(', ')}`);
    const sin = r.red ? rojo.cuenta(r.red.data).sin : [];
    if (sin.length) body.push(`Sin demostrar: ${sin.map((x) => `${x.file} · ${x.porque}`).join('; ')}`);
    body.push('');
  }
  fs.writeFileSync(rep.file, body.join('\n'));
  issues.record(project, { files: [rep.file] });
  for (const r of results) say(r.section);
  const pruebas = (r) => {
    const c = !r.kept && r.red && rojo.cuenta(r.red.data);
    return c && c.total ? ` · ${rojo.cuantos(c)}` : '';
  };
  for (const r of results) say(`${r.ws.name}: ${r.kept ? 'VERDE · bandera vigente, no se corrió de nuevo' : r.ok ? `VERDE · bandera escrita${pruebas(r)}` : `ROJO · ${firstRed(r.section)}`}${r.left.length ? ` · sin spec: ${r.left.join(', ')}` : ''}`);
  for (const n of capped) say(`tope: ${n} lleva ${RED_CAP} verificaciones en rojo desde el último mensaje de la persona; para, dile qué sigue fallando y qué propones, y espera su respuesta`);
  const evFile = path.join(harnessDir(project), 'evidencia.md');
  if (ok && results.some((r) => !r.kept) && fs.existsSync(evFile)) {
    say(`ejemplos: ${posix(evFile)} quedó anterior a esta verificación; comprueba de nuevo los ejemplos que toque este cambio y actualízala antes de commitear`);
  }
  say(`informe: ${posix(rep.file)}`);
  say(rep.first ? 'frase: dila' : 'frase: ya se dijo en esta corrida');
  listTasks();
  return ok ? 0 : 1;
}

module.exports = { run };

function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { base: { type: 'string', default: 'HEAD' }, 'tras-tests': { type: 'boolean' }, 'sin-caso': { type: 'string', multiple: true }, integracion: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  } catch (e) {
    die(`verify: ${e.message}`);
  }
  if (args.values.help) help(__filename);
  const [mode, extra] = args.positionals;
  const usage = 'uso: verify.js run [--base <commit>] [--tras-tests [--sin-caso "<archivo>: <por qué>"]... | --integracion]';
  if (mode !== 'run' || extra || !args.values.base || args.values.base.startsWith('-') || (args.values.integracion && args.values['tras-tests'])) die(usage);
  // En el primer «: »: una ruta de Windows lleva «:» tras la unidad, nunca seguido de espacio (2026-12-15).
  const sinCaso = (args.values['sin-caso'] || []).map((v) => {
    const i = v.indexOf(': ');
    return { file: i > 0 ? v.slice(0, i).trim() : '', porque: i > 0 ? v.slice(i + 2).trim() : '' };
  });
  if (sinCaso.length && (!args.values['tras-tests'] || sinCaso.some((x) => !x.file || !x.porque))) die(usage);
  process.exit(run(requireProject(), args.values.base, args.values['tras-tests'], args.values.integracion, sinCaso));
}

if (require.main === module) main();
