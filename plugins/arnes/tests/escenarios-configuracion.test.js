'use strict';
// Las paradas reales de la configuración, repetidas de punta a punta en repos de juguete (aceptación de la
// etapa 1 de docs/CAMBIOS-AUDITORIA-0.8.11.md, 2026-12-14). Hasta la 0.8.11 un ajuste aprobado reescribía
// el .claude/harness.json versionado, git se negaba a cambiar de rama, traer o mezclar, el guard negaba lo
// que la sesión intentaba para salir, y la persona terminaba corriendo git a mano. Cada escenario reproduce
// una de esas paradas con los hooks y los scripts reales, y afirma que termina sin la persona: ningún
// comando necesario queda negado, ningún mensaje le pide git, y git status no muestra el harness.json salvo
// donde git mismo lo puso (un conflicto). Los repos usan core.autocrlf=true, como el de la persona, y el
// manifiesto llega al árbol con CRLF.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { loadProject, read: readManifest } = require('../scripts/lib/manifest.js');
const ajustes = require('../scripts/lib/ajustes.js');
const h = require('./helpers.js');

const MANIFEST = '.claude/harness.json';
const own = (dir) => path.join(dir, '.claude', 'harness.json');
const posix = (p) => p.split(path.sep).join('/');

// git como lo corre la persona: con la configuración del repo (autocrlf=true), sin la de los helpers.
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.quotePath=false', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}${r.stdout}`);
  return r.stdout.trim();
}
const status = (dir) => git(dir, 'status', '--porcelain');

// Lo que no puede decirle ningún texto del arnés: que la persona corra git o decida en su terminal.
const PIDE_GIT = /la persona (corre|commitea|ejecuta|decide)|en su terminal|p[ií]dele .*git|commitees|haz (un )?stash/i;

// glab falso, como en ciclo.test.js: el estado del MR sale de GLAB_STATE.
const GLAB = "if (process.argv[2] === 'mr' && process.argv[3] === 'view') { console.log(JSON.stringify({ iid: Number(process.argv[4]), state: process.env.GLAB_STATE || 'opened' })); process.exit(0); }\nprocess.exit(1);\n";
const BIN = h.fakeBin(h.tmp('bin-escenarios'), 'glab', GLAB);
const merged = h.withPath(BIN, { GLAB_STATE: 'merged' });

// ---------- hooks y scripts ----------

const hookOut = (r) => r.out || null;
const start = (cwd) => {
  const r = h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: `s-${path.basename(cwd)}`, cwd });
  return r.out ? r.out.hookSpecificOutput.additionalContext : '';
};
const stop = (cwd) => hookOut(h.hook('stop-gate', { hook_event_name: 'Stop', session_id: `s-${path.basename(cwd)}`, cwd }));
const guard = (cwd, command) => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd });
const why = (r) => (r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.permissionDecision === 'deny' ? r.out.hookSpecificOutput.permissionDecisionReason : '');
// Un comando que la sesión necesita: el guard lo deja pasar, y corre.
function passes(cwd, command) {
  const no = why(guard(cwd, command));
  assert.equal(no, '', `el guard negó ${command}`);
}
function runs(cwd, ...args) {
  passes(cwd, `git ${args.join(' ')}`);
  return git(cwd, ...args);
}
const script = (cwd, name, args, env) => h.run(name, args, { cwd, env });

// Lo que hace arnes-mod antes de UserPromptSubmit: deja el origen del prompt con el sha256 de su texto.
function say(cwd, prompt) {
  const file = path.join(cwd, '.tmp', 'harness', 'turn.json');
  const turn = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  turn._origen = [...(turn._origen || []), { kind: 'composer', hash: crypto.createHash('sha256').update(prompt).digest('hex'), at: Date.now() }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(turn));
  return h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt, session_id: `s-${path.basename(cwd)}`, cwd });
}

