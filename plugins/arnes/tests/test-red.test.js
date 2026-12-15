'use strict';
// El paso en rojo (test-red.js, paso 5.2 de la etapa 5, H26): los specs nuevos o modificados se corren
// contra el código del base, en una copia, y cada archivo de código cambiado dice si tiene una prueba
// que falla sin el cambio. Todo con node --test, que tiene adaptador de resultados de serie.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');
const { loadProject, selectWorkspaces } = require('../scripts/lib/manifest.js');
const red = require('../scripts/test-red.js');

const spec = (...body) => ["const test = require('node:test');", "const assert = require('node:assert/strict');", ...body].join('\n') + '\n';

function toy(files = {}, over = {}) {
  const dir = h.tmp('rojo');
  const head = h.repo(dir, {
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', commands: { typecheck: ['tsc --noEmit'], test: 'node --test {specs}' }, specPattern: '{dir}/{name}.test.js', ...over })),
    '.gitignore': '.tmp/\nnode_modules/\n',
    ...files,
  });
  h.write(dir, '.tmp/harness/plan.md', '# Plan: Rojo\n');
  return { dir, head };
}

const wsOf = (dir) => {
  const project = loadProject(dir);
  return { project, ws: selectWorkspaces(project, ['api'])[0] };
};

// Corre el paso con el temporal del sistema apuntando a una carpeta propia: así se ve que no queda nada
// (ni la copia del base ni sus enlaces), sin mirar el temporal que comparten otros procesos.
async function inOwnTmp(fn) {
  const iso = h.tmp('rojo-tmp');
  const keys = ['TMPDIR', 'TMP', 'TEMP'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = iso;
  try {
    const r = await fn();
    return { r, left: fs.readdirSync(iso) };
  } finally {
    for (const k of keys) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
}

const cli = (dir, args = ['--ws', 'api']) => h.run('test-red.js', args, { cwd: dir });

test('clasifica cada archivo: demostrado, pasa sin el cambio, no corrió en el base, sin prueba nueva y sin spec; deja el json y lo registra', async () => {
  const { dir, head } = toy({
    'src/calc.js': 'exports.suma = (a, b) => a - b;\n',
    'src/calc.test.js': spec("const { suma } = require('./calc.js');", "test('existe', () => assert.equal(typeof suma, 'function'));"),
    'src/precio.js': 'exports.precio = (n) => n * 2;\n',
    'src/precio.test.js': spec("test('base', () => assert.ok(true));"),
    'src/util.js': 'exports.uno = 1;\n',
    'src/util.test.js': spec("test('uno', () => assert.equal(require('./util.js').uno, 1));"),
    'src/fecha.js': "exports.hoy = () => 'lunes';\n",
    'src/fecha.test.js': spec("test('hoy', () => assert.equal(require('./fecha.js').hoy().length > 0, true));"),
    'src/suelto.js': 'exports.x = 1;\n',
  });
  // node_modules ignorado por git: la copia del base lo ve por un enlace, y el spec lo exige.
  h.write(dir, 'node_modules/dep/index.js', "module.exports = 'dep';\n");
  // El arreglo con su prueba: suma restaba.
  h.write(dir, 'src/calc.js', 'exports.suma = (a, b) => a + b;\n');
  h.write(dir, 'src/calc.test.js', spec("const { suma } = require('./calc.js');", "assert.equal(require('dep'), 'dep');", "test('existe', () => assert.equal(typeof suma, 'function'));", "test('suma', () => assert.equal(suma(2, 3), 5));"));
  // El spec que afirma lo que devuelve su propio mock: pasa con o sin el cambio.
  h.write(dir, 'src/precio.js', 'exports.precio = (n) => n * 3;\n');
  h.write(dir, 'src/precio.test.js', spec('const precio = () => 10;', "test('precio', () => assert.equal(precio(), 10));"));
  // Un export nuevo: en el base el spec no llega a correr (con TypeScript, no compilaría).
  h.write(dir, 'src/util.js', 'exports.uno = 1;\nexports.doble = (n) => n * 2;\n');
  h.write(dir, 'src/util.test.js', spec("const { doble } = require('./util.js');", "if (typeof doble !== 'function') throw new TypeError('doble is not a function');", "test('doble', () => assert.equal(doble(2), 4));"));
  // Código cambiado con el spec sin tocar, código cambiado sin spec, y código nuevo con su spec nuevo.
  h.write(dir, 'src/fecha.js', "exports.hoy = () => 'martes';\n");
  h.write(dir, 'src/suelto.js', 'exports.x = 2;\n');
  h.write(dir, 'src/nuevo.js', 'exports.n = 1;\n');
  h.write(dir, 'src/nuevo.test.js', spec("const { n } = require('./nuevo.js');", "test('n', () => assert.equal(n, 1));"));

  const { project, ws } = wsOf(dir);
  const { r, left } = await inOwnTmp(() => red.pasoEnRojo(project, ws, { base: 'HEAD' }));
  assert.ok(r.ran, r.lines.join('\n'));
  assert.deepEqual(left, [], 'la copia del base, sus enlaces y los archivos de la corrida quedan borrados');
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'utf8'), "module.exports = 'dep';\n", 'el node_modules de verdad sigue intacto');

  const byFile = Object.fromEntries(r.data.files.map((f) => [f.file, f]));
  assert.deepEqual(byFile, {
    'src/calc.js': { file: 'src/calc.js', spec: 'src/calc.test.js', state: 'demostrado' },
    'src/fecha.js': { file: 'src/fecha.js', spec: 'src/fecha.test.js', state: 'sin prueba nueva' },
    'src/precio.js': { file: 'src/precio.js', spec: 'src/precio.test.js', state: 'pasa sin el cambio' },
    'src/suelto.js': { file: 'src/suelto.js', spec: null, state: 'sin spec' },
    'src/util.js': { file: 'src/util.js', spec: 'src/util.test.js', state: 'no corrió en el base' },
  });
  const bySpec = Object.fromEntries(r.data.specs.map((s) => [s.spec, s]));
  assert.deepEqual(Object.keys(bySpec).sort(), ['src/calc.test.js', 'src/nuevo.test.js', 'src/precio.test.js', 'src/util.test.js']);
  assert.equal(bySpec['src/calc.test.js'].state, 'demostrado');
  assert.deepEqual(bySpec['src/calc.test.js'].failed, ['suma'], 'el nombre del test que falla en el base');
  assert.equal(bySpec['src/precio.test.js'].state, 'pasa sin el cambio');
  assert.deepEqual(bySpec['src/precio.test.js'].failed, []);
  assert.equal(bySpec['src/util.test.js'].state, 'no corrió en el base');
  assert.equal(bySpec['src/nuevo.test.js'].state, 'no corrió en el base');

  const out = r.lines.join('\n');
  assert.match(out, /^paso en rojo · base [0-9a-f]{10} · 4 spec\(s\) corridos en una copia del base en \d+(,\d)? s$/m);
  assert.match(out, /^ {2}src\/calc\.js · demostrado: src\/calc\.test\.js falla sin el cambio \(suma\)$/m);
  assert.match(out, /^ {2}src\/precio\.js · pasa sin el cambio: src\/precio\.test\.js pasa también en el base$/m);
  assert.match(out, /^ {2}src\/util\.js · no corrió en el base: src\/util\.test\.js no llegó a correr ahí \(usa algo que el base no tiene\); no se sabe$/m);
  assert.match(out, /^ {2}src\/fecha\.js · sin prueba nueva: su spec src\/fecha\.test\.js no cambió$/m);
  assert.match(out, /^ {2}src\/suelto\.js · sin spec$/m);
  assert.match(out, /^ {2}spec src\/nuevo\.test\.js · no corrió en el base: no llegó a correr ahí \(usa algo que el base no tiene\); no se sabe$/m);

  const file = path.join(dir, '.tmp', 'harness', 'gate', 'api-rojo.json');
  assert.equal(r.file, file);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.base, head);
  assert.ok(!Number.isNaN(Date.parse(saved.at)));
  assert.equal(saved.ran, true);
  assert.equal(saved.runner, 'node');
  assert.ok(saved.head && saved.touchedHash && saved.contentHash, 'la huella para saber después si es de este mismo contenido');
  assert.deepEqual(saved.files, r.data.files);
  assert.deepEqual(saved.specs, r.data.specs);
  const issues = fs.readdirSync(path.join(dir, '.tmp', 'harness', 'issues')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'issues', f), 'utf8')));
  assert.ok(issues.some((i) => i.files.some((f) => f.endsWith('.tmp/harness/gate/api-rojo.json'))), 'registrado para que el cierre lo limpie');
});

