'use strict';
// Verify y las pruebas que fallan sin el cambio (etapa 5, pasos 5.3 y 5.5; H25 y H26, sesión fc8c2e3f,
// 2026-12-15: «el arnés cumple pero no garantiza en pruebas»). La primera pasada pide el test-writer
// también para el código que cambió con su spec sin tocar; después del gate en verde, el paso en rojo
// dice qué archivos tienen una prueba que falla sin el cambio, y el spec que pasa igual vuelve al
// test-writer una sola vez. Repos de juguete con node --test, que tiene adaptador de resultados de serie.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tl = require('../scripts/lib/timeline.js');
const rojo = require('../scripts/lib/rojo.js');
const h = require('./helpers.js');

const BIN = h.fakeBin(h.tmp('bin-verify-rojo'), 'tsc', h.FAKE_TSC);
const run = (dir, args) => h.run('verify.js', ['run', ...args], { cwd: dir, env: h.withPath(BIN, { CI_MERGE_REQUEST_DIFF_BASE_SHA: '' }) });
const spec = (...body) => ["const test = require('node:test');", "const assert = require('node:assert/strict');", ...body].join('\n') + '\n';
const informe = (out) => fs.readFileSync(/^informe: (\S+)$/m.exec(out)[1], 'utf8');

// pre: la carpeta del workspace dentro del repo ('api/'), para las rutas con el prefijo del repo; plan:
// false deja el repo sin plan.
function toy(over = {}, { pre = '', plan = true } = {}) {
  const dir = h.tmp('verify-rojo');
  h.repo(dir, {
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', ...(pre ? { path: pre.replace(/\/$/, ''), git: '..' } : {}), commands: { typecheck: ['tsc --noEmit'], test: 'node --test {specs}' }, specPattern: '{dir}/{name}.test.js', ...over })),
    '.gitignore': '.tmp/\nnode_modules/\n',
    [`${pre}src/calc.js`]: 'exports.suma = (a, b) => a - b;\n',
    [`${pre}src/calc.test.js`]: spec("const { suma } = require('./calc.js');", "test('existe', () => assert.equal(typeof suma, 'function'));"),
    [`${pre}src/precio.js`]: 'exports.precio = (n) => n * 2;\n',
    [`${pre}src/precio.test.js`]: spec("test('base', () => assert.ok(true));"),
  });
  if (!plan) return dir;
  h.write(dir, '.tmp/harness/plan.md', '# Plan: Rojo\n');
  for (const e of [{ event: 'start', stage: 'plan' }, { event: 'end', stage: 'plan', result: 'ok' }]) tl.append(dir, e);
  return dir;
}
const leer = (dir, f) => JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'gate', f), 'utf8'));

