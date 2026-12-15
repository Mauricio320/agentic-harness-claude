'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');

const BIN = h.fakeBin(h.tmp('bin-jest'), 'jest', h.FAKE_JEST);

function repo(testCmd = 'jest {specs} --runTestsByPath --verbose', files = {}, extraCommands = {}) {
  const dir = h.tmp('adopt-js');
  h.repo(dir, {
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', commands: { typecheck: ['npx tsc --noEmit'], lint: 'npx eslint {files} --max-warnings=0', test: testCmd, ...extraCommands }, specPattern: '{dir}/{name}.spec.ts' })),
    'src/a.ts': 'a\n',
    'src/a.spec.ts': 'pass|A|debe sumar\nfail|A|debe restar\n',
    ...files,
  });
  return dir;
}

// Sin marketplace instalado: la configuración de Claude Code de los tests es una carpeta vacía.
const NO_CONFIG = h.tmp('config-vacia');
const adopt = (dir, args, bin = BIN, env = {}) => h.run('adopt.js', args, { cwd: dir, env: h.withPath(bin, { CLAUDE_CONFIG_DIR: NO_CONFIG, ...env }) });

test('probe: lee el contrato estructurado de los runners de serie y de commands.testJson; falla si no hay contrato', () => {
  let r = adopt(repo('jest {specs} --runTestsByPath'), ['probe']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: ok · src\/a\.spec\.ts: 2 test\(s\) leídos con su detalle/);
  r = adopt(repo('ng test --watch=false'), ['probe']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /api: FALTA · api: no hay adaptador de resultados para ng; declara commands\.testJson/);
  r = adopt(repo('ng test --watch=false', { 'karma-json.js': 'console.log(JSON.stringify({ tests: [{ file: "src/a.spec.ts", name: "A › debe sumar", status: "pasa" }], summary: { pasa: 1, falla: 0, saltado: 0, total: 2 } }));' }, { testJson: 'node karma-json.js {specs}' }), ['probe']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /resultados: el detalle por test \(1: 1 pasan, 0 fallan, 0 saltados\) no cuadra con el resumen \(2: /);
  r = adopt(repo('ng test --watch=false', { 'karma-json.js': 'console.log(JSON.stringify({ tests: [{ file: "src/a.spec.ts", name: "A › debe sumar", status: "pasa" }], summary: { pasa: 1, falla: 0, saltado: 0, total: 1 } }));' }, { testJson: 'node karma-json.js {specs}' }), ['probe']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: ok · src\/a\.spec\.ts: 1 test\(s\) leídos con su detalle/);
});

test('baseline: con el árbol limpio captura la base y anota con fecha los rojos que ya había; no commitea', () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, 'src/a.ts'), 'tocado\n');
  let r = adopt(dir, ['baseline', 'api']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^api: no tomo la línea base: describe un commit, y estos archivos de código tienen cambios sin commitear: src\/a\.ts\. Commitéalos o guárdalos \(git stash\) y corre solo este paso con \/arnes:init --baseline$/m);
  assert.equal(adopt(dir, ['baseline', 'api', '--write']).status, 1, 'con el árbol sucio tampoco con --write');
  h.git(dir, 'checkout', '--', 'src/a.ts');
  assert.match(adopt(dir, ['baseline', 'api']).stdout, /se puede capturar la línea base \(--write\)/);
  r = adopt(dir, ['baseline', 'api', '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1 rojo\(s\) que ya estaban agregados a .*known-failures\.txt/);
  const known = fs.readFileSync(path.join(dir, 'tests', 'known-failures.txt'), 'utf8');
  assert.match(known, /^\d{4}-\d{2}-\d{2} \| src\/a\.spec\.ts \| A › debe restar\n$/);
  assert.ok(fs.existsSync(path.join(dir, 'tests', 'baseline.json')));
  assert.equal(h.git(dir, 'log', '--oneline').split('\n').length, 1, 'init no commitea');
  const check = h.run('test-baseline.js', ['check', 'api', 'src/a.spec.ts'], { cwd: dir, env: h.withPath(BIN) });
  assert.equal(check.status, 0, 'el rojo anotado ya no pone el gate en rojo');
  r = adopt(dir, ['baseline', 'api', '--write']);
  assert.doesNotMatch(r.stdout, /rojo\(s\) que ya estaban/, 'una segunda captura no duplica las fallas conocidas');
});

