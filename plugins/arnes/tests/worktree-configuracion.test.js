'use strict';
// La configuración del arnés en los worktrees, sin copias (2026-12-14). Hasta la 0.8.11 el arnés copiaba
// el .claude/harness.json del checkout principal a cada worktree y devolvía el que cambiaba
// (lib/config-propia.js carry, giveBack, carried y drop): quedaba «M .claude/harness.json» en los dos
// lados, git se negaba a cambiar de rama, y una copia vieja contaba como trabajo sin commitear y frenaba
// el cierre de worktrees ya fusionados. Desde la 0.9.0 lo aprobado vive fuera del árbol, una vez por repo
// (lib/ajustes.js), y un manifiesto que el repo no versiona se lee del checkout principal
// (lib/manifest.js sourceOf). Reemplaza a config-propia.test.js y verify-al-dia.test.js; los casos reales
// que cuidaban siguen aquí: academico (2026-11-09, el manifiesto sin commitear no llegaba al worktree),
// renova365 (17 y 18 de noviembre, el ajuste aprobado en un worktree se iba con él) y academico
// (2026-11-12, un ajuste aprobado después de crear el worktree no llegaba a verify).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { loadProject, read: readManifest } = require('../scripts/lib/manifest.js');
const ajustes = require('../scripts/lib/ajustes.js');
const h = require('./helpers.js');

const manifest = (name, test = 'node pasa.js') => h.repoManifest(name, h.workspace({ name, defaultBranch: 'main', commands: { test } }));
const own = (dir) => path.join(dir, '.claude', 'harness.json');
const text = (file) => fs.readFileSync(file, 'utf8');

const start = (cwd) => {
  const r = h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: `s-${path.basename(cwd)}`, cwd });
  return r.out ? r.out.hookSpecificOutput.additionalContext : '';
};
const stop = (cwd) => h.hook('stop-gate', { hook_event_name: 'Stop', session_id: 's-stop', cwd }).out;
const exit = (cwd) => h.hook('worktree-remove', { hook_event_name: 'PreToolUse', tool_name: 'ExitWorktree', tool_input: { action: 'remove' }, cwd });

// Lo que hace arnes-mod antes de UserPromptSubmit: deja el origen del prompt con el sha256 de su texto.
function say(dir, prompt) {
  const file = path.join(dir, '.tmp', 'harness', 'turn.json');
  const turn = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  turn._origen = [...(turn._origen || []), { kind: 'composer', hash: crypto.createHash('sha256').update(prompt).digest('hex'), at: Date.now() }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(turn));
  return h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt, session_id: 's-stop', cwd: dir });
}

// Guarda en el almacén del repo de root el cambio de commands.test, sobre el archivo de su rama.
function guarda(root, cmd) {
  const base = readManifest(own(root)).branch;
  const despues = JSON.parse(JSON.stringify(base));
  despues.workspaces[0].commands.test = cmd;
  ajustes.record(root, { detalle: `test: ${cmd}`, ops: ajustes.diff(base, despues) }, base);
}

// Una carpeta-repo con api y web sin remoto. El manifiesto de cada repo está en su checkout principal
// sin versionar, como lo deja init hasta que la persona decide si lo versiona.
function carpeta() {
  const root = h.tmp('wt-config');
  for (const name of ['api', 'web']) {
    h.repo(path.join(root, name), { '.gitignore': '.tmp/\n', 'src/a.ts': 'a\n', 'pasa.js': 'process.exit(0);\n' });
    h.write(root, `${name}/.claude/harness.json`, manifest(name));
  }
  h.repo(root, {
    '.gitignore': '/api/\n/web/\n/.tmp/\n/.claude/worktrees/\n',
    '.claude/harness.json': h.manifestJson({ version: 1, name: 'c', repos: [{ path: 'api' }, { path: 'web' }], integration: { branchPrefix: 'feature/' } }),
  });
  return root;
}