// El flujo real de un ajuste: el modelo propone, edita el borrador, propone otra vez y termina el turno;
// la persona responde que sí, y el modelo corre aprueba. Ninguna salida le pide git a nadie.
function aprobar(cwd, change, detalle) {
  say(cwd, 'agrega pagos como zona de riesgo');
  const args = ['propone', '--archivo', MANIFEST, '--detalle', detalle];
  const first = script(cwd, 'ajuste.js', args);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const draft = first.stdout.match(/^borrador: (.+)$/m)[1];
  const d = JSON.parse(fs.readFileSync(draft, 'utf8'));
  change(d);
  fs.writeFileSync(draft, JSON.stringify(d, null, 2));
  const p = script(cwd, 'ajuste.js', args);
  assert.equal(p.status, 0, p.stderr);
  const s1 = stop(cwd);
  say(cwd, 'sí');
  const a = script(cwd, 'ajuste.js', ['aprueba']);
  assert.equal(a.status, 0, a.stderr);
  const s2 = stop(cwd);
  for (const t of [first.stdout, p.stdout, a.stdout, JSON.stringify(s1 || {}), JSON.stringify(s2 || {})]) assert.doesNotMatch(t, PIDE_GIT);
  assert.ok(!(s2 && s2.decision === 'block'), `el Stop no frena después de aprobar: ${JSON.stringify(s2)}`);
}

// ---------- el repo del equipo ----------

const datos = (risk, over = {}) => ({ version: 1, name: 'api', workspaces: [h.workspace({ name: 'api', defaultBranch: 'main', riskPaths: risk, commands: { test: 'node pasa.js' }, ...over })] });
const texto = (d) => `${JSON.stringify(d, null, 2)}\n`;
const riesgo = (dir) => readManifest(own(dir)).data.workspaces[0].riskPaths;

// El origen bare, la semilla del equipo que empuja a él, y el checkout principal de la persona clonado con
// autocrlf=true. El manifiesto del equipo trae src/auth/**.
function equipo() {
  const base = h.tmp('escenarios');
  const seed = path.join(base, 'equipo');
  fs.mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'config', 'core.autocrlf', 'false');
  h.write(seed, '.gitignore', '.tmp/\n.claude/worktrees/\nnode_modules\n');
  h.write(seed, MANIFEST, texto(datos(['src/auth/**'])));
  h.write(seed, 'pasa.js', 'process.exit(0);\n');
  h.write(seed, 'src/a.ts', 'a\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'base');
  const bare = path.join(base, 'api.git');
  git(base, 'clone', '-q', '--bare', seed, bare);
  git(seed, 'remote', 'add', 'origin', bare);
  git(seed, 'fetch', '-q', 'origin');
  git(base, 'clone', '-q', '-c', 'core.autocrlf=true', bare, 'api');
  const dir = path.join(base, 'api');
  assert.match(fs.readFileSync(own(dir), 'utf8'), /\r\n/, 'el manifiesto llega al árbol con CRLF');
  return { dir, seed, bare };
}

// El equipo cambia el manifiesto en origin/main.
function delEquipo(seed, change, msg = 'el equipo cambia la configuración') {
  git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
  const d = JSON.parse(fs.readFileSync(own(seed), 'utf8'));
  change(d.workspaces[0]);
  fs.writeFileSync(own(seed), texto(d));
  git(seed, 'commit', '-q', '-am', msg);
  git(seed, 'push', '-q', 'origin', 'main');
}

// Un worktree nativo de Claude Code, como lo crea claude --worktree <nombre>.
function worktree(dir, name) {
  const wt = path.join(dir, '.claude', 'worktrees', name);
  git(dir, 'worktree', 'add', '-q', '-b', `worktree-${name}`, wt);
  return fs.realpathSync.native(wt);
}

const pagos = (d) => void d.workspaces[0].riskPaths.push('src/pagos/**');

// ---------- 1. sesión 57995e1b ----------