// 2026-12-15: un test que ya fallaba de antes (en known-failures.txt, que el gate deja pasar) falla
// también en el base, y eso no demuestra nada; un test saltado no corre en ningún lado.
test('un test de known-failures.txt o saltado no cuenta como falla sin el cambio', async () => {
  const { dir } = toy({
    'src/viejo.js': 'exports.v = () => 1;\n',
    'src/viejo.test.js': spec("const { v } = require('./viejo.js');", "test('ya fallaba', () => assert.equal(v(), 2));"),
    'src/mixto.js': 'exports.m = () => 1;\n',
    'src/mixto.test.js': spec("const { m } = require('./mixto.js');", "test('ya fallaba', () => assert.equal(m(), 9));"),
    'tests/known-failures.txt': '2026-12-01 | src/viejo.test.js | ya fallaba\n2026-12-01 | src/mixto.test.js | ya fallaba\n',
  });
  h.write(dir, 'src/viejo.js', 'exports.v = () => 1; // comentario\n');
  h.write(dir, 'src/viejo.test.js', spec("const { v } = require('./viejo.js');", "test('ya fallaba', () => assert.equal(v(), 2));", "test('pasa', () => assert.equal(v(), 1));", "test('saltado', { skip: true }, () => assert.equal(v(), 3));"));
  h.write(dir, 'src/mixto.js', 'exports.m = () => 2;\n');
  h.write(dir, 'src/mixto.test.js', spec("const { m } = require('./mixto.js');", "test('ya fallaba', () => assert.equal(m(), 9));", "test('dos', () => assert.equal(m(), 2));"));
  const { project, ws } = wsOf(dir);
  const { r } = await inOwnTmp(() => red.pasoEnRojo(project, ws, { base: 'HEAD' }));
  const bySpec = Object.fromEntries(r.data.specs.map((s) => [s.spec, s]));
  assert.equal(bySpec['src/viejo.test.js'].state, 'pasa sin el cambio', 'el único que falla en el base ya fallaba de antes');
  assert.deepEqual(bySpec['src/viejo.test.js'].failed, []);
  assert.equal(bySpec['src/mixto.test.js'].state, 'demostrado');
  assert.deepEqual(bySpec['src/mixto.test.js'].failed, ['dos'], 'el que ya fallaba no se nombra');
});