test('hooks: lista y quita los hooks del arnés anterior, y deja los demás', () => {
  const settings = h.manifestJson({
    model: 'opus',
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node', args: ['.claude/hooks/git-guard.js'] }, { type: 'command', command: 'echo ok' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node .claude/hooks/stop.js' }] }],
    },
  });
  const dir = repo(undefined, { '.claude/settings.json': settings });
  let r = adopt(dir, ['hooks']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /corren el arnés anterior: \.claude\/hooks\/git-guard\.js en PreToolUse, \.claude\/hooks\/stop\.js en Stop/);
  r = adopt(dir, ['hooks', '--remove']);
  assert.equal(r.status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
  assert.deepEqual(s, { model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] }] } });
  assert.match(adopt(dir, ['hooks']).stdout, /ningún \.claude\/settings\.json corre scripts de \.claude\/hooks\//);
});

test('permissions: el bloque recomendado con los comandos del manifiesto, en settings.local.json, sin duplicar', () => {
  const dir = repo(undefined, { '.gitignore': '.claude/settings.local.json\n' });
  let r = adopt(dir, ['permissions']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /faltan \d+ regla\(s\) en .*settings\.local\.json/);
  r = adopt(dir, ['permissions', '--write']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /no está ignorado/);
  const p = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8')).permissions;
  const plugin = path.resolve(__dirname, '..').replace(/\\/g, '/');
  for (const rule of [`Bash(node "${plugin}/*)`, `PowerShell(node "${plugin}/*)`, 'Bash(git diff *)', 'Bash(npx tsc --noEmit *)', 'Bash(jest *)', 'PowerShell(jest *)', 'Bash(npx eslint *)', 'Bash(glab issue view *)']) {
    assert.ok(p.allow.includes(rule), rule);
  }
  assert.deepEqual(p.ask, ['Bash(npx eslint *--fix*)', 'PowerShell(npx eslint *--fix*)']);
  assert.match(adopt(dir, ['permissions', '--write']).stdout, /ya tiene los permisos recomendados/);
});