test('57995e1b: con un ajuste aprobado en un worktree, traer la rama que el equipo cambió no choca; un conflicto de git se junta y se cierra sin la persona', () => {
  const { dir, seed } = equipo();
  const wt = worktree(dir, 'cobros');
  start(wt);
  aprobar(wt, pagos, 'pagos es zona de riesgo');
  assert.equal(status(wt), '');
  delEquipo(seed, (w) => w.riskPaths.push('src/nomina/**', 'src/bancos/**'));

  // Antes: conflicto, y dos veces hubo que sacar el archivo del stage a mano. Ahora el archivo está limpio.
  runs(wt, 'fetch', '-q', 'origin');
  runs(wt, 'merge', '-q', '--no-edit', 'origin/main');
  assert.equal(status(wt), '');
  assert.deepEqual(riesgo(wt), ['src/auth/**', 'src/nomina/**', 'src/bancos/**', 'src/pagos/**'], 'lo del equipo más lo aprobado');

  // Las dos ramas cambian el archivo en git en el mismo lugar (en la del pedido, un commit que lo trajo):
  // ahí sí hay conflicto, y lo pone git.
  const d = JSON.parse(fs.readFileSync(own(wt), 'utf8'));
  d.workspaces[0].riskPaths.push('src/cobros/**');
  fs.writeFileSync(own(wt), texto(d));
  git(wt, 'commit', '-q', '-am', 'cobros es zona de riesgo');
  delEquipo(seed, (w) => w.riskPaths.push('src/tesoreria/**'));
  runs(wt, 'fetch', '-q', 'origin');
  passes(wt, 'git merge origin/main');
  assert.throws(() => git(wt, 'merge', '-q', '--no-edit', 'origin/main'), /conflict/i);
  assert.match(status(wt), /^UU \.claude\/harness\.json$/m, 'el conflicto lo puso git');
  assert.deepEqual(loadProject(wt).errors, [], 'con las marcas el arnés sigue corriendo');

  // Quedarse con un lado se niega y manda a resuelve; resuelve junta, y el commit que cierra el merge pasa.
  for (const cmd of ['git checkout --theirs -- .claude/harness.json', 'git checkout --ours -- .claude/harness.json']) {
    assert.match(why(guard(wt, cmd)), /júntalos con node "[^"]+\/ajuste\.js" resuelve/, cmd);
  }
  const r = script(wt, 'ajuste.js', ['resuelve']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, PIDE_GIT);
  // Sacar del stage pasa (solo se juzga: el merge necesita el archivo en el stage).
  passes(wt, 'git restore --staged .claude/harness.json');
  passes(wt, 'git reset -- .claude/harness.json');
  passes(wt, 'git reset -q HEAD -- .claude/harness.json');
  assert.equal(script(wt, 'gate-flag.js', ['write', 'api', '--result', 'pass']).status, 0);
  runs(wt, 'commit', '-q', '--no-edit');
  assert.equal(status(wt), '');
  assert.deepEqual(JSON.parse(git(wt, 'show', `HEAD:${MANIFEST}`)).workspaces[0].riskPaths, ['src/auth/**', 'src/nomina/**', 'src/bancos/**', 'src/cobros/**', 'src/tesoreria/**'], 'las dos listas completas en git');
  assert.deepEqual(riesgo(wt), ['src/auth/**', 'src/nomina/**', 'src/bancos/**', 'src/cobros/**', 'src/tesoreria/**', 'src/pagos/**'], 'y lo aprobado sigue encima');
  assert.equal(status(dir), '', 'el checkout principal tampoco tiene nada');

  // Fuera de un merge, con el archivo en el stage, sacarlo del stage pasa y corre.
  fs.appendFileSync(own(wt), '\r\n');
  git(wt, 'add', MANIFEST);
  assert.match(why(guard(wt, 'git commit -m x')), /git reset -q -- \.claude\/harness\.json la saca del stage/);
  runs(wt, 'restore', '--staged', MANIFEST);
  passes(wt, 'git restore .claude/harness.json');
  git(wt, 'restore', MANIFEST);
  assert.equal(status(wt), '');
  const s = stop(wt);
  assert.doesNotMatch(JSON.stringify(s || {}), PIDE_GIT);
});

// ---------- 2. sesión 9ad32965 ----------