test('todo el código tocado es nuevo: no corre y lo dice en una línea', () => {
  const { dir } = toy({ 'src/a.js': 'exports.a = 1;\n', 'src/a.test.js': spec("test('a', () => {});") });
  h.write(dir, 'src/b.js', 'exports.b = 1;\n');
  h.write(dir, 'src/b.test.js', spec("test('b', () => assert.equal(require('./b.js').b, 1));"));
  const r = cli(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'paso en rojo: no corre, todo el código tocado es nuevo; contra el base sus specs no compilan y ese rojo no demuestra nada');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'gate', 'api-rojo.json'), 'utf8'));
  assert.equal(saved.ran, false);
  assert.match(saved.reason, /todo el código tocado es nuevo/);
});

test('código cambiado con su spec sin tocar: sin prueba nueva, sin correr nada en el base', () => {
  const { dir } = toy({ 'src/a.js': 'exports.a = 1;\n', 'src/a.test.js': spec("test('a', () => {});") });
  h.write(dir, 'src/a.js', 'exports.a = 2;\n');
  const r = cli(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^paso en rojo · base [0-9a-f]{10} · ningún spec nuevo o modificado: no hay qué correr en el base$/m);
  assert.match(r.stdout, /^ {2}src\/a\.js · sin prueba nueva: su spec src\/a\.test\.js no cambió$/m);
});