test('primera pasada: el código que cambió con su spec sin tocar pide el test-writer, con la sección nueva; «sin caso nuevo» va a sus líneas y al informe, y no se vuelve a pedir', () => {
  const dir = toy();
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a - b; // resta\n');
  let r = run(dir, []);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^test-writer: api · 1 archivo\(s\) que cambiaron con su spec sin tocar \(src\/calc\.js\) · carpeta \S+ · entrada \S+\/build\/api-test-writer-input\.md$/m);
  const entrada = fs.readFileSync(path.join(dir, '.tmp/harness/build/api-test-writer-input.md'), 'utf8');
  assert.match(entrada, /## Código que cambió: agrega a su spec el caso que falla sin el cambio\n[\s\S]*- src\/calc\.js → su spec: src\/calc\.test\.js\n[\s\S]*### src\/calc\.js, contra el base\n\n````diff\n[\s\S]*\+exports\.suma = \(a, b\) => a - b; \/\/ resta/);
  assert.doesNotMatch(entrada, /## Archivos para spec/, 'no hay código nuevo sin spec');

  // El test-writer no agregó nada: es un comentario. La skill pasa su porqué.
  r = run(dir, ['--tras-tests', '--sin-caso', 'src/calc.js: solo cambia un comentario']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^paso en rojo · base [0-9a-f]{10} · ningún spec nuevo o modificado: no hay qué correr en el base$/m);
  assert.match(r.stdout, /^ {2}src\/calc\.js · sin prueba nueva: su spec src\/calc\.test\.js no cambió · sin caso nuevo: solo cambia un comentario$/m);
  assert.match(r.stdout, /^api: VERDE · bandera escrita · 0 de 1 archivo cambiado tiene una prueba que falla sin el cambio$/m);
  assert.match(informe(r.stdout), /^Sin demostrar: src\/calc\.js · solo cambia un comentario$/m);
  assert.equal(h.run('gate-flag.js', ['check', 'api'], { cwd: dir }).status, 0, 'la bandera, como siempre');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.tmp/harness/gate/api-rojo.json'), 'utf8')).files[0].porque, 'solo cambia un comentario');

  // Otra corrida con otro archivo tocado: el mismo contenido de calc.js no vuelve a pedirse.
  h.write(dir, 'src/nuevo.js', 'exports.n = 1;\n');
  h.write(dir, 'src/nuevo.test.js', spec("test('n', () => assert.equal(require('./nuevo.js').n, 1));"));
  r = run(dir, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^test-writer:/m);
  assert.match(r.stdout, /^ {2}src\/calc\.js · sin prueba nueva: .* · sin caso nuevo: solo cambia un comentario$/m, 'su porqué sigue mientras el archivo no cambie');
  // Si calc.js cambia otra vez, sí.
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  assert.match(run(dir, []).stdout, /^test-writer: api · 1 archivo\(s\) que cambiaron con su spec sin tocar \(src\/calc\.js\)/m);
});

test('después del gate: el paso en rojo en la sección y el veredicto; un spec que pasa sin el cambio vuelve una vez, a la segunda queda sin demostrar; con la bandera vigente no se repite', () => {
  const dir = toy();
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  h.write(dir, 'src/calc.test.js', spec("const { suma } = require('./calc.js');", "test('suma', () => assert.equal(suma(2, 3), 5));"));
  h.write(dir, 'src/precio.js', 'exports.precio = (n) => n * 3;\n');
  h.write(dir, 'src/precio.test.js', spec('const precio = () => 10;', "test('precio', () => assert.equal(precio(), 10));"));
  let r = run(dir, []);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^paso en rojo · base [0-9a-f]{10} · 2 spec\(s\) corridos en una copia del base en \d+(,\d)? s$/m);
  assert.match(r.stdout, /^ {2}src\/calc\.js · demostrado: src\/calc\.test\.js falla sin el cambio \(suma\)$/m);
  assert.match(r.stdout, /^ {2}src\/precio\.js · pasa sin el cambio: src\/precio\.test\.js pasa también en el base$/m);
  assert.match(r.stdout, /^test-writer: api · 1 spec\(s\) que pasan también sin el cambio, vuelven una sola vez \(src\/precio\.test\.js\) · carpeta \S+ · entrada \S+\/build\/api-test-writer-input\.md$/m);
  assert.match(r.stdout, /^siguiente: lanza un arnes:test-writer por cada entrada/m);
  assert.doesNotMatch(r.stdout, /^api: VERDE/m, 'todavía no hay veredicto');
  assert.equal(h.run('gate-flag.js', ['check', 'api'], { cwd: dir }).status, 0, 'el gate quedó verde y su bandera escrita: el paso en rojo no la quita');
  const entrada = fs.readFileSync(path.join(dir, '.tmp/harness/build/api-test-writer-input.md'), 'utf8');
  assert.match(entrada, /- src\/precio\.js → su spec: src\/precio\.test\.js\n {2}vuelve: el caso que agregaste pasa también sin el cambio \(src\/precio\.test\.js\); cámbialo para que falle sin él, o di «sin caso nuevo: <por qué>»/);
  assert.doesNotMatch(entrada, /- src\/calc\.js →/, 'el demostrado no vuelve');
  assert.deepEqual(tl.read(dir).filter((e) => e.result === 'devuelto').map((e) => [e.ws, e.detail]), [['api', 'src/precio.test.js']]);

  // El test-writer lo tocó, pero sigue afirmando su mock: a la segunda no vuelve.
  fs.appendFileSync(path.join(dir, 'src/precio.test.js'), "test('otra vez', () => assert.equal(1, 1));\n");
  r = run(dir, ['--tras-tests']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^test-writer:/m);
  assert.match(r.stdout, /^api: VERDE · bandera escrita · 1 de 2 archivos cambiados tienen una prueba que falla sin el cambio$/m);
  let md = informe(r.stdout);
  assert.match(md, /^ {2}src\/precio\.js · pasa sin el cambio: src\/precio\.test\.js pasa también en el base$/m, 'las líneas van en la sección del workspace');
  assert.match(md, /^Sin demostrar: src\/precio\.js · su prueba pasa también sin el cambio$/m);
  assert.equal(tl.read(dir).filter((e) => e.result === 'devuelto').length, 1);

  // Bandera vigente: no se corre nada otra vez, y el informe sigue diciendo lo que quedó.
  r = run(dir, ['--tras-tests']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: VERDE · bandera vigente, no se corrió de nuevo$/m);
  assert.doesNotMatch(r.stdout, /^paso en rojo/m, 'no repite el paso en rojo');
  assert.doesNotMatch(r.stdout, /^test-writer:/m);
  md = informe(r.stdout);
  assert.match(md, /^Sin demostrar: src\/precio\.js · su prueba pasa también sin el cambio$/m);
});