test('claude-md: en una carpeta multi-repo escribe el borrador de composición, y a uno existente le agrega su sección sin reescribir lo demás', () => {
  const root = h.tmp('adopt-folder');
  fs.renameSync(repo(), path.join(root, 'api'));
  h.repo(path.join(root, 'legacy'), { 'composer.json': '{}' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'academico', repos: [{ path: 'api', contract: { provides: ['src/**/dto/**'] } }, { path: 'legacy' }], integration: { branchPrefix: 'feature/' } }));
  let r = adopt(root, ['claude-md']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /falta .*CLAUDE\.md; el borrador:/);
  assert.equal(adopt(root, ['claude-md', '--write']).status, 0);
  const md = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.match(md, /^# academico\n/);
  assert.match(md, /- `api` \(api, stack sin declarar\): typecheck `npx tsc --noEmit`, tests `jest \{specs\} --runTestsByPath --verbose`\. provee src\/\*\*\/dto\/\*\*\. Sus reglas, en `api\/CLAUDE\.md`\./);
  assert.match(md, /- `legacy`: sin manifiesto propio todavía/);
  assert.match(md, /prefijo `feature\/`/);
  assert.match(md, /Verde significa que cumple convenciones y compila\/testea; nunca que sea correcto en el negocio\./);
  assert.ok(md.split('\n').length <= 200);
  assert.match(adopt(root, ['claude-md', '--write']).stdout, /ya tiene la sección del arnés; init no la reescribe/);
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# mío\n\nReglas de la carpeta.');
  r = adopt(root, ['claude-md']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /le falta la sección del arnés, que va al final:\n\n## Arnés\n/);
  assert.equal(adopt(root, ['claude-md', '--write']).status, 0);
  const mine = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.ok(mine.startsWith('# mío\n\nReglas de la carpeta.\n\n## Arnés\n'), 'lo de la persona queda como estaba y la sección va al final');
  assert.equal(mine.match(/^## Arnés$/gm).length, 1);
  assert.match(adopt(root, ['claude-md', '--write']).stdout, /ya tiene la sección del arnés/);
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), mine, 'una segunda vez no la repite');
  const long = `# largo\n${'- regla\n'.repeat(250)}`;
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), long);
  assert.equal(adopt(root, ['claude-md', '--write']).status, 0, 'un CLAUDE.md largo también la recibe');
  const after = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.ok(after.startsWith(long) && after.split('\n').length > 260, 'al final, con lo demás intacto');
  assert.equal(after.match(/^## Arnés$/gm).length, 1);
  assert.match(adopt(repo(), ['claude-md']).stdout, /no es una carpeta multi-repo/);
});

test('usos inválidos → 2', () => {
  const dir = repo();
  for (const args of [[], ['otra'], ['baseline'], ['probe', 'x'], ['hooks', '--write'], ['probe', '--remove'], ['probe', '--write'], ['permissions', '--ws', 'api'], ['all', 'x'], ['all', '--remove'], ['switch', '.']]) {
    assert.equal(adopt(dir, args).status, 2, args.join(' '));
  }
  assert.equal(adopt(h.tmp('sin'), ['probe']).status, 2, 'sin manifiesto');
});

test('complete: muestra campo por campo lo que le falta a un manifiesto existente y agrega solo eso', () => {
  const root = h.tmp('adopt-complete');
  const pkg = (deps, scripts = {}) => JSON.stringify({ scripts, devDependencies: { typescript: '5', jest: '30', ...deps } });
  const api = path.join(root, 'api');
  h.repo(api, {
    'package.json': pkg({ '@nestjs/core': '11', prisma: '6' }, { 'acl:sync': 'node sync.js', build: 'nest build' }),
    'tsconfig.json': '{}',
    'src/talleres/dto/crear.dto.ts': 'x\n',
    'src/talleres/talleres.controller.ts': 'x\n',
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', riskPaths: ['src/auth/**'], forbidden: ['npm run acl:sync'] })),
  });
  const front = path.join(root, 'front');
  h.repo(front, {
    'package.json': pkg({ next: '16', react: '19' }),
    'tsconfig.json': '{}',
    'src/types/taller.ts': 'x\n',
    'src/auth/sesion.ts': 'x\n',
    '.claude/harness.json': h.repoManifest('front', h.workspace({ name: 'front', conventions: [{ id: 'propia', pattern: 'x', message: 'm' }] })),
  });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }, { path: 'front' }], integration: { branchPrefix: 'feature/' } }));

  let r = adopt(root, ['complete']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^falta  api\/\.claude\/harness\.json · api · conventions: 4 convención\(es\): sin-comentarios, sin-any, sin-console, sin-todo$/m);
  assert.match(r.stdout, /^falta  api\/\.claude\/harness\.json · api · forbidden: \["prisma migrate dev",.*"prisma db execute"\]$/m);
  assert.doesNotMatch(r.stdout, /forbidden: .*npm run acl:sync/, 'lo que ya está no se propone');
  assert.match(r.stdout, /^falta  api\/\.claude\/harness\.json · api · afterBuild: \{"commands":\["npm run build","npm run acl:sync"\],"onlyIfLocalDb":\{"env":"DATABASE_URL",/m, 'con un script de sync, el bloque afterBuild');
  assert.match(r.stdout, /^falta  \.claude\/harness\.json · api · contract: \{"provides":\["src\/talleres\/dto\/\*\*"\]\}$/m);
  assert.match(r.stdout, /^falta  \.claude\/harness\.json · front · contract: \{"consumes":\["src\/types\/\*\*"\]\}$/m);
  assert.doesNotMatch(r.stdout, /front · conventions/, 'un workspace con conventions propias no recibe las del borrador');
  assert.match(r.stdout, /^falta  front\/\.claude\/harness\.json · front · riskPaths: \["src\/auth\/\*\*"\]$/m);
  assert.doesNotMatch(r.stdout, /api · riskPaths/, 'las riskPaths declaradas no se completan');

  // Desde la 0.9.0 (2026-12-14) un manifiesto versionado no se reescribe: lo que falta se guarda fuera
  // del árbol (lib/ajustes.js), como un ajuste aprobado, y git no ve nada. En 57995e1b, 9ad32965 y
  // c97beca0 el harness.json modificado terminó con la persona corriendo git.
  const { read } = require('../scripts/lib/manifest.js');
  const apiFile = path.join(api, '.claude/harness.json');
  const apiBefore = fs.readFileSync(apiFile, 'utf8');
  // 2026-12-14: guardar fuera del árbol es un cambio de reglas que el Stop no ve: solo con init en curso.
  r = adopt(root, ['complete', '--only', 'forbidden', '--write']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^no guardé api\/\.claude\/harness\.json: completar una configuración versionada es un cambio de reglas, y fuera de \/arnes:init se propone con ajuste\.js propone$/m);
  assert.doesNotMatch(r.stdout, /^agregado/m);
  assert.deepEqual(require('../scripts/lib/ajustes.js').load(api).ajustes, [], 'nada guardado');
  assert.equal(h.run('lib/timeline.js', ['start', 'init'], { cwd: root }).status, 0);
  r = adopt(root, ['complete', '--only', 'forbidden', '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(apiFile, 'utf8'), apiBefore, 'el archivo versionado no cambia');
  assert.equal(h.git(api, 'status', '--porcelain'), '');
  const ws = read(apiFile).data.workspaces[0];
  assert.deepEqual(ws.forbidden.slice(0, 2), ['npm run acl:sync', 'prisma migrate dev']);
  assert.deepEqual(ws.riskPaths, ['src/auth/**']);
  assert.equal(ws.conventions, undefined, '--only limita a ese campo');

  const frontFile = path.join(front, '.claude/harness.json');
  const frontBefore = fs.readFileSync(frontFile, 'utf8');
  r = adopt(root, ['complete', '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // La composición de la carpeta no está versionada (la carpeta no es un repo): esa sí se escribe.
  const comp = JSON.parse(fs.readFileSync(path.join(root, '.claude/harness.json'), 'utf8'));
  assert.deepEqual(comp.repos[1], { path: 'front', contract: { consumes: ['src/types/**'] } });
  assert.deepEqual(read(frontFile).data.workspaces[0].riskPaths, ['src/auth/**']);
  assert.equal(fs.readFileSync(frontFile, 'utf8'), frontBefore);
  assert.equal(h.git(front, 'status', '--porcelain'), '');
  assert.deepEqual(comp.integration, { branchPrefix: 'feature/' });
  assert.match(adopt(root, ['complete']).stdout, /nada que completar/);
  assert.equal(adopt(root, ['complete', '--only', 'otro']).status, 2);
});

test('complete --write: un manifiesto que init acaba de crear, todavía sin versionar, se completa en el archivo', () => {
  const dir = h.tmp('adopt-complete-nuevo');
  h.repo(dir, { 'package.json': JSON.stringify({ devDependencies: { typescript: '5', jest: '30' } }), 'tsconfig.json': '{}', 'src/auth/sesion.ts': 'x\n' });
  h.write(dir, '.claude/harness.json', h.repoManifest('api', h.workspace({ name: 'api', conventions: [{ id: 'propia', pattern: 'x', message: 'm' }] })));
  const r = adopt(dir, ['complete', '--only', 'riskPaths', '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.claude/harness.json'), 'utf8')).workspaces[0].riskPaths, ['src/auth/**']);
  assert.equal(require('../scripts/lib/ajustes.js').load(dir).ajustes.length, 0, 'nada fuera del árbol');
});

// commands.relatedSpecs (2026-12-15, H24): un manifiesto de antes, con el test de jest que propone init,
// recibe el comando de los specs relacionados; uno con otro runner, no.
test('complete: propone commands.relatedSpecs a un workspace con el jest de init que no lo tiene', () => {
  const dir = h.tmp('adopt-complete-rel');
  h.repo(dir, { 'package.json': JSON.stringify({ devDependencies: { typescript: '5', jest: '30' } }), 'tsconfig.json': '{}', 'src/a.ts': 'x\n' });
  const conventions = [{ id: 'propia', pattern: 'x', message: 'm' }];
  const manifest = (test) => h.repoManifest('api', h.workspace({ name: 'api', commands: { typecheck: ['npx tsc --noEmit'], test }, conventions, riskPaths: ['src/x/**'] }));
  h.write(dir, '.claude/harness.json', manifest('npx jest {specs} --runTestsByPath'));
  let r = adopt(dir, ['complete']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^falta  \.claude\/harness\.json · api · relatedSpecs: "npx jest --findRelatedTests \{files\} --listTests"$/m);
  r = adopt(dir, ['complete', '--only', 'relatedSpecs', '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const { commands } = JSON.parse(fs.readFileSync(path.join(dir, '.claude/harness.json'), 'utf8')).workspaces[0];
  assert.deepEqual(commands, { typecheck: ['npx tsc --noEmit'], test: 'npx jest {specs} --runTestsByPath', relatedSpecs: 'npx jest --findRelatedTests {files} --listTests' });
  assert.match(adopt(dir, ['complete', '--only', 'relatedSpecs']).stdout, /nada que completar/);
  h.write(dir, '.claude/harness.json', manifest('node --test {specs}'));
  assert.doesNotMatch(adopt(dir, ['complete']).stdout, /· relatedSpecs:/, 'otro runner: no se le propone el de jest');
});

// Desde la 0.9.0 un ajuste aprobado vive fuera del árbol (lib/ajustes.js): complete mira la
// configuración efectiva, y lo que un ajuste guardado ya trae no le falta.
test('complete: lo que un ajuste guardado ya trae no se propone', () => {
  const ajustes = require('../scripts/lib/ajustes.js');
  const root = h.tmp('adopt-complete-ajuste');
  const front = path.join(root, 'front');
  h.repo(front, {
    'package.json': JSON.stringify({ devDependencies: { typescript: '5', jest: '30', next: '16', react: '19' } }),
    'tsconfig.json': '{}',
    'src/types/taller.ts': 'x\n',
    'src/auth/sesion.ts': 'x\n',
    '.claude/harness.json': h.repoManifest('front', h.workspace({ name: 'front', conventions: [{ id: 'propia', pattern: 'x', message: 'm' }] })),
  });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'front' }] }));
  assert.match(adopt(root, ['complete']).stdout, /front · riskPaths: .*\n.*front · contract:|front · contract: .*\n.*front · riskPaths:/, 'sin ajustes, faltan los dos');
  const guarda = (dir, change) => {
    const base = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'harness.json'), 'utf8'));
    const despues = JSON.parse(JSON.stringify(base));
    change(despues);
    ajustes.record(dir, { detalle: 'aprobado', ops: ajustes.diff(base, despues) }, base);
  };
  guarda(front, (d) => void (d.workspaces[0].riskPaths = ['src/auth/**']));
  guarda(root, (d) => void (d.repos[0].contract = { consumes: ['src/types/**'] }));
  const r = adopt(root, ['complete']);
  assert.doesNotMatch(r.stdout, /front · riskPaths/);
  assert.doesNotMatch(r.stdout, /front · contract/);
});

test('folder-settings: el settings.json del repo de carpeta fija el marketplace a un ref y habilita arnes y arnes-mod, sin arnes-ui y sin tocar lo demás', () => {
  const root = h.tmp('adopt-settings');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api') });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }] }));
  h.write(root, '.claude/settings.json', JSON.stringify({ model: 'opus', enabledPlugins: { 'otro@x': true } }));
  const url = 'https://gitlab.com/g/agentic-harness.git';
  assert.equal(adopt(root, ['folder-settings']).status, 2, 'sin --marketplace y sin marketplace instalado');
  assert.equal(adopt(root, ['folder-settings', '--marketplace', 'https://oauth2:tok@gitlab.com/g/a.git', '--ref', 'v0.6.0']).status, 2, 'nunca una url con token');
  let r = adopt(root, ['folder-settings', '--marketplace', url, '--ref', 'v0.6.0']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /falta  extraKnownMarketplaces\.agentic-harness: \{"source":\{"source":"git","url":"https:\/\/gitlab\.com\/g\/agentic-harness\.git","ref":"v0\.6\.0"\}\}/);
  assert.equal(adopt(root, ['folder-settings', '--marketplace', url, '--ref', 'v0.6.0', '--write']).status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.equal(s.model, 'opus');
  assert.deepEqual(s.enabledPlugins, { 'otro@x': true, 'arnes@agentic-harness': true, 'arnes-mod@agentic-harness': true });
  r = adopt(root, ['folder-settings', '--marketplace', url, '--ref', 'main']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /ya está fijado a .*v0\.6\.0.*; no lo cambio/);
});

test('folder-settings no vuelve a encender un plugin que el proyecto dejó en false', () => {
  const root = h.tmp('adopt-apagado');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api') });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }] }));
  const url = 'https://gitlab.com/g/agentic-harness.git';
  h.write(root, '.claude/settings.json', JSON.stringify({ extraKnownMarketplaces: { 'agentic-harness': { source: { source: 'git', url, ref: 'main' } } }, enabledPlugins: { 'arnes@agentic-harness': true, 'arnes-ui@agentic-harness': false, 'arnes-mod@agentic-harness': false } }));
  const before = fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8');
  const r = adopt(root, ['folder-settings', '--marketplace', url, '--write']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ya tiene el marketplace y los plugins/);
  assert.equal(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'), before);
});

test('folder-settings sin --ref fija el marketplace a main', () => {
  const root = h.tmp('adopt-main');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api') });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }] }));
  const r = adopt(root, ['folder-settings', '--marketplace', 'https://gitlab.com/g/agentic-harness.git', '--write']);
  assert.equal(r.status, 0, r.stderr);
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(s.extraKnownMarketplaces['agentic-harness'].source, { source: 'git', url: 'https://gitlab.com/g/agentic-harness.git', ref: 'main' });
});

test('folder-settings sin --marketplace toma la url del marketplace instalado, sin credenciales, y fija main aunque el instalado esté en otra rama', () => {
  const root = h.tmp('adopt-instalado');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api') });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }] }));
  const config = h.tmp('config');
  h.write(config, 'plugins/known_marketplaces.json', JSON.stringify({ 'agentic-harness': { source: { source: 'git', url: 'https://oauth2:tok@gitlab.com/g/agentic-harness.git', ref: 'v0.6.4' } } }));
  const r = adopt(root, ['folder-settings', '--write'], BIN, { CLAUDE_CONFIG_DIR: config });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /marketplace del plugin instalado: https:\/\/gitlab\.com\/g\/agentic-harness\.git en v0\.6\.4/);
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(s.extraKnownMarketplaces['agentic-harness'].source, { source: 'git', url: 'https://gitlab.com/g/agentic-harness.git', ref: 'main' });
});

test('baseref: avisa de un settings versionado que fija worktree.baseRef en head y lo quita sin tocar lo demás', () => {
  const dir = repo(undefined, { '.claude/settings.json': h.manifestJson({ model: 'opus', worktree: { baseRef: 'head' } }) });
  let r = adopt(dir, ['baseref']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /settings\.json: fija worktree\.baseRef "head": un worktree nativo nacería del HEAD de quien lo abre/);
  r = adopt(dir, ['baseref', '--remove']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8')), { model: 'opus' });
  assert.match(adopt(dir, ['baseref']).stdout, /ningún \.claude\/settings\.json fija worktree\.baseRef en head/);
  assert.equal(adopt(dir, ['baseref', '--write']).status, 2);
});

test('all: la pasada de init hace todo lo que puede sin preguntar, dice lo que no pudo y no pisa lo que existe', () => {
  const root = h.tmp('adopt-all');
  const ws = (name) => h.workspace({ name, commands: { typecheck: ['npx tsc --noEmit'], test: 'jest {specs} --runTestsByPath' }, specPattern: '{dir}/{name}.spec.ts' });
  h.repo(path.join(root, 'api'), {
    '.gitignore': '.env\n',
    '.claude/harness.json': h.repoManifest('api', ws('api')),
    '.claude/settings.json': h.manifestJson({ worktree: { baseRef: 'head' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node .claude/hooks/stop.js' }] }] } }),
    'src/a.ts': 'a\n',
    'src/a.spec.ts': 'pass|A|debe sumar\nfail|A|debe restar\n',
  });
  h.write(root, 'api/.env', 'PORT=3000\n');
  h.repo(path.join(root, 'web'), { '.claude/harness.json': h.repoManifest('web', ws('web')), 'src/b.ts': 'b\n', 'src/b.spec.ts': 'pass|B|pinta\n' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }, { path: 'web' }], integration: { branchPrefix: 'feature/', sameBranchAcrossWorkspaces: true } }));
  h.write(root, 'CLAUDE.md', '# carpeta\n\nLo mío.\n');
  fs.appendFileSync(path.join(root, 'api/src/a.ts'), 'a medias\n');
  const config = h.tmp('config-all');
  h.write(config, 'plugins/known_marketplaces.json', JSON.stringify({ 'agentic-harness': { source: { source: 'git', url: 'https://gitlab.com/g/agentic-harness.git', ref: 'probadores' } } }));
  const run = () => adopt(root, ['all', '--write'], BIN, { CLAUDE_CONFIG_DIR: config });

  let r = run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /== lo que le falta a cada configuración[\s\S]*== hooks del arnés anterior[\s\S]*== worktree\.baseRef[\s\S]*== permisos[\s\S]*== \.worktreeinclude[\s\S]*== CLAUDE\.md de la carpeta[\s\S]*== settings\.json de la carpeta[\s\S]*== línea base de api[\s\S]*== línea base de web/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'api/.claude/settings.json'), 'utf8')), {}, 'sin el hook viejo ni baseRef');
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.local.json'), 'utf8')).permissions.allow.includes('Bash(jest *)'));
  assert.match(fs.readFileSync(path.join(root, 'api/.worktreeinclude'), 'utf8'), /^\.env$/m);
  assert.ok(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').startsWith('# carpeta\n\nLo mío.\n\n## Arnés\n'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8')).extraKnownMarketplaces['agentic-harness'].source.ref, 'main', 'una rama que ya no existe no pasa a la carpeta');
  assert.match(r.stdout, /^api: no tomo la línea base: .*src\/a\.ts.*\/arnes:init --baseline$/m);
  assert.ok(!fs.existsSync(path.join(root, 'api/tests/baseline.json')), 'con código sin commitear no hay base');
  assert.ok(fs.existsSync(path.join(root, 'web/tests/baseline.json')), 'el repo limpio sí la tiene: un paso que no avanza no frena a los demás');
  assert.equal(h.git(path.join(root, 'api'), 'log', '--oneline').split('\n').length, 1, 'init no commitea');

  h.git(path.join(root, 'api'), 'checkout', '--', 'src/a.ts');
  const web = fs.readFileSync(path.join(root, 'web/tests/baseline.json'), 'utf8');
  r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(root, 'api/tests/baseline.json')));
  assert.match(fs.readFileSync(path.join(root, 'api/tests/known-failures.txt'), 'utf8'), /\| src\/a\.spec\.ts \| A › debe restar$/m);
  assert.match(r.stdout, /^web: ya tiene línea base en web\/tests\/baseline\.json; init no la pisa/m);
  assert.equal(fs.readFileSync(path.join(root, 'web/tests/baseline.json'), 'utf8'), web);
  assert.equal(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').match(/^## Arnés$/gm).length, 1);
});