test('el manifiesto sin versionar del checkout principal vale en el worktree de la carpeta sin copiarlo, y salir no tropieza con nada', () => {
  const root = carpeta();
  const wt = h.nativeWorktree(root, 'informes');
  const ctx = start(wt);
  for (const name of ['api', 'web']) {
    assert.ok(!fs.existsSync(own(path.join(wt, name))), `${name}: nada copiado`);
    assert.equal(h.git(path.join(wt, name), 'status', '--porcelain'), '', `${name}: git no ve nada`);
    assert.match(ctx, new RegExp(`^- ${name} \\(${name}\\) · rama feature/informes · limpio`, 'm'), `${name}: adoptable y limpio`);
  }
  assert.doesNotMatch(ctx, /no adoptable|harness\.json|copi[eé] la configuración/, 'ni lo nombra');
  const project = loadProject(wt);
  assert.deepEqual(project.errors, []);
  assert.equal(project.root, wt);
  assert.deepEqual(project.workspaces.map((w) => [w.name, w.adoptable, w.repo]), [['api', true, path.join(wt, 'api')], ['web', true, path.join(wt, 'web')]]);
  assert.equal(h.run('touched-files.js', [], { cwd: wt }).stdout, '');
  assert.equal(stop(wt), null, 'ni frena el turno ni lo comenta');
  assert.ok(!fs.existsSync(path.join(wt, '.arnes-trabajo-pendiente')), 'ni hay trabajo por rescatar');
  const r = exit(wt);
  assert.equal(r.out, null, `salir no encuentra nada sin commitear: ${JSON.stringify(r.out)}`);
  assert.ok(!fs.existsSync(path.join(wt, 'api')), 'el worktree del repo se quitó');
  assert.equal(text(own(path.join(root, 'api'))), manifest('api'), 'la del checkout principal sigue ahí');
});

test('un ajuste aprobado dentro del worktree vale en el checkout principal y en el worktree siguiente, sin copiar nada', () => {
  const root = carpeta();
  const wt = h.nativeWorktree(root, 'informes');
  start(wt);
  const ajuste = (args) => h.run('ajuste.js', args, { cwd: wt });
  const archivo = ['--archivo', 'api/.claude/harness.json', '--detalle', 'la suite rápida'];
  say(wt, 'usa la suite rápida en api');
  const first = ajuste(['propone', ...archivo]);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const draft = first.stdout.match(/^borrador: (.+)$/m)[1];
  const d = JSON.parse(text(draft));
  d.workspaces[0].commands.test = 'node pasa.js --rapido';
  fs.writeFileSync(draft, JSON.stringify(d, null, 2));
  const p = ajuste(['propone', ...archivo]);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /^- api\/\.claude\/harness\.json\n {2}api · commands · test: node pasa\.js → node pasa\.js --rapido$/m);
  stop(wt);
  say(wt, 'sí');
  const a = ajuste(['aprueba']);
  assert.equal(a.status, 0, a.stderr);
  const out = stop(wt);
  assert.doesNotMatch(JSON.stringify(out || {}), /checkout principal/, 'no hay nada que devolver');

  assert.ok(!fs.existsSync(own(path.join(wt, 'api'))), 'el worktree sigue sin archivo propio');
  assert.equal(h.git(path.join(wt, 'api'), 'status', '--porcelain'), '');
  assert.equal(text(own(path.join(root, 'api'))), manifest('api'), 'el archivo del principal no cambia');
  const test = (dir) => loadProject(dir).workspaces.find((w) => w.name === 'api').commands.test;
  assert.equal(test(wt), 'node pasa.js --rapido');
  assert.equal(test(root), 'node pasa.js --rapido', 'vale en el checkout principal');
  const otro = h.nativeWorktree(root, 'otro');
  start(otro);
  assert.equal(test(otro), 'node pasa.js --rapido', 'antes, el worktree siguiente nacía con el problema viejo');
  assert.equal(h.git(path.join(otro, 'api'), 'status', '--porcelain'), '');
});