test('9ad32965: con un ajuste aprobado, cambiar de rama no pide stash; --theirs manda a resuelve, y con las marcas en el árbol nada se detiene', () => {
  const { dir } = equipo();
  start(dir);
  aprobar(dir, pagos, 'pagos es zona de riesgo');
  assert.equal(status(dir), '');
  runs(dir, 'switch', '-q', '-c', 'otra');
  const d = JSON.parse(fs.readFileSync(own(dir), 'utf8'));
  d.workspaces[0].riskPaths.push('src/otra/**');
  fs.writeFileSync(own(dir), texto(d));
  git(dir, 'commit', '-q', '-am', 'otra');
  runs(dir, 'switch', '-q', 'main');
  const m = JSON.parse(fs.readFileSync(own(dir), 'utf8'));
  m.workspaces[0].riskPaths.push('src/main/**');
  fs.writeFileSync(own(dir), texto(m));
  git(dir, 'commit', '-q', '-am', 'main');
  assert.throws(() => git(dir, 'merge', '-q', '--no-edit', 'otra'), /conflict/i);
  assert.match(fs.readFileSync(own(dir), 'utf8'), /^<<<<<<< /m);

  // Con las marcas en el árbol: el proyecto carga, y plan, verify y ship no se detienen por eso.
  const p = loadProject(dir);
  assert.equal(p.kind, 'repo');
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.workspaces[0].riskPaths, ['src/auth/**', 'src/main/**', 'src/pagos/**'], 'la de HEAD más lo aprobado');
  assert.match(start(dir), /uso la del último commit y todo corre igual/);
  const plan = script(dir, 'plan-state.js', ['start', '--detail', 'cobros', '--en-checkout']);
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  h.write(dir, 'src/a.ts', 'cobro\n');
  const v = script(dir, 'verify.js', ['run']);
  assert.equal(v.status, 0, v.stdout + v.stderr);
  const c = script(dir, 'ship.js', ['check']);
  assert.notEqual(c.status, 2, c.stdout + c.stderr);
  assert.doesNotMatch(c.stdout + c.stderr, /inválid|ilegible/);
  git(dir, 'checkout', '-q', '--', 'src/a.ts');

  // --theirs se niega y manda a resuelve; resuelve y el commit pasan.
  assert.match(why(guard(dir, 'git checkout --theirs -- .claude/harness.json')), /resuelve/);
  const r = script(dir, 'ajuste.js', ['resuelve']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(script(dir, 'gate-flag.js', ['write', 'api', '--result', 'pass']).status, 0);
  runs(dir, 'commit', '-q', '--no-edit');
  assert.equal(status(dir), '');
  assert.deepEqual(riesgo(dir), ['src/auth/**', 'src/main/**', 'src/otra/**', 'src/pagos/**']);
  runs(dir, 'switch', '-q', 'otra');
  runs(dir, 'switch', '-q', 'main');
  assert.equal(git(dir, 'stash', 'list'), '', 'nunca hizo falta un stash');
});

// ---------- 3. sesión c97beca0 ----------

test('c97beca0: traer main con cambios del equipo en el harness.json no pide aprobar nada ni deja el archivo modificado', () => {
  const { dir, seed } = equipo();
  start(dir);
  aprobar(dir, pagos, 'pagos es zona de riesgo');
  const propuestas = () => require('../scripts/lib/timeline.js').read(dir).filter((e) => e.stage === 'ajuste' && e.result === 'propuesta').length;
  const antes = propuestas();
  delEquipo(seed, (w) => {
    w.riskPaths.push('src/nomina/**');
    w.forbidden = ['npm run format'];
  });
  runs(dir, 'pull', '-q', '--ff-only');
  assert.equal(status(dir), '');
  assert.equal(propuestas(), antes, 'ninguna aprobación nueva');
  const ws = readManifest(own(dir)).data.workspaces[0];
  assert.deepEqual(ws.riskPaths, ['src/auth/**', 'src/nomina/**', 'src/pagos/**']);
  assert.deepEqual(ws.forbidden, ['npm run format']);
  const ctx = start(dir);
  assert.doesNotMatch(ctx, PIDE_GIT);
  assert.doesNotMatch(ctx, /harness\.json/);
  assert.equal(stop(dir), null);
});

// ---------- 4. el recorrido completo de un ajuste ----------