test('sin {specs}, sin adaptador, sin specPattern o con karma: no corre y lo dice', () => {
  const change = (dir) => h.write(dir, 'src/a.js', 'exports.a = 2;\n');
  const files = { 'src/a.js': 'exports.a = 1;\n', 'src/a.test.js': spec("test('a', () => {});") };

  const whole = toy(files, { commands: { typecheck: ['tsc --noEmit'], test: 'node --test' } });
  change(whole.dir);
  assert.equal(cli(whole.dir).stdout.trim(), 'paso en rojo: no corre, el comando de tests no filtra por spec (le falta {specs})');

  const own = toy({ ...files, 'tools/t.js': '' }, { commands: { typecheck: ['tsc --noEmit'], test: 'node tools/t.js {specs}' } });
  change(own.dir);
  assert.equal(cli(own.dir).stdout.trim(), 'paso en rojo: no corre, no hay adaptador de resultados para node tools/t.js {specs}');

  const bare = toy(files, { specPattern: undefined });
  change(bare.dir);
  assert.equal(cli(bare.dir).stdout.trim(), 'paso en rojo: no corre, el workspace no declara specPattern');

  const angular = { projects: { app: { root: '', architect: { test: { builder: '@angular-devkit/build-angular:karma', options: {} } } } } };
  const ng = toy({ ...files, 'angular.json': JSON.stringify(angular) }, { commands: { typecheck: ['tsc --noEmit'], test: 'ng test {specs}' } });
  change(ng.dir);
  const k = cli(ng.dir);
  assert.equal(k.status, 0, k.stderr);
  assert.equal(k.stdout.trim(), 'paso en rojo: no se corre con karma');
});

test('una corrida en el base que pasa del tope: no se pudo medir, no cuelga, y la copia y sus enlaces quedan borrados', async () => {
  const { dir } = toy({
    'src/lento.js': 'exports.lento = () => { for (;;) {} };\n',
    'src/lento.test.js': spec("test('existe', () => assert.ok(require('./lento.js').lento));"),
  });
  h.write(dir, 'node_modules/dep/index.js', "module.exports = 'dep';\n");
  h.write(dir, 'src/lento.js', 'exports.lento = () => 1;\n');
  h.write(dir, 'src/lento.test.js', spec("test('lento', () => assert.equal(require('./lento.js').lento(), 1));"));
  const { project, ws } = wsOf(dir);
  const t0 = Date.now();
  const { r, left } = await inOwnTmp(() => red.pasoEnRojo(project, ws, { base: 'HEAD', timeoutMs: 3000 }));
  assert.ok(Date.now() - t0 < 60000, 'no espera a la corrida colgada');
  assert.deepEqual(left, [], 'nada queda en el temporal, tampoco cuando la corrida se corta');
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'utf8'), "module.exports = 'dep';\n");
  assert.deepEqual(r.data.files, [{ file: 'src/lento.js', spec: 'src/lento.test.js', state: 'no se pudo medir' }]);
  assert.match(r.lines.join('\n'), /^ {2}src\/lento\.js · no se pudo medir: src\/lento\.test\.js · la corrida en la copia del base pasó del tope de 3 s$/m);
});

// 2026-12-15: la carpeta propia de la corrida se creaba después de la copia y fuera del try; si fallaba,
// la copia del base quedaba en el temporal con el enlace vivo al node_modules de verdad.
test('si algo falla después de armar la copia, la copia y su enlace se borran igual', async () => {
  const { dir } = toy({ 'src/a.js': 'exports.a = 1;\n', 'src/a.test.js': spec("test('a', () => {});") });
  h.write(dir, 'node_modules/dep/index.js', "module.exports = 'dep';\n");
  h.write(dir, 'src/a.js', 'exports.a = 2;\n');
  h.write(dir, 'src/a.test.js', spec("test('a', () => assert.equal(require('./a.js').a, 2));"));
  const { project, ws } = wsOf(dir);
  const mkdtemp = fs.mkdtempSync;
  fs.mkdtempSync = (prefix, ...rest) => {
    if (path.basename(prefix) === 'arnes-rojo-') throw new Error('ENOSPC: sin espacio');
    return mkdtemp(prefix, ...rest);
  };
  try {
    const { r, left } = await inOwnTmp(() => red.pasoEnRojo(project, ws, { base: 'HEAD' }));
    assert.deepEqual(left, [], 'nada queda en el temporal');
    assert.deepEqual(r.data.files, [{ file: 'src/a.js', spec: 'src/a.test.js', state: 'no se pudo medir' }]);
  } finally {
    fs.mkdtempSync = mkdtemp;
  }
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'utf8'), "module.exports = 'dep';\n");
});