// 2026-12-15, revisión del cambio entero: el arreglo de una línea en un archivo con spec lanzaba hasta dos
// test-writers (el que agrega el caso y el que lo corrige si pasa sin el cambio). Ahora es uno por archivo
// y por plan: su entrada trae con qué comprobar su caso, y lo corrige él una vez en la misma vuelta.
test('el arreglo típico lanza un solo test-writer: su entrada trae la comprobación, y si su caso pasa sin el cambio no vuelve', () => {
  const dir = toy();
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  let r = run(dir, []);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const entrada = fs.readFileSync(path.join(dir, '.tmp/harness/build/api-test-writer-input.md'), 'utf8');
  assert.match(entrada, /^Al terminar, comprueba tu caso con `node "[^"]+\/test-red\.js" --ws api`: si tu spec sale en «pasa sin el cambio», cámbialo una vez para que falle sin el cambio\. Si sigue igual, dilo en tu reporte\.$/m);

  // El test-writer agregó un caso que afirma su propio mock y no lo pudo corregir.
  h.write(dir, 'src/calc.test.js', spec("const { suma } = require('./calc.js');", "test('existe', () => assert.equal(typeof suma, 'function'));", "test('mock', () => assert.equal((() => 5)(), 5));"));
  r = run(dir, ['--tras-tests']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^test-writer:/m, 'ya tuvo su vuelta en este plan');
  assert.match(r.stdout, /^api: VERDE · bandera escrita · 0 de 1 archivo cambiado tiene una prueba que falla sin el cambio$/m);
  assert.match(informe(r.stdout), /^Sin demostrar: src\/calc\.js · su prueba pasa también sin el cambio$/m);
  assert.equal(tl.read(dir).filter((e) => e.result === 'devuelto').length, 0);
});

test('un spec devuelto no vuelve en otra corrida de verify del mismo plan, aunque cambie otro archivo', () => {
  const dir = toy();
  h.write(dir, 'src/precio.js', 'exports.precio = (n) => n * 3;\n');
  h.write(dir, 'src/precio.test.js', spec('const precio = () => 10;', "test('precio', () => assert.equal(precio(), 10));"));
  let r = run(dir, []);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^test-writer: api · 1 spec\(s\) que pasan también sin el cambio, vuelven una sola vez \(src\/precio\.test\.js\)/m);
  // El test-writer no logra que falle; después la persona pide otra cosa y se verifica de nuevo.
  fs.appendFileSync(path.join(dir, 'src/precio.test.js'), "test('otra', () => assert.ok(true));\n");
  assert.equal(run(dir, ['--tras-tests']).status, 0);
  h.write(dir, 'src/otro.js', 'exports.o = 1;\n');
  h.write(dir, 'src/otro.test.js', spec("test('o', () => assert.equal(require('./otro.js').o, 1));"));
  r = run(dir, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^test-writer:/m);
  assert.match(informe(r.stdout), /^Sin demostrar: src\/precio\.js · su prueba pasa también sin el cambio$/m);
});