test('un ajuste de punta a punta: aprobado en un worktree, visto en todos sin tocar git, publicado solo con sus líneas y podado al llegar', () => {
  const { dir, seed } = equipo();
  const wt = worktree(dir, 'cobros');
  start(wt);
  aprobar(wt, pagos, 'pagos es zona de riesgo');
  const nuevo = worktree(dir, 'otro');
  start(nuevo);
  for (const x of [wt, dir, nuevo]) {
    assert.equal(status(x), '', x);
    assert.deepEqual(riesgo(x), ['src/auth/**', 'src/pagos/**'], x);
  }
  delEquipo(seed, (w) => w.riskPaths.push('src/nomina/**'));
  runs(wt, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');

  // La entrega: el commit trae solo las líneas del ajuste.
  h.write(wt, 'src/a.ts', 'cobro\n');
  assert.equal(script(wt, 'gate-flag.js', ['write', 'api', '--result', 'pass']).status, 0);
  assert.equal(script(wt, 'review.js', ['input']).status, 0);
  h.write(wt, '.tmp/harness/review/report.md', 'BLOQUEANTES: 0\n');
  assert.equal(script(wt, 'review.js', ['mark', '--blockers', '0']).status, 0);
  const efectiva = readManifest(own(wt)).data;
  let r = script(wt, 'ship.js', ['deliver']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: viaja en el commit la configuración aprobada: pagos es zona de riesgo$/m);
  h.write(wt, '.tmp/harness/ship/mensajes.json', JSON.stringify({ api: { asunto: 'feat: cobros', mr: { titulo: 'Cobros', descripcion: 'Cobros.' } } }));
  r = script(wt, 'ship.js', ['deliver', '--commit']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, PIDE_GIT);
  assert.equal(status(wt), '');
  const lineas = git(wt, 'diff', '-U0', 'HEAD~1', 'HEAD', '--', MANIFEST).split('\n').filter((l) => /^[-+] /.test(l));
  assert.deepEqual(lineas, ['-        "src/nomina/**"', '+        "src/nomina/**",', '+        "src/pagos/**"']);
  assert.deepEqual(readManifest(own(wt)).data, efectiva, 'la efectiva no cambia al publicar');

  // Llega a origin/main y al checkout principal: la poda del arranque lo quita sin cambiar la efectiva.
  const rama = git(wt, 'rev-parse', '--abbrev-ref', 'HEAD');
  git(wt, 'push', '-q', 'origin', rama);
  git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
  git(seed, 'fetch', '-q', 'origin', `${rama}:${rama}`);
  git(seed, 'merge', '-q', '--no-ff', '--no-edit', rama);
  git(seed, 'push', '-q', 'origin', 'main');
  runs(dir, 'pull', '-q', '--ff-only');
  const antes = readManifest(own(dir)).data;
  assert.deepEqual(ajustes.load(dir).ajustes.map((a) => a.detalle), ['pagos es zona de riesgo'], 'todavía guardado');
  start(dir);
  assert.deepEqual(ajustes.load(dir).ajustes, [], 'la poda lo quitó');
  assert.deepEqual(readManifest(own(dir)).data.workspaces[0].riskPaths, ['src/auth/**', 'src/nomina/**', 'src/pagos/**']);
  assert.deepEqual(readManifest(own(dir)).data, antes, 'la efectiva es la misma');
  assert.equal(status(dir), '');
});

// ---------- 5. el cierre ----------

const PLAN = (t) => `# Plan: ${t}\n\n## Workspaces y orden\n1. api\n`;

// Un pedido en su worktree, entregado, subido con su MR y fusionado en origin por squash. Sin arrancar
// sesión: lo hizo la versión anterior, y la migración corre en el primer arranque con la nueva.
function fusionado(dir, seed, name, mr, archivo) {
  const wt = worktree(dir, name);
  h.write(wt, '.tmp/harness/plan.md', PLAN(name.charAt(0).toUpperCase() + name.slice(1)));
  assert.equal(script(wt, 'issue-branch.js', ['create']).status, 0);
  const rama = git(wt, 'rev-parse', '--abbrev-ref', 'HEAD');
  h.write(wt, archivo, `${name}\n`);
  git(wt, 'add', '-A', '--', 'src');
  git(wt, 'commit', '-q', '-m', `feat: ${name}`);
  git(wt, 'push', '-q', '-u', 'origin', rama);
  assert.match(script(wt, 'issues.js', ['state', '--actual', 'subido', '--mr', String(mr)], merged).stdout, new RegExp(`${name}: subido`));
  git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
  git(seed, 'fetch', '-q', 'origin', `${rama}:${rama}`);
  git(seed, 'merge', '-q', '--squash', rama);
  git(seed, 'commit', '-q', '-m', `feat: ${name} (!${mr})`);
  git(seed, 'push', '-q', 'origin', 'main');
  return wt;
}

test('el cierre: un pedido fusionado cuyo worktree solo tenía la copia vieja del harness.json se cierra después de la migración; uno con trabajo de verdad se queda', () => {
  const { dir, seed } = equipo();
  const cobros = fusionado(dir, seed, 'cobros', 12, 'src/a.ts');
  const otro = fusionado(dir, seed, 'pagos', 13, 'src/p.ts');
  // Lo que dejaba la 0.8.11: el ajuste aprobado escrito en el archivo del principal, y carry copiándolo a
  // cada worktree. El de pagos tiene además trabajo de verdad sin commitear.
  const vieja = fs.readFileSync(own(dir), 'utf8').replace('"src/auth/**"', '"src/auth/**",\r\n        "src/viejo/**"');
  for (const x of [dir, cobros, otro]) fs.writeFileSync(own(x), vieja);
  h.write(otro, 'src/b.ts', 'sin commitear\n');
  let r = script(dir, 'issues.js', ['cerrar', '--mergeados', '--write'], merged);
  assert.match(r.stdout, /^ningún issue mergeado que se pueda cerrar sin preguntar$/m, 'antes de migrar, la copia vieja cuenta como trabajo');
  assert.ok(fs.existsSync(cobros));

  const ctx = start(dir);
  assert.match(ctx, /lo que apruebas de la configuración ya no cambia el archivo harness\.json/);
  assert.doesNotMatch(ctx, PIDE_GIT);
  assert.equal(status(dir), '');
  assert.equal(status(cobros), '');
  assert.deepEqual(riesgo(dir), ['src/auth/**', 'src/viejo/**'], 'lo que agregaba la copia del principal quedó como ajuste');

  r = script(dir, 'issues.js', ['cerrar', '--mergeados', '--write'], merged);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^cobros: su MR ya estaba mergeado; quedó cerrado/m);
  assert.doesNotMatch(r.stdout, /^pagos: .*cerrado/m);
  assert.ok(!fs.existsSync(cobros), 'el worktree de cobros se borró');
  assert.ok(fs.existsSync(path.join(otro, 'src', 'b.ts')), 'el trabajo de pagos sigue');
  assert.equal(status(otro), '?? src/b.ts', 'y solo eso: su copia vieja volvió a git');
  assert.equal(status(dir), '');
});

