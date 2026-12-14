'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const m = require('../scripts/lib/manifest.js');
const { globToRegExp, matchAny } = require('../scripts/lib/glob.js');
const { expand, MAX_LINE } = require('../scripts/lib/exec.js');
const h = require('./helpers.js');

const FIXTURES = path.join(__dirname, 'fixtures');

test('los fixtures reales validan: composiciones y manifiestos de repo de academico y renova365', () => {
  const files = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 6, `esperaba al menos 6 fixtures, hay ${files.length}`);
  for (const f of files) {
    const data = JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8'));
    assert.deepEqual(m.validate(data), [], f);
    assert.equal(Boolean(data.repos), !f.includes('--'), `${f}: los de carpeta no llevan "--" en el nombre`);
  }
});

test('validate: sin typecheck ni test explica que necesita uno de los dos', () => {
  const errs = m.validate({ version: 1, name: 'x', workspaces: [h.workspace({ commands: { lint: 'eslint {files}' } })] });
  assert.equal(errs.length, 1, errs.join(' | '));
  assert.match(errs[0], /workspaces\[0\]\.commands: necesita al menos uno de typecheck, test/);
});

// Cuatro sesiones de renova365 (2026-11-17 y 18): el manifiesto del api traía en main un campo que el
// arnés no conoce, allowedExceptions. Invalidaba el manifiesto entero, así que en cada worktree nuevo
// ninguna etapa corría y el plan se aprobaba a mano, por fuera del arnés.
test('un campo que el arnés no conoce no invalida el manifiesto: se ignora y se nombra', () => {
  const ws = { ...h.workspace(), allowedExceptions: [{ command: 'bash tools/ensayo.sh' }], commands: { ...h.workspace().commands, deploy: 'x' } };
  const data = { version: 1, name: 'x', workspaces: [ws], notas: 'de otra versión' };
  assert.deepEqual(m.validate(data), []);
  assert.deepEqual(m.unknown(data), [{ at: 'workspaces[0].commands', field: 'deploy' }, { at: 'workspaces[0]', field: 'allowedExceptions' }, { at: '(raíz)', field: 'notas' }]);
  assert.deepEqual(m.unknown({ version: 1, name: 'x', workspaces: [h.workspace()] }), []);
  const dir = h.tmp('desconocido');
  h.repo(dir, { '.claude/harness.json': h.manifestJson(data), 'src/a.ts': 'a\n' });
  const project = m.loadProject(dir);
  assert.deepEqual(project.errors, []);
  assert.deepEqual(project.ignored.map((x) => x.field), ['deploy', 'allowedExceptions', 'notas']);
  assert.equal(project.workspaces.length, 1, 'el workspace carga igual');
  const r = h.run('lib/manifest.js', ['validate'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^válido: /);
  assert.match(r.stdout, /^se ignora: .*harness\.json: workspaces\[0\]: campo desconocido "allowedExceptions"$/m);
  // Una composición con un campo de más sigue siendo una composición, y un error suyo se dice como suyo.
  assert.deepEqual(m.validate({ version: 1, name: 'x', repos: [{ path: 'a', nota: 1 }], extra: 1 }), []);
  assert.match(m.validate({ version: 1, name: 'x', repos: [{ path: '/a' }] }).join(' | '), /^repos\[0\]\.path: "\/a" no cumple/);
});

test('validate: rechaza rutas absolutas, otra versión y specPattern sin {name}', () => {
  const cases = [
    [{ path: 'C:\\repo' }, /no cumple/],
    [{ path: '/repo' }, /no cumple/],
    [{ specPattern: '{dir}/x.spec.ts' }, /no cumple/],
  ];
  for (const [over, re] of cases) {
    const errs = m.validate({ version: 1, name: 'x', workspaces: [h.workspace(over)] });
    assert.ok(errs.some((e) => re.test(e)), `${JSON.stringify(over)} → ${errs.join(' | ')}`);
  }
  assert.ok(m.validate({ version: 2, name: 'x', workspaces: [h.workspace()] }).some((e) => /debe ser 1/.test(e)));
});

test('validate: specPattern acepta string o lista', () => {
  for (const specPattern of ['{dir}/{name}.spec.ts', ['{dir}/__test__/{name}.spec.ts', '{dir}/{name}.spec.ts']]) {
    assert.deepEqual(m.validate({ version: 1, name: 'x', workspaces: [h.workspace({ specPattern })] }), []);
  }
});

test('validate: workspaces y repos juntos no son ninguna de las dos formas', () => {
  const errs = m.validate({ version: 1, name: 'x', workspaces: [h.workspace()], repos: [{ path: 'a' }] });
  assert.ok(errs.length > 0);
});

test('validate: nombres de workspace y rutas de repo no se repiten', () => {
  assert.match(m.validate({ version: 1, name: 'x', workspaces: [h.workspace(), h.workspace({ path: 'b' })] })[0], /nombre repetido/);
  assert.match(m.validate({ version: 1, name: 'x', repos: [{ path: 'a' }, { path: 'a' }] })[0], /ruta repetida/);
});

function folder() {
  const root = h.tmp('folder');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api' })) });
  h.repo(path.join(root, 'client'), { '.claude/harness.json': h.repoManifest('client', h.workspace({ name: 'client' })) });
  h.repo(path.join(root, 'legacy'), { 'composer.json': '{}' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }, { path: 'client' }, { path: 'legacy' }] }));
  return root;
}