test('después de un merge (verify con --base) no pide test-writer para el código que cambió: ya se pidió donde se hizo', () => {
  const dir = toy();
  const before = h.git(dir, 'rev-parse', 'HEAD');
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  h.commitAll(dir, 'lo que trae el merge');
  let r = run(dir, ['--base', before]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^test-writer:/m);
  assert.match(r.stdout, /^ {2}src\/calc\.js · sin prueba nueva: su spec src\/calc\.test\.js no cambió$/m, 'el paso en rojo lo mide igual');
  // 2026-12-15: esa medición es del trabajo que trajo el merge; no va a la entrega (ship.js pruebasDe).
  assert.equal(leer(dir, 'api.json').base, before, 'la bandera guarda el base del merge');
  assert.equal(rojo.deLaBandera(leer(dir, 'api-rojo.json'), leer(dir, 'api.json')), null, 'medido contra el base de un merge: no va a la entrega');
  // Una verificación normal contra HEAD después, sí.
  h.write(dir, 'src/precio.js', 'exports.precio = (n) => n * 3;\n');
  r = run(dir, ['--tras-tests']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(leer(dir, 'api.json').base, 'HEAD');
  assert.ok(rojo.deLaBandera(leer(dir, 'api-rojo.json'), leer(dir, 'api.json')), 'medido contra HEAD: va a la entrega');
});

// 2026-12-15, cierre de la etapa 5: el arreglo de una línea por el carril corto o con /arnes:plan --trivial
// lanzaba un test-writer que antes no se lanzaba. Ahí verify no pide el código que cambió con su spec ni
// devuelve un spec que pasa sin el cambio; el paso en rojo mide igual y lo que quede va al informe.
for (const detail of ['carril corto: aprobado por reglas (api, 1 archivo(s))', 'trivial, pedido por la persona']) {
  test(`plan aprobado «${detail.split(/[:,]/)[0]}»: el código que cambió no lanza el test-writer ni vuelve; el código nuevo sin spec sí se pide`, () => {
    const dir = toy();
    tl.append(dir, { event: 'note', stage: 'plan', result: 'aprobado', detail });
    h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
    h.write(dir, 'src/precio.js', 'exports.precio = (n) => n * 3;\n');
    h.write(dir, 'src/precio.test.js', spec('const precio = () => 10;', "test('precio', () => assert.equal(precio(), 10));"));
    let r = run(dir, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /^test-writer:/m);
    assert.match(r.stdout, /^ {2}src\/calc\.js · sin prueba nueva: su spec src\/calc\.test\.js no cambió$/m, 'el paso en rojo mide igual');
    assert.match(r.stdout, /^ {2}src\/precio\.js · pasa sin el cambio: src\/precio\.test\.js pasa también en el base$/m);
    assert.match(r.stdout, /^api: VERDE · bandera escrita · 0 de 2 archivos cambiados tienen una prueba que falla sin el cambio$/m);
    assert.match(informe(r.stdout), /^Sin demostrar: src\/calc\.js · nadie le agregó una prueba; src\/precio\.js · su prueba pasa también sin el cambio$/m);
    assert.deepEqual(tl.read(dir).filter((e) => e.result === 'test-writer' || e.result === 'devuelto'), [], 'ni pedido ni devuelto');
    assert.equal(rojo.paraLaPersona(rojo.deLaBandera(leer(dir, 'api-rojo.json'), leer(dir, 'api.json'))), 'pruebas: 0 de 2 archivos cambiados tienen una prueba que falla sin el cambio; sin demostrar: src/calc.js · nadie le agregó una prueba; src/precio.js · su prueba pasa también sin el cambio', 'y la línea del push');

    // El código nuevo sin spec, como antes de la etapa 5.
    h.write(dir, 'src/nuevo.js', 'exports.n = 1;\n');
    r = run(dir, []);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /^test-writer: api · 1 archivo\(s\) sin spec \(src\/nuevo\.js\) · carpeta \S+ · entrada \S+$/m);
  });
}