// ---------- 6. leer ----------

test('leer el harness.json: sed -n, awk y manifest.js show por un pipe pasan; node -e y python -c se niegan con un motivo que dice cómo leerlo', () => {
  const { dir } = equipo();
  start(dir);
  aprobar(dir, pagos, 'pagos es zona de riesgo');
  const show = posix(path.join(h.SCRIPTS, 'lib', 'manifest.js'));
  for (const cmd of [
    'sed -n 1,30p .claude/harness.json',
    "awk '/riskPaths/,/]/' .claude/harness.json",
    `node "${show}" show .claude/harness.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).workspaces[0].riskPaths.length))"`,
    `node "${show}" show .claude/harness.json | python -c "import json,sys; print(len(json.load(sys.stdin)['workspaces'][0]['riskPaths']))"`,
    `node "${show}" show .claude/harness.json | jq '.workspaces[0].riskPaths | length'`,
  ]) {
    passes(dir, cmd);
  }
  const shown = script(dir, 'lib/manifest.js', ['show', MANIFEST]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout).workspaces[0].riskPaths, ['src/auth/**', 'src/pagos/**'], 'stdout es la efectiva, en JSON');
  for (const cmd of [
    'node -e \'console.log(require("./.claude/harness.json").workspaces[0].riskPaths.length)\'',
    "python -c \"import json; print(len(json.load(open('.claude/harness.json'))['workspaces'][0]['riskPaths']))\"",
  ]) {
    const no = why(guard(dir, cmd));
    assert.match(no, /Léela con Read o con node "[^"]+\/lib\/manifest\.js" show <archivo>/, cmd);
    assert.doesNotMatch(no, PIDE_GIT, cmd);
  }
  assert.equal(status(dir), '');
});