// 2026-12-15: una copia de un proceso al que mataron a mitad (el tope de la herramienta que corre verify)
// queda en el temporal con su enlace vivo. La copia siguiente quita sus enlaces sin seguirlos y la borra;
// una reciente puede ser de otra sesión que todavía corre, y no se toca.
test('la copia siguiente barre las copias viejas que dejó un proceso cortado, sin tocar lo que hay detrás de sus enlaces', async () => {
  const { link } = require('../scripts/lib/links.js');
  const { dir } = toy({ 'src/a.js': 'exports.a = 1;\n', 'src/a.test.js': spec("test('a', () => {});") });
  h.write(dir, 'node_modules/dep/index.js', "module.exports = 'dep';\n");
  h.write(dir, 'src/a.js', 'exports.a = 2;\n');
  h.write(dir, 'src/a.test.js', spec("test('a', () => assert.equal(require('./a.js').a, 2));"));
  const { project, ws } = wsOf(dir);
  const { r, left } = await inOwnTmp(async () => {
    const tmp = process.env.TMP;
    const old = Date.now() / 1000 - 7 * 3600;
    for (const name of ['arnes-base-viejo1', 'arnes-base-joven1']) {
      h.write(tmp, `${name}/api/x.js`, 'x\n');
      fs.mkdirSync(path.join(tmp, name, 'api', 'src'), { recursive: true });
      assert.equal(link(path.join(dir, 'node_modules'), path.join(tmp, name, 'api', 'node_modules')), 'link');
    }
    fs.utimesSync(path.join(tmp, 'arnes-base-viejo1'), old, old);
    const res = await red.pasoEnRojo(project, ws, { base: 'HEAD' });
    // La reciente se deja: aquí se quita a mano, primero su enlace.
    const { unlink } = require('../scripts/lib/links.js');
    const joven = fs.readdirSync(tmp);
    assert.equal(unlink(path.join(tmp, 'arnes-base-joven1', 'api', 'node_modules')), null);
    fs.rmSync(path.join(tmp, 'arnes-base-joven1'), { recursive: true });
    return { res, joven };
  });
  assert.deepEqual(r.joven, ['arnes-base-joven1'], 'la vieja se barrió y la reciente quedó');
  assert.deepEqual(left, []);
  assert.equal(r.res.data.files[0].state, 'demostrado');
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'dep', 'index.js'), 'utf8'), "module.exports = 'dep';\n", 'lo que había detrás del enlace sigue intacto');
});

// 2026-12-15, cierre de la etapa 5: la línea «no se midió» salía igual en cada entrega de un repo que no
// puede medir, y enseñaba a no leer la línea de pruebas. El porqué se queda en verify; ship calla.
test('la línea de la entrega no dice nada cuando el paso en rojo no corrió: el porqué es del repo y se queda en verify', () => {
  const { paraLaPersona, lineas } = require('../scripts/lib/rojo.js');
  const data = (reason) => ({ ran: false, reason, files: [], specs: [] });
  for (const reason of ['no se corre con karma', 'no corre, no hay adaptador de resultados para mvn test', 'no corre, el workspace no declara specPattern', 'no corre, el comando de tests no filtra por spec (le falta {specs})', 'no corre, el workspace no declara commands.test ni commands.testJson', 'no corre, el cambio no toca código']) {
    assert.equal(paraLaPersona(data(reason)), null, reason);
    assert.deepEqual(lineas(data(reason)), [`paso en rojo: ${reason}`], 'verify lo sigue diciendo');
  }
  // El tope de tiempo sí es de esta corrida: va dentro de «sin demostrar».
  const tope = { ran: true, files: [{ file: 'src/a.ts', spec: 'src/a.spec.ts', state: 'no se pudo medir' }], specs: [{ spec: 'src/a.spec.ts', state: 'no se pudo medir', failed: [], detail: 'la corrida en la copia del base pasó del tope de 300 s' }] };
  assert.equal(paraLaPersona(tope), 'pruebas: 0 de 1 archivo cambiado tiene una prueba que falla sin el cambio; sin demostrar: src/a.ts · no se pudo medir');
});

test('uso inválido o base irresoluble → 2', () => {
  const { dir } = toy({ 'src/a.js': 'exports.a = 1;\n' });
  assert.equal(cli(dir, []).status, 2);
  const bad = cli(dir, ['--ws', 'api', '--base', 'no-existe']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /base irresoluble: no-existe/);
});