test('sin plan, verify pide el test-writer del código que cambió como con un plan normal', () => {
  const dir = toy({}, { plan: false });
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  const r = run(dir, []);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /^test-writer: api · 1 archivo\(s\) que cambiaron con su spec sin tocar \(src\/calc\.js\)/m);
});

test('--sin-caso parte en el primer «: » y reconoce la ruta absoluta y la que trae el prefijo del repo, con cualquier barra', () => {
  const dir = toy({}, { pre: 'api/' });
  h.write(dir, 'api/src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  h.write(dir, 'api/src/precio.js', 'exports.precio = (n) => n * 3;\n');
  const abs = path.join(dir, 'api', 'src', 'calc.js');
  const r = run(dir, ['--tras-tests', '--sin-caso', `${abs.replace(/\//g, '\\')}: es un refactor: no cambia lo que devuelve`, '--sin-caso', 'api\\src\\precio.js: solo cambia un texto', '--sin-caso', `${path.join(dir, 'api', 'src', 'otro.js').replace(/\\/g, '/')}: no está`]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ {2}src\/calc\.js · sin prueba nueva: su spec src\/calc\.test\.js no cambió · sin caso nuevo: es un refactor: no cambia lo que devuelve$/m);
  assert.match(r.stdout, /^ {2}src\/precio\.js · sin prueba nueva: su spec src\/precio\.test\.js no cambió · sin caso nuevo: solo cambia un texto$/m);
  assert.match(r.stdout, /^sin caso nuevo: \S+\/api\/src\/otro\.js no está entre los tocados de ningún workspace; no lo anoto$/m);
  assert.deepEqual(tl.read(dir).filter((e) => e.result === 'sin caso').map((e) => e.detail), ['src/calc.js', 'src/precio.js']);
});

test('con el paso en rojo que no corre, verify sigue en verde y dice por qué en una línea', () => {
  const dir = toy();
  h.write(dir, 'src/nuevo.js', 'exports.n = 1;\n');
  h.write(dir, 'src/nuevo.test.js', spec("test('n', () => assert.equal(require('./nuevo.js').n, 1));"));
  let r = run(dir, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^paso en rojo: no corre, todo el código tocado es nuevo; contra el base sus specs no compilan y ese rojo no demuestra nada$/m);
  assert.match(r.stdout, /^api: VERDE · bandera escrita$/m, 'sin cuenta: no hay código que ya existía');

  const sin = toy({ commands: { typecheck: ['tsc --noEmit'], test: 'node --test src/calc.test.js' } });
  h.write(sin, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  h.write(sin, 'src/calc.test.js', spec("const { suma } = require('./calc.js');", "test('suma', () => assert.equal(suma(2, 3), 5));"));
  r = run(sin, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^paso en rojo: no corre, el comando de tests no filtra por spec \(le falta \{specs\}\)$/m);
  assert.match(r.stdout, /^api: VERDE · bandera escrita$/m);
});

test('--sin-caso solo va con --tras-tests y con la forma «archivo: por qué»', () => {
  const dir = toy();
  assert.equal(run(dir, ['--sin-caso', 'src/calc.js: x']).status, 2);
  assert.equal(run(dir, ['--tras-tests', '--sin-caso', 'sin porqué']).status, 2);
  assert.equal(run(dir, ['--tras-tests', '--sin-caso', 'C:\\repo\\src\\calc.js:sin espacio']).status, 2, 'parte en «: », no en el primer «:»');
});