test('loadProject: desde la carpeta compone los repos; el que no tiene manifiesto es no adoptable', () => {
  const root = folder();
  const p = m.loadProject(root);
  assert.equal(p.kind, 'folder');
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.workspaces.map((w) => [w.name, w.rel, w.adoptable]), [
    ['api', 'api', true],
    ['client', 'client', true],
    ['legacy', 'legacy', false],
  ]);
  assert.equal(m.harnessDir(p), path.join(root, '.tmp', 'harness'));
});

test('loadProject: desde dentro de un repo listado sube hasta la composición y ve a sus hermanos', () => {
  const root = folder();
  const p = m.loadProject(path.join(root, 'api', 'src'));
  assert.equal(p.kind, 'folder');
  assert.equal(p.root, root);
  assert.equal(p.workspaces.length, 3);
});

test('loadProject: un repo que la composición de arriba no lista se resuelve solo', () => {
  const root = folder();
  const suelto = path.join(root, 'suelto');
  h.repo(suelto, { '.claude/harness.json': h.repoManifest('suelto') });
  const p = m.loadProject(suelto);
  assert.equal(p.kind, 'repo');
  assert.equal(p.root, suelto);
  assert.deepEqual(p.workspaces.map((w) => w.rel), ['']);
});

test('loadProject: contract en los dos niveles y composición dentro de composición son errores', () => {
  const root = h.tmp('folder-err');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api', h.workspace({ contract: { provides: ['src/**'] } })) });
  h.write(root, 'otra/.claude/harness.json', h.manifestJson({ version: 1, name: 'otra', repos: [{ path: 'x' }] }));
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'c', repos: [{ path: 'api', contract: { provides: ['dto/**'] } }, { path: 'otra' }] }));
  const p = m.loadProject(root);
  assert.ok(p.errors.some((e) => /declarado también en la composición/.test(e)), p.errors.join(' | '));
  assert.ok(p.errors.some((e) => /no puede ser otra composición/.test(e)), p.errors.join(' | '));
});

test('loadProject: sin manifiesto subiendo devuelve null', () => {
  assert.equal(m.loadProject(h.tmp('vacio')), null);
});

test('resolveWorkspace: gana la carpeta más larga; fuera de todo workspace es null', () => {
  const root = h.tmp('mono');
  h.repo(root, {
    '.claude/harness.json': h.repoManifest('mono', h.workspace({ name: 'raiz' }), h.workspace({ name: 'pkg', path: 'packages/a', git: '../..' })),
  });
  const p = m.loadProject(root);
  assert.equal(m.resolveWorkspace(p, path.join(root, 'packages', 'a', 'src', 'x.ts')).ws.name, 'pkg');
  assert.equal(m.resolveWorkspace(p, path.join(root, 'packages', 'a', 'src', 'x.ts')).rel, 'src/x.ts');
  assert.equal(m.resolveWorkspace(p, path.join(root, 'otro.ts')).ws.name, 'raiz');
  assert.equal(m.resolveWorkspace(p, path.dirname(root)), null);
  assert.equal(p.workspaces[1].gitRoot, root);
  if (process.platform === 'win32') assert.equal(m.resolveWorkspace(p, path.join(root, 'PACKAGES', 'A', 'y.ts')).ws.name, 'pkg');
});

test('CLI: validate, which y show con sus exit codes', () => {
  const root = folder();
  assert.equal(h.run('lib/manifest.js', ['validate'], { cwd: root }).status, 0);
  const which = h.run('lib/manifest.js', ['which', path.join(root, 'client', 'src', 'a.ts')], { cwd: root });
  assert.equal(which.status, 0);
  assert.equal(which.stdout.trim(), 'client\tsrc/a.ts');
  assert.equal(h.run('lib/manifest.js', ['which', path.dirname(root)], { cwd: root }).status, 1);
  assert.match(h.run('lib/manifest.js', ['show'], { cwd: root }).stdout, /legacy\s+legacy\s+no adoptable/);
  const bad = h.write(root, 'malo.json', '{"version": 1}');
  assert.equal(h.run('lib/manifest.js', ['validate', bad], { cwd: root }).status, 1);
  assert.equal(h.run('lib/manifest.js', ['show'], { cwd: h.tmp('nada') }).status, 2);
  assert.match(h.run('lib/manifest.js', ['--help']).stdout, /Exit:/);
});

test('glob: **, *, ? y llaves contra la ruta completa', () => {
  assert.ok(matchAny(['**/*.{ts,tsx}'], 'src/a/b.tsx'));
  assert.ok(matchAny(['**/*.{ts,tsx}'], 'b.ts'));
  assert.ok(!matchAny(['**/*.{ts,tsx}'], 'README.md'));
  assert.ok(matchAny(['prisma/migrations/**'], 'prisma/migrations/0_init/migration.sql'));
  assert.ok(!matchAny(['src/*.ts'], 'src/a/b.ts'));
  assert.ok(globToRegExp('src/?.ts').test('src/a.ts'));
  assert.ok(matchAny(['libs\\shared\\**'], 'libs/shared/x.ts'), 'acepta globs con barra invertida');
});