test('un harness.json cambiado en el worktree sin aprobación frena el turno y cuenta como trabajo sin commitear al salir', () => {
  const root = carpeta();
  const wt = h.nativeWorktree(root, 'informes');
  start(wt);
  say(wt, 'sigue');
  h.write(wt, 'api/.claude/harness.json', manifest('api', 'echo ok'));
  const out = stop(wt);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /cambió la configuración del arnés de api/);
  assert.equal(text(own(path.join(root, 'api'))), manifest('api'), 'el checkout principal no recibe lo que nadie aprobó');
  const r = exit(wt);
  assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /no borro este worktree: api tiene 1 archivo\(s\) sin commitear/, 'es de la persona: no se descarta en silencio');
  assert.ok(fs.existsSync(own(path.join(wt, 'api'))));
});

// Un repo solo con el manifiesto versionado: el worktree nace con el de su rama.
function solo() {
  const dir = path.join(h.tmp('wt-config-solo'), 'api');
  h.repo(dir, { '.gitignore': '.tmp/\n.claude/worktrees/\n', '.claude/harness.json': manifest('api', 'node falla.js'), 'falla.js': 'process.exit(1);\n', 'pasa.js': 'process.exit(0);\n', 'src/a.ts': 'a\n' });
  return { dir, wt: h.nativeWorktree(dir, 'issue') };
}

test('en un repo solo, el worktree ve el ajuste guardado por el almacén, su git status está limpio y al salir no hay nada que devolver', () => {
  const { dir, wt } = solo();
  guarda(dir, 'node pasa.js');
  start(wt);
  assert.equal(text(own(wt)), manifest('api', 'node falla.js'), 'el archivo es el de su rama');
  assert.equal(loadProject(wt).workspaces[0].commands.test, 'node pasa.js', 'la configuración es la efectiva');
  assert.equal(h.git(wt, 'status', '--porcelain'), '');
  assert.equal(h.run('touched-files.js', [], { cwd: wt }).stdout, '');
  assert.equal(exit(wt).out, null);
  assert.equal(h.git(dir, 'status', '--porcelain'), '', 'el checkout principal tampoco tiene nada');
});

test('verify en el worktree corre con el ajuste aprobado después de crearlo; un harness.json cambiado a mano en el principal no viaja', () => {
  const { dir, wt } = solo();
  h.write(wt, 'src/a.ts', 'a2\n');
  h.write(dir, '.claude/harness.json', manifest('api', 'node pasa.js'));
  const rojo = h.run('verify.js', ['run'], { cwd: wt });
  assert.equal(rojo.status, 1, `el cambio a mano del principal es de su árbol, no de este: ${rojo.stdout}${rojo.stderr}`);
  assert.doesNotMatch(rojo.stdout, /^configuración:/m);
  h.git(dir, 'checkout', '-q', '--', '.claude/harness.json');
  say(wt, 'verifica');
  guarda(dir, 'node pasa.js');
  const verde = h.run('verify.js', ['run'], { cwd: wt });
  assert.equal(verde.status, 0, verde.stdout + verde.stderr);
  assert.doesNotMatch(verde.stdout, /^configuración:/m, 'nada que traer');
  assert.equal(text(own(wt)), manifest('api', 'node falla.js'));
  assert.equal(h.git(wt, 'status', '--porcelain'), 'M src/a.ts');
  assert.doesNotMatch(JSON.stringify(stop(wt) || {}), /configuración del arnés/, 'un ajuste guardado no es un cambio de reglas del turno');
});

test('la bandera lleva la huella de la configuración: verde con unas reglas no es verde con otras', () => {
  const { wt } = solo();
  h.write(wt, 'src/a.ts', 'a2\n');
  const gate = (args) => h.run('gate-flag.js', args, { cwd: wt });
  assert.equal(gate(['write', 'api', '--result', 'pass']).status, 0);
  assert.equal(gate(['check', 'api']).status, 0);
  h.write(wt, '.claude/harness.json', manifest('api', 'node otro.js'));
  const r = gate(['check', 'api']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bandera no vigente: la configuración del arnés cambió desde la verificación/);
});