test('expand: cita las rutas, parte la lista larga y no corre nada con lista vacía', () => {
  assert.deepEqual(expand('eslint {files} --max-warnings=0', { files: ['a b.ts', 'c.ts'] }), ['eslint "a b.ts" "c.ts" --max-warnings=0']);
  assert.deepEqual(expand('jest', {}), ['jest']);
  assert.deepEqual(expand('jest {specs}', { specs: [] }), []);
  const many = Array.from({ length: 2000 }, (_, i) => `src/modulo-${i}/archivo-${i}.spec.ts`);
  const cmds = expand('npx jest {specs} --runTestsByPath', { specs: many });
  assert.ok(cmds.length > 1, 'debería partir la lista');
  for (const c of cmds) assert.ok(c.length <= MAX_LINE + 50, `línea de ${c.length}`);
  assert.equal(cmds.join(' ').match(/\.spec\.ts"/g).length, many.length, 'ningún spec se pierde al partir');
  assert.throws(() => expand('x {files}', { files: ['a"b'] }), /comillas/);
});

// ---------- la configuración efectiva: el archivo de la rama más los ajustes guardados ----------

const ajustes = require('../scripts/lib/ajustes.js');

// Guarda en el almacén del repo de root el cambio de antes a después del manifiesto de esa raíz.
function ajuste(root, detalle, change, opts = {}) {
  const file = path.join(root, '.claude', 'harness.json');
  const antes = JSON.parse(fs.readFileSync(file, 'utf8'));
  const despues = JSON.parse(JSON.stringify(antes));
  change(despues);
  ajustes.record(root, { detalle, ops: ajustes.diff(antes, despues), ...opts }, antes);
}

test('loadProject devuelve la efectiva: los ajustes guardados encima del archivo, también desde un worktree, y el archivo no cambia', () => {
  const dir = h.tmp('efectiva');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api', h.workspace({ riskPaths: ['src/auth/**'] })), 'src/a.ts': 'a\n' });
  const before = fs.readFileSync(path.join(dir, '.claude', 'harness.json'), 'utf8');
  ajuste(dir, 'api · defaultBranch: develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
  ajuste(dir, 'api · riskPaths: nómina', (d) => d.workspaces[0].riskPaths.push('src/nomina/**'), { local: true });
  const p = m.loadProject(dir);
  assert.deepEqual(p.errors, []);
  assert.equal(p.workspaces[0].defaultBranch, 'develop');
  assert.deepEqual(p.workspaces[0].riskPaths, ['src/auth/**', 'src/nomina/**']);
  assert.deepEqual(p.ajustes.map((a) => [a.detalle, a.local, a.file]), [
    ['api · defaultBranch: develop', false, path.join(dir, '.claude', 'harness.json')],
    ['api · riskPaths: nómina', true, path.join(dir, '.claude', 'harness.json')],
  ]);
  assert.deepEqual(p.skipped, []);
  assert.equal(fs.readFileSync(path.join(dir, '.claude', 'harness.json'), 'utf8'), before, 'el archivo de la rama no se toca');
  assert.equal(h.git(dir, 'status', '--porcelain'), '', 'git no ve nada');
  // Un worktree del mismo repo ve los mismos ajustes, sobre el archivo de su rama.
  const wt = h.nativeWorktree(dir, 'uno');
  const pw = m.loadProject(wt);
  assert.equal(pw.workspaces[0].defaultBranch, 'develop');
  assert.equal(pw.ajustes.length, 2);
  // read da también el archivo de la rama, sin ajustes, para quien tenga que comparar.
  const r = m.read(path.join(dir, '.claude', 'harness.json'));
  assert.equal(r.branch.workspaces[0].defaultBranch, undefined);
  assert.equal(r.data.workspaces[0].defaultBranch, 'develop');
  assert.equal(r.fromHead, null);
});

// Un repo que no versiona su manifiesto: el worktree nace sin él. Hasta la 0.8.11 el arnés le copiaba el
// del checkout principal (lib/config-propia.js carry); desde la 0.9.0 (2026-12-14) se lee el del
// principal, y el proyecto sigue siendo el del worktree: su raíz, sus workspaces, su timeline.
test('un worktree enlazado sin manifiesto lee el de su checkout principal, y el proyecto es el del worktree', () => {
  const dir = h.tmp('sin-versionar');
  h.repo(dir, { '.gitignore': '.tmp/\n.claude/worktrees/\n', 'src/a.ts': 'a\n' });
  h.write(dir, '.claude/harness.json', h.repoManifest('api', h.workspace({ defaultBranch: 'main' })));
  ajuste(dir, 'rama develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
  const wt = h.nativeWorktree(dir, 'uno');
  assert.ok(!fs.existsSync(path.join(wt, '.claude', 'harness.json')), 'el worktree nace sin él');
  for (const from of [wt, path.join(wt, 'src')]) {
    const p = m.loadProject(from);
    assert.deepEqual(p.errors, []);
    assert.equal(p.kind, 'repo');
    assert.equal(p.root, wt, 'la raíz es la del worktree, no la del principal');
    assert.equal(p.file, path.join(wt, '.claude', 'harness.json'));
    assert.deepEqual(p.workspaces.map((w) => [w.name, w.dir, w.repo, w.adoptable]), [['api', wt, wt, true]]);
    assert.equal(p.workspaces[0].defaultBranch, 'develop', 'con los ajustes del almacén del repo');
    assert.equal(m.harnessDir(p), path.join(wt, '.tmp', 'harness'));
  }
  const r = m.read(path.join(wt, '.claude', 'harness.json'));
  assert.equal(r.source, path.join(dir, '.claude', 'harness.json'), 'lo que se leyó es el del principal');
  assert.equal(r.data.name, 'api');
  assert.equal(h.git(wt, 'status', '--porcelain'), '', 'nada copiado: git no ve nada');
  // Uno que el worktree sí tiene manda sobre el del principal.
  h.write(wt, '.claude/harness.json', h.repoManifest('propio'));
  assert.equal(m.loadProject(wt).name, 'propio');
});

test('en el worktree de una carpeta, la composición y el repo que no versionan su manifiesto se leen de sus checkouts principales', () => {
  const root = h.tmp('carpeta-sin-versionar');
  h.repo(path.join(root, 'api'), { '.gitignore': '.tmp/\n', 'src/a.ts': 'a\n' });
  h.write(root, 'api/.claude/harness.json', h.repoManifest('api', h.workspace({ name: 'api' })));
  h.repo(path.join(root, 'client'), { '.claude/harness.json': h.repoManifest('client', h.workspace({ name: 'client' })) });
  h.repo(root, { '.gitignore': '/api/\n/client/\n/.tmp/\n/.claude/worktrees/\n' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }, { path: 'client' }] }));
  const wt = h.nativeWorktree(root, 'f');
  // El repo traído adentro, como lo deja worktree-carpeta.js materialize.
  h.git(path.join(root, 'api'), 'worktree', 'add', '-q', '-b', 'feature/f', path.join(wt, 'api'));
  for (const from of [wt, path.join(wt, 'api'), path.join(wt, 'api', 'src')]) {
    const p = m.loadProject(from);
    assert.deepEqual(p.errors, []);
    assert.equal(p.kind, 'folder', from);
    assert.equal(p.root, wt);
    assert.equal(p.file, path.join(wt, '.claude', 'harness.json'));
    assert.deepEqual(p.workspaces.map((w) => [w.name, w.repo, w.adoptable]), [
      ['api', path.join(wt, 'api'), true],
      ['client', path.join(wt, 'client'), false],
    ]);
    assert.equal(p.workspaces[0].manifest, path.join(wt, 'api', '.claude', 'harness.json'));
  }
  assert.equal(h.git(path.join(wt, 'api'), 'status', '--porcelain'), '');
});

test('en una carpeta, cada repo compone con los ajustes de su propio almacén', () => {
  const root = folder();
  ajuste(path.join(root, 'client'), 'client · stack', (d) => void (d.workspaces[0].stack = 'angular'));
  const p = m.loadProject(root);
  assert.deepEqual(p.errors, []);
  assert.equal(p.workspaces.find((w) => w.name === 'client').stack, 'angular');
  assert.equal(p.workspaces.find((w) => w.name === 'api').stack, undefined);
  assert.deepEqual(p.ajustes.map((a) => a.file), [path.join(root, 'client', '.claude', 'harness.json')]);
});

// 9ad32965 (renova365): un merge dejó el harness.json con marcas de conflicto, el proyecto quedó
// invalid y prompt-context anunció «ninguna etapa corre hasta arreglarla».
test('un manifiesto con marcas de conflicto se lee de HEAD: el proyecto no queda invalid y se dice', () => {
  const dir = h.tmp('conflicto');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api', h.workspace({ defaultBranch: 'main' })), 'src/a.ts': 'a\n' });
  ajuste(dir, 'rama develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
  const file = path.join(dir, '.claude', 'harness.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"defaultBranch": "main"', '<<<<<<< HEAD\n"defaultBranch": "main"\n=======\n"defaultBranch": "qa"\n>>>>>>> develop'));
  const p = m.loadProject(dir);
  assert.equal(p.kind, 'repo');
  assert.deepEqual(p.errors, []);
  assert.equal(p.workspaces[0].defaultBranch, 'develop', 'los ajustes van encima de la versión de HEAD');
  assert.equal(p.fromHead.length, 1);
  assert.match(p.fromHead[0], /harness\.json: JSON ilegible/);
  assert.match(h.run('lib/manifest.js', ['show'], { cwd: dir }).stdout, /^versión de HEAD: .*JSON ilegible/m);
  // Sin un HEAD que lo traiga, el error de siempre.
  const suelto = h.tmp('conflicto-suelto');
  h.write(suelto, '.claude/harness.json', '<<<<<<< HEAD\n{}\n');
  const ps = m.loadProject(suelto);
  assert.equal(ps.kind, 'invalid');
  assert.match(ps.errors[0], /JSON ilegible/);
});

// 2026-12-14: un archivo que parsea pero no valida (una edición a mano, un merge que dejó algo raro)
// apagaba el arnés igual que uno ilegible, aunque HEAD trajera uno válido.
test('un manifiesto que parsea pero no valida se lee de HEAD si HEAD valida; si tampoco, o sin HEAD, queda como estaba', () => {
  const dir = h.tmp('no-valida');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api', h.workspace({ defaultBranch: 'main' })), 'src/a.ts': 'a\n' });
  ajuste(dir, 'rama develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
  const file = path.join(dir, '.claude', 'harness.json');
  const roto = JSON.parse(fs.readFileSync(file, 'utf8'));
  roto.workspaces[0].riskPaths = 'src/auth/**';
  fs.writeFileSync(file, h.manifestJson(roto));
  const p = m.loadProject(dir);
  assert.equal(p.kind, 'repo');
  assert.deepEqual(p.errors, []);
  assert.equal(p.workspaces[0].defaultBranch, 'develop', 'los ajustes van encima de la versión de HEAD');
  assert.equal(p.fromHead.length, 1);
  assert.match(p.fromHead[0], /harness\.json: no valida \(workspaces\[0\]\.riskPaths: debe ser array\); se usa la versión de HEAD$/);
  // HEAD tampoco valida: el archivo del árbol con sus errores, para que un ajuste pueda arreglarlo.
  h.commitAll(dir, 'roto');
  const otro = JSON.parse(fs.readFileSync(file, 'utf8'));
  otro.workspaces[0].forbidden = 'npm run lint';
  fs.writeFileSync(file, h.manifestJson(otro));
  const q = m.loadProject(dir);
  assert.equal(q.kind, 'invalid');
  assert.deepEqual(q.fromHead, []);
  assert.ok(q.errors.some((e) => /forbidden/.test(e)), q.errors.join('\n'));
  // Sin versionar (el que init acaba de crear): como estaba.
  const suelto = h.tmp('no-valida-suelto');
  h.repo(suelto, { 'src/a.ts': 'a\n' });
  h.write(suelto, '.claude/harness.json', h.manifestJson(roto));
  const s = m.loadProject(suelto);
  assert.equal(s.kind, 'invalid');
  assert.match(s.errors[0], /riskPaths: debe ser array/);
});

test('el camino normal de read no lanza git: con el manifiesto válido, sin ajustes ni con ajustes', () => {
  const dir = h.tmp('sin-git');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n' });
  const exec = require('../scripts/lib/exec.js');
  const original = exec.git;
  let calls = 0;
  exec.git = (...args) => {
    calls++;
    return original(...args);
  };
  try {
    m.loadProject(dir);
    ajuste(dir, 'rama develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
    calls = 0;
    assert.equal(m.loadProject(dir).workspaces[0].defaultBranch, 'develop');
    assert.equal(calls, 0);
  } finally {
    exec.git = original;
  }
});

test('un ajuste que rompe el schema se salta entero y se informa; los demás se aplican', () => {
  const dir = h.tmp('ajuste-malo');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n' });
  ajuste(dir, 'rama develop', (d) => void (d.workspaces[0].defaultBranch = 'develop'));
  ajuste(dir, 'sin comandos', (d) => {
    d.workspaces[0].stack = 'x';
    delete d.workspaces[0].commands;
  });
  const p = m.loadProject(dir);
  assert.deepEqual(p.errors, []);
  assert.equal(p.workspaces[0].defaultBranch, 'develop');
  assert.equal(p.workspaces[0].stack, undefined, 'del ajuste malo no entra nada');
  assert.deepEqual(p.ajustes.map((a) => a.detalle), ['rama develop']);
  assert.equal(p.skipped.length, 1);
  assert.match(p.skipped[0], /sin comandos: se salta, con él la configuración no valida \(workspaces\[0\]: falta "commands"\)/);
  const show = h.run('lib/manifest.js', ['show'], { cwd: dir });
  assert.match(show.stdout, /^se saltó: .*sin comandos/m);
});

test('manifest.js show: la efectiva y, aparte, los ajustes que la componen; show <archivo> imprime el manifiesto efectivo', () => {
  const dir = h.tmp('show-ajustes');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api', h.workspace({ stack: 'nest' })), 'src/a.ts': 'a\n' });
  ajuste(dir, 'api · stack: nest → nestjs', (d) => void (d.workspaces[0].stack = 'nestjs'), { fecha: '2026-12-14T10:00:00.000Z' });
  ajuste(dir, 'puerto local', (d) => void (d.workspaces[0].riskPaths = ['src/x/**']), { fecha: '2026-12-14T11:00:00.000Z', local: true });
  const r = h.run('lib/manifest.js', ['show'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ {2}api +\. +nestjs$/m, 'la efectiva');
  assert.match(r.stdout, /^ajustes guardados en esta máquina, encima del archivo de la rama \(2\):$/m);
  assert.match(r.stdout, /^ {2}\.claude\/harness\.json · 2026-12-14 · api · stack: nest → nestjs$/m);
  assert.match(r.stdout, /^ {2}\.claude\/harness\.json · 2026-12-14 · puerto local · solo esta máquina$/m);
  const one = h.run('lib/manifest.js', ['show', path.join(dir, '.claude', 'harness.json')], { cwd: dir });
  assert.equal(one.status, 0, one.stderr);
  // stdout es solo el JSON, para pasarlo por un pipe a un parser; las líneas de los ajustes van a stderr.
  const json = JSON.parse(one.stdout);
  assert.equal(json.workspaces[0].stack, 'nestjs');
  assert.deepEqual(json.workspaces[0].riskPaths, ['src/x/**']);
  assert.match(one.stderr, /^ajustes guardados en esta máquina, encima del archivo de la rama \(2\):$/m);
  assert.doesNotMatch(one.stdout, /ajustes guardados/);
  // También la línea de la versión de HEAD, con el archivo en conflicto.
  const file = path.join(dir, '.claude', 'harness.json');
  fs.writeFileSync(file, `<<<<<<< HEAD\n${fs.readFileSync(file, 'utf8')}`);
  const conflict = h.run('lib/manifest.js', ['show', file], { cwd: dir });
  assert.equal(conflict.status, 0, conflict.stderr);
  assert.equal(JSON.parse(conflict.stdout).workspaces[0].stack, 'nestjs');
  assert.match(conflict.stderr, /^versión de HEAD: .*JSON ilegible/m);
  h.git(dir, 'checkout', '--', '.claude/harness.json');
  const js = JSON.parse(h.run('lib/manifest.js', ['show', '--json'], { cwd: dir }).stdout);
  assert.deepEqual(js.ajustes.map((a) => [a.detalle, a.local]), [['api · stack: nest → nestjs', false], ['puerto local', true]]);
  // Sin ajustes, show no suma nada.
  const limpio = h.tmp('show-limpio');
  h.repo(limpio, { '.claude/harness.json': h.repoManifest('api') });
  assert.doesNotMatch(h.run('lib/manifest.js', ['show'], { cwd: limpio }).stdout, /ajustes|se saltó|HEAD/);
});
