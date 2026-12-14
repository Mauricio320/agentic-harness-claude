'use strict';
// Un «sí» de la persona a un cambio de configuración vale como /arnes:init --ajustar (docs/PLAN.md
// §6.2): ajuste.js propone y aprueba, con la misma comprobación de origen y hash que plan-state approve.
// Desde la 0.9.0 (2026-12-14) un harness.json no se abre para Edit: el cambio se propone sobre un
// borrador y lo aprobado se guarda fuera del árbol (lib/ajustes.js). En 57995e1b, 9ad32965 y c97beca0 el
// harness.json quedaba modificado y la persona terminaba corriendo git; en 57995e1b, además, propone no
// reconocía el archivo en conflicto.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tl = require('../scripts/lib/timeline.js');
const { read } = require('../scripts/lib/manifest.js');
const ajustes = require('../scripts/lib/ajustes.js');
const h = require('./helpers.js');

const MANIFEST = path.join('.claude', 'harness.json');

function repo() {
  const dir = h.tmp('ajuste');
  h.repo(dir, {
    '.gitignore': '.tmp/\n',
    '.claude/harness.json': h.repoManifest('api', h.workspace({ defaultBranch: 'main', riskPaths: ['src/auth/**'] })),
    '.claude/settings.json': '{}\n',
    'src/a.ts': 'a\n',
  });
  return dir;
}

// Lo que hace arnes-mod antes de UserPromptSubmit: deja el origen del prompt con el sha256 de su texto.
function say(dir, text, kind = 'composer') {
  const file = path.join(dir, '.tmp', 'harness', 'turn.json');
  const turn = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  turn._origen = [...(turn._origen || []), { kind, hash: crypto.createHash('sha256').update(text).digest('hex'), at: Date.now() }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(turn));
  return h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: text, cwd: dir });
}
const tool = (dir, name, abs) => h.hook(name === 'Read' ? 'read-guard' : 'plan-guard', { hook_event_name: 'PreToolUse', tool_name: name, tool_input: { file_path: abs }, cwd: dir });
const edit = (dir, rel) => tool(dir, 'Edit', path.join(dir, rel));
const denied = (r) => Boolean(r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.permissionDecision === 'deny');
const stop = (dir) => h.hook('stop-gate', { hook_event_name: 'Stop', stop_hook_active: false, cwd: dir });
const ajuste = (dir, args) => h.run('ajuste.js', args, { cwd: dir });
const propone = (dir, archivo = MANIFEST, extra = []) => ajuste(dir, ['propone', '--archivo', archivo, '--detalle', 'develop es la rama de integración y nómina es zona de riesgo', ...extra]);
const notes = (dir) => tl.read(dir).filter((e) => e.stage === 'ajuste');
const draftOf = (stdout) => stdout.match(/^borrador: (.+)$/m)[1];

// Las dos llamadas de propone: la primera da el borrador; se edita como lo haría Edit; la segunda anota.
function proposeChange(dir, change, archivo = MANIFEST, extra = []) {
  const first = propone(dir, archivo, extra);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const draft = draftOf(first.stdout);
  const data = JSON.parse(fs.readFileSync(draft, 'utf8'));
  change(data);
  fs.writeFileSync(draft, JSON.stringify(data, null, 2));
  const second = propone(dir, archivo, extra);
  return { first, second, draft };
}

test('con los hooks reales: borrador, propuesta en palabras, «sí» de la persona, y el ajuste queda guardado sin tocar el harness.json', () => {
  const dir = repo();
  const file = path.join(dir, MANIFEST);
  const before = fs.readFileSync(file, 'utf8');
  say(dir, 'develop es la rama de integración, y cuida nómina, pagos y bancos');
  const no = edit(dir, MANIFEST);
  assert.ok(denied(no));
  assert.match(no.out.hookSpecificOutput.permissionDecisionReason, /Para cambiarla usa node "[^"]+\/ajuste\.js": propone --archivo <ruta>/);

  const first = propone(dir);
  assert.equal(first.status, 3, first.stderr);
  const draft = draftOf(first.stdout);
  assert.equal(draft, path.join(dir, '.tmp', 'harness', 'ajuste', 'api.json').split(path.sep).join('/'));
  assert.match(first.stdout, /^siguiente: edita el borrador con Edit y vuelve a correr esto mismo/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(draft, 'utf8')), read(file).data, 'el borrador es la configuración efectiva');
  assert.deepEqual(notes(dir), [], 'el borrador no anota nada');
  assert.equal(propone(dir).status, 3, 'un borrador igual a la efectiva tampoco');
  // Edit y Read del borrador no se niegan.
  assert.ok(!denied(tool(dir, 'Edit', draft)));
  assert.ok(!denied(tool(dir, 'Read', draft)));

  const data = JSON.parse(fs.readFileSync(draft, 'utf8'));
  data.workspaces[0].defaultBranch = 'develop';
  data.workspaces[0].riskPaths.push('src/nomina/**', 'src/pagos/**', 'src/bancos/**');
  fs.writeFileSync(draft, JSON.stringify(data, null, 2));
  const p = propone(dir);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /^propuesta de configuración:\n- \.claude\/harness\.json\n {2}api · defaultBranch: main → develop\n {2}api · riskPaths: 3 más \(src\/nomina\/\*\*, src\/pagos\/\*\*, src\/bancos\/\*\*\)\ncambio: develop es la rama de integración y nómina es zona de riesgo$/m);
  const prop = notes(dir)[0];
  assert.equal(prop.result, 'propuesta');
  assert.equal(prop.manifiestos[0].archivo, '.claude/harness.json');
  assert.equal(prop.manifiestos[0].huella, ajustes.fingerprint(prop.manifiestos[0].ops));
  assert.equal(ajuste(dir, ['aprueba']).status, 1, 'el modelo no se aprueba a sí mismo en el mismo turno');
  stop(dir);

  // Lo que se aprueba es lo anotado, aunque el borrador cambie después.
  data.workspaces[0].stack = 'otro';
  fs.writeFileSync(draft, JSON.stringify(data, null, 2));
  say(dir, 'sí, cámbialo');
  const a = ajuste(dir, ['aprueba']);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /^guardado: \.claude\/harness\.json · api · defaultBranch: main → develop; api · riskPaths: 3 más/m);
  assert.doesNotMatch(a.stdout, /abierta solo este turno/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'el harness.json del árbol no cambia');
  assert.equal(h.git(dir, 'status', '--porcelain'), '', 'git no ve nada');
  assert.ok(!fs.existsSync(draft), 'el borrador se borra');
  const eff = read(file).data.workspaces[0];
  assert.equal(eff.defaultBranch, 'develop');
  assert.deepEqual(eff.riskPaths, ['src/auth/**', 'src/nomina/**', 'src/pagos/**', 'src/bancos/**']);
  assert.equal(eff.stack, undefined, 'lo que cambió en el borrador después de proponer no entra');
  const guardado = ajustes.load(dir).ajustes;
  assert.equal(guardado.length, 1);
  assert.equal(guardado[0].detalle, 'develop es la rama de integración y nómina es zona de riesgo');
  assert.equal(guardado[0].local, false);
  assert.ok(denied(edit(dir, MANIFEST)), 'el manifiesto no se abre para Edit');
  assert.deepEqual(notes(dir).map((e) => e.result || e.event), ['propuesta', 'aprobado']);
  assert.match(notes(dir)[1].detail, /^\.claude\/harness\.json · respuesta [0-9a-f]{12}$/);
  assert.deepEqual(notes(dir)[1].archivos, [], 'nada queda abierto: ship no lo cuenta como configuración aprobada para el commit');
  const s = stop(dir);
  assert.ok(!s.out || !/cerré el cambio de configuración/.test(s.out.systemMessage || ''), 'no hay nada que cerrar');

  // Otro worktree del mismo repo ya lo ve, y su git status también está limpio.
  const wt = h.nativeWorktree(dir, 'otro');
  assert.equal(read(path.join(wt, MANIFEST)).data.workspaces[0].defaultBranch, 'develop');
  assert.equal(h.git(wt, 'status', '--porcelain'), '');
  assert.match(ajuste(dir, ['aprueba']).stderr, /ya se aprobó/);
});

test('los demás archivos de configuración siguen como hoy: aprobar los abre ese turno, y el Stop los cierra', () => {
  const dir = repo();
  say(dir, 'el modelo por defecto que sea opus');
  const p = propone(dir, path.join('.claude', 'settings.json'));
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /^propuesta de configuración:\n- \.claude\/settings\.json\ncambio: /m);
  stop(dir);
  say(dir, 'sí');
  const a = ajuste(dir, ['aprueba']);
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /^configuración abierta solo este turno: \.claude\/settings\.json/);
  assert.ok(!denied(edit(dir, path.join('.claude', 'settings.json'))));
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{ "model": "opus" }\n');
  const s = stop(dir);
  assert.match(s.out.systemMessage, /^arnes: cerré el cambio de configuración que aprobaste \(\.claude\/settings\.json\)/);
  assert.deepEqual(notes(dir).map((e) => e.result || e.event), ['propuesta', 'aprobado', 'start', 'ok']);
  assert.deepEqual(notes(dir)[1].archivos, ['.claude/settings.json']);
  say(dir, 'gracias');
  assert.ok(denied(edit(dir, path.join('.claude', 'settings.json'))), 'al turno siguiente vuelve a negarse');
});

// 2026-12-14: aprobar un settings.json abría toda la configuración ese turno, también el harness.json,
// cuyo cambio a mano ya no viaja ni se aprueba por ahí: quedaba en el árbol como regla sin el sí de nadie.
test('aprobar un archivo abre solo ese archivo: el harness.json y los demás siguen cerrados ese turno', () => {
  const dir = repo();
  h.write(dir, '.claude/rules/r.md', 'regla\n');
  h.commitAll(dir, 'reglas');
  say(dir, 'el modelo por defecto que sea opus');
  assert.equal(propone(dir, path.join('.claude', 'settings.json')).status, 0);
  stop(dir);
  say(dir, 'sí');
  assert.equal(ajuste(dir, ['aprueba']).status, 0);
  const guard = (command) => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir });
  assert.ok(!denied(edit(dir, path.join('.claude', 'settings.json'))), 'lo aprobado se abre');
  assert.ok(!denied(guard('cp nuevo.json .claude/settings.json')));
  for (const rel of [MANIFEST, path.join('.claude', 'rules', 'r.md'), path.join('.claude', 'settings.local.json')]) {
    assert.ok(denied(edit(dir, rel)), `${rel} no se aprobó`);
  }
  assert.ok(denied(guard('cp otro.json .claude/harness.json')));
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{ "model": "opus" }\n');
  fs.writeFileSync(path.join(dir, '.claude', 'rules', 'r.md'), 'otra\n');
  h.git(dir, 'add', '-A');
  assert.match(denied(guard('git commit -m x')) ? guard('git commit -m x').out.hookSpecificOutput.permissionDecisionReason : '', /git reset -q -- \.claude\/rules\/r\.md la saca del stage/, 'el commit lleva solo lo aprobado');
  h.git(dir, 'reset', '-q', '--', '.claude/rules/r.md');
  assert.doesNotMatch(JSON.stringify(guard('git commit -m x').out || {}), /configuración/, 'con solo lo aprobado, el commit no se niega por la configuración');
});

test('--local queda marcado en el ajuste guardado y se dice al proponer', () => {
  const dir = repo();
  const { second } = proposeChange(dir, (d) => void (d.workspaces[0].stack = 'nest-puerto-3001'), MANIFEST, ['--local']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /^solo esta máquina: no se publica en el repo$/m);
  assert.equal(notes(dir)[0].local, true);
  stop(dir);
  say(dir, 'sí');
  assert.equal(ajuste(dir, ['aprueba']).status, 0);
  assert.equal(ajustes.load(dir).ajustes[0].local, true);
  assert.match(h.run('lib/manifest.js', ['show'], { cwd: dir }).stdout, /solo esta máquina/);
});

test('un borrador que no valida contra el schema, o que no es JSON, no anota nada', () => {
  const dir = repo();
  const { second, draft } = proposeChange(dir, (d) => void (d.workspaces[0].riskPaths = 'src/auth/**'));
  assert.equal(second.status, 1);
  assert.match(second.stderr, /^ajuste: el borrador .*api\.json no valida; no anoté nada:\n {2}workspaces\[0\]\.riskPaths: debe ser array/);
  assert.deepEqual(notes(dir), []);
  fs.writeFileSync(draft, '{ "version": 1,');
  const roto = propone(dir);
  assert.equal(roto.status, 1);
  assert.match(roto.stderr, /no es JSON/);
  assert.deepEqual(notes(dir), []);
});

test('un agente, un mensaje de bridge o sdk, o una respuesta sin propuesta previa no aprueban nada', () => {
  const dir = repo();
  say(dir, 'sí');
  assert.match(ajuste(dir, ['aprueba']).stderr, /no hay una propuesta de configuración/);
  assert.equal(proposeChange(dir, (d) => void (d.workspaces[0].defaultBranch = 'develop')).second.status, 0);
  for (const kind of ['sdk', 'bridge', 'task-notification']) {
    say(dir, `sí ${kind}`, kind);
    assert.equal(ajuste(dir, ['aprueba']).status, 1, kind);
  }
  h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>sí</task-notification>', cwd: dir });
  assert.equal(ajuste(dir, ['aprueba']).status, 1, 'el aviso de un agente');
  assert.deepEqual(ajustes.load(dir).ajustes, [], 'nada se guardó');
  assert.ok(denied(edit(dir, MANIFEST)));
  assert.match(h.run('lib/timeline.js', ['start', 'ajuste'], { cwd: dir }).stderr, /lo anota ajuste\.js/);
  assert.equal(propone(dir).status, 3, 'la propuesta anotada se llevó el borrador: proponer otra vez empieza uno nuevo');
  assert.equal(ajuste(dir, ['propone', '--archivo', 'src/a.ts', '--detalle', 'x']).status, 2, 'solo configuración');
});

// Un borrador abandonado no se cuela en la propuesta siguiente (2026-12-14): el modelo proponía, la
// persona decía que no o no contestaba, y días después otro propone en el mismo checkout tomaba ese
// borrador y anotaba el cambio viejo con el detalle nuevo, sin que nadie lo editara esa vez.
test('un borrador anotado se borra, y uno más viejo que el último turno de la persona no vale: vuelve a ser la efectiva', () => {
  const dir = repo();
  const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  const first = propone(dir);
  assert.equal(first.status, 3, first.stderr);
  const draft = draftOf(first.stdout);
  const viejo = (change) => {
    const d = JSON.parse(fs.readFileSync(draft, 'utf8'));
    change(d);
    fs.writeFileSync(draft, JSON.stringify(d, null, 2));
    fs.utimesSync(draft, old, old);
  };

  // Sin ninguna nota de turno en la timeline, el borrador vale como siempre, aunque sea viejo.
  viejo((d) => void (d.workspaces[0].defaultBranch = 'develop'));
  const p = propone(dir);
  assert.equal(p.status, 0, p.stderr);
  assert.ok(!fs.existsSync(draft), 'anotada la propuesta, el borrador se va: aprueba usa lo anotado');
  stop(dir);

  // La persona no contesta que sí; días después, en otra conversación, se propone otra cosa.
  say(dir, 'no, déjalo así');
  stop(dir);
  const again = propone(dir);
  assert.equal(again.status, 3, again.stderr);
  viejo((d) => void (d.workspaces[0].defaultBranch = 'qa'));
  say(dir, 'nómina es zona de riesgo');
  const stale = propone(dir);
  assert.equal(stale.status, 3, `un borrador de otra conversación no es una propuesta: ${stale.stdout}${stale.stderr}`);
  assert.match(stale.stdout, /^siguiente: edita el borrador con Edit/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(draft, 'utf8')), read(path.join(dir, MANIFEST)).data, 'se reescribe con la efectiva');
  assert.deepEqual(notes(dir).map((e) => e.result), ['propuesta'], 'nada nuevo anotado');

  // El de esta conversación sí vale.
  const { second } = proposeChange(dir, (d) => void d.workspaces[0].riskPaths.push('src/nomina/**'));
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /api · riskPaths: 1 más/);
  assert.doesNotMatch(second.stdout, /defaultBranch/, 'el cambio viejo no entra');
});

test('el guard deja correr ajuste.js propone aunque nombre la configuración; otro comando que la nombra sigue negado', () => {
  const dir = repo();
  const guard = (command) => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir });
  const js = path.join(h.SCRIPTS, 'ajuste.js').split(path.sep).join('/');
  assert.ok(!denied(guard(`node "${js}" propone --archivo .claude/harness.json --detalle "acotar el lint"`)), 'la propuesta pasa');
  assert.ok(!denied(guard(`node "${js}" propone --archivo "${path.join(dir, '.claude', 'harness.json').split(path.sep).join('/')}" --detalle "x"`)), 'también con la ruta absoluta');
  assert.ok(!denied(guard(`node "${js}" resuelve`)), 'resuelve también');
  assert.ok(denied(guard('node tools/otro.js .claude/harness.json')), 'otro script que la nombra, no');
  assert.ok(denied(guard('node -e "require(\'fs\').writeFileSync(\'.claude/harness.json\', \'{}\')"')));
});

// 2026-12-14: desde la 0.9.0 las reglas aprobadas viven en <.git común>/arnes/ajustes.json, y nada
// cuidaba ese archivo: el modelo, negado en el harness.json, podía escribir ahí lo mismo sin el sí de la
// persona, con Edit, Write o el shell, también desde un worktree, y también con init en curso.
test('el almacén de lo aprobado y sus copias no se escriben a mano, ni con Edit o Write ni por el shell; leerlos sí', () => {
  const dir = repo();
  ajustes.record(dir, { detalle: 'rama develop', ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' }] }, read(path.join(dir, MANIFEST)).branch);
  ajustes.keepCopy(dir, '{}\n');
  const store = ajustes.storePath(dir);
  const copia = path.join(ajustes.antesDir(dir), fs.readdirSync(ajustes.antesDir(dir))[0]);
  const wt = h.nativeWorktree(dir, 'tema');
  assert.equal(ajustes.storePath(wt), store, 'el worktree comparte el almacén');
  const guard = (cwd, command) => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd });
  const why = (r) => (denied(r) ? r.out.hookSpecificOutput.permissionDecisionReason : '');
  const posix = (p) => p.split(path.sep).join('/');
  for (const [cwd, f] of [[dir, store], [wt, store], [dir, copia], [dir, path.join(dir, '.git', 'arnes', 'nuevo.json')]]) {
    for (const name of ['Edit', 'Write']) assert.match(tool(cwd, name, f).out.hookSpecificOutput.permissionDecisionReason, /es configuración del proyecto/, `${name} ${f}`);
    assert.ok(!denied(tool(cwd, 'Read', f)), `Read ${f}`);
  }
  for (const cmd of [`echo '{}' > "${posix(store)}"`, `rm "${posix(store)}"`, `rm -rf .git/arnes`, `cp otro.json .git/arnes/ajustes.json`, `node -e "require('fs').writeFileSync('.git/arnes/ajustes.json', '{}')"`, `mv .git/arnes/antes /tmp/x`]) {
    assert.match(why(guard(dir, cmd)), /configuración del proyecto/, cmd);
  }
  assert.match(why(guard(wt, `echo x >> "${posix(store)}"`)), /configuración del proyecto/, 'desde el worktree también');
  for (const cmd of [`cat "${posix(store)}"`, 'ls .git/arnes/antes', `grep develop .git/arnes/ajustes.json`]) assert.ok(!denied(guard(dir, cmd)), cmd);
  // Con init en curso la configuración se abre, el almacén no: lo escribe ajuste.js guarda.
  assert.equal(h.run('lib/timeline.js', ['start', 'init'], { cwd: dir }).status, 0);
  assert.ok(!denied(edit(dir, path.join('.claude', 'settings.json'))));
  assert.ok(denied(tool(dir, 'Write', store)));
  assert.ok(denied(guard(dir, `rm "${posix(store)}"`)));
  // Un repo sin git guarda en .tmp/harness/ajustes.json: también cuenta; el borrador de al lado, no.
  const suelto = h.tmp('ajuste-sin-git');
  h.write(suelto, '.claude/harness.json', h.repoManifest('api'));
  assert.ok(denied(tool(suelto, 'Write', path.join(suelto, '.tmp', 'harness', 'ajustes.json'))));
  assert.ok(!denied(tool(suelto, 'Write', path.join(suelto, '.tmp', 'harness', 'ajuste', 'api.json'))));
});

// Un merge con el harness.json cambiado en los dos lados: en 57995e1b propone no reconocía el archivo en
// conflicto, y en 9ad32965 las marcas dejaron el proyecto inválido.
function conflicted() {
  const dir = repo();
  const file = path.join(dir, MANIFEST);
  const setWs = (change) => {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(d.workspaces[0]);
    fs.writeFileSync(file, `${JSON.stringify(d, null, 2).replace(/\n/g, '\r\n')}\r\n`);
  };
  setWs(() => {});
  h.commitAll(dir, 'crlf');
  h.git(dir, 'switch', '-q', '-c', 'otra');
  setWs((w) => Object.assign(w, { defaultBranch: 'qa', riskPaths: [...w.riskPaths, 'src/pagos/**'] }));
  h.commitAll(dir, 'otra');
  h.git(dir, 'switch', '-q', 'main');
  setWs((w) => Object.assign(w, { defaultBranch: 'develop', riskPaths: [...w.riskPaths, 'src/nomina/**'] }));
  h.commitAll(dir, 'main');
  assert.throws(() => h.git(dir, 'merge', '-q', 'otra'), /conflict|CONFLICT|Merge/i);
  assert.match(fs.readFileSync(file, 'utf8'), /^<<<<<<< /m);
  return dir;
}

test('resuelve: el manifiesto en conflicto queda con la unión de las listas, en el stage, y dice en una línea qué eligió', () => {
  const dir = conflicted();
  // Con el archivo en conflicto, propone da el borrador desde la versión de HEAD.
  const p = propone(dir);
  assert.equal(p.status, 3, p.stderr);
  assert.equal(JSON.parse(fs.readFileSync(draftOf(p.stdout), 'utf8')).workspaces[0].defaultBranch, 'develop');

  const r = ajuste(dir, ['resuelve']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(h.lines(r.stdout).length, 1, r.stdout);
  assert.match(r.stdout, /^resuelto \.claude\/harness\.json: junté los dos lados \(las listas quedan con las rutas de ambos\); api · defaultBranch: los dos lados lo cambiaron; queda "qa", el que llega, y no "develop"\n$/);
  const text = fs.readFileSync(path.join(dir, MANIFEST), 'utf8');
  assert.ok(text.includes('\r\n') && !/[^\r]\n/.test(text), 'conserva el fin de línea del archivo');
  const ws = JSON.parse(text).workspaces[0];
  assert.deepEqual(ws.riskPaths, ['src/auth/**', 'src/nomina/**', 'src/pagos/**']);
  assert.equal(ws.defaultBranch, 'qa');
  assert.equal(h.git(dir, 'diff', '--name-only', '--diff-filter=U'), '', 'nada queda en conflicto');
  assert.equal(h.git(dir, 'diff', '--name-only'), '', 'lo escrito es lo del stage');
  assert.match(h.git(dir, 'status', '--porcelain'), /^M {2}\.claude\/harness\.json$/m);
  assert.equal(notes(dir).find((e) => e.result === 'resuelto').detail, '.claude/harness.json');
  const otra = ajuste(dir, ['resuelve']);
  assert.equal(otra.status, 1);
  assert.match(otra.stderr, /ningún \.claude\/harness\.json en conflicto/);
});

// 9ad32965 (2026-12): el guard negó el commit que cerraba el merge y la sesión le pidió git a la persona.
test('el commit que cierra el merge pasa después de resuelve; antes, o con las marcas en el stage, se niega y manda a resuelve', () => {
  const dir = conflicted();
  const guard = (command) => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir });
  const why = (r) => (denied(r) ? r.out.hookSpecificOutput.permissionDecisionReason : '');
  for (const cmd of ['git checkout --theirs -- .claude/harness.json', 'git checkout HEAD -- .claude/harness.json', 'git restore --source=HEAD --staged --worktree .claude/harness.json']) {
    assert.match(why(guard(cmd)), /quedándose con un lado, que pierde las líneas del otro: júntalos con node "[^"]+\/ajuste\.js" resuelve/, cmd);
  }
  assert.match(why(guard('git commit --no-edit')), /^arnes guard: git commit: el \.claude\/harness\.json que entra no es JSON o no valida \(¿marcas de conflicto\?\): júntalo con node "[^"]+\/ajuste\.js" resuelve/);
  // Un git add -A deja las marcas en el stage, ya sin conflicto en el índice: resuelve igual lo junta.
  h.git(dir, 'add', '-A');
  assert.match(why(guard('git commit --no-edit')), /no es JSON o no valida .*resuelve/);
  assert.match(why(guard('git merge --continue')), /^arnes guard: git merge --continue: el \.claude\/harness\.json que entra no es JSON/);
  const r = ajuste(dir, ['resuelve']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')).workspaces[0].riskPaths, ['src/auth/**', 'src/nomina/**', 'src/pagos/**']);
  assert.equal(guard('git merge --continue').out, null);
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  assert.equal(guard('git commit --no-edit').out, null, 'el commit que cierra el merge');
  h.git(dir, 'commit', '-q', '--no-edit');
  assert.equal(h.git(dir, 'status', '--porcelain'), '');
  fs.appendFileSync(path.join(dir, MANIFEST), '\n');
  h.git(dir, 'add', MANIFEST);
  assert.match(why(guard('git commit -m x')), /git commit con configuración: git reset -q -- \.claude\/harness\.json la saca del stage/, 'sin merge en curso, se niega como siempre');
});

// 2026-12-14: resuelve devuelve al conflicto un harness.json con marcas en el stage (checkout -m). Sin
// conflicto que recrear, git checkout -m copia el stage al árbol, y una edición del árbol se perdía.
test('resuelve sin conflicto no pisa el árbol, aunque el stage tenga un harness.json que no es JSON', () => {
  const dir = repo();
  const file = path.join(dir, MANIFEST);
  fs.writeFileSync(file, '{ roto');
  h.git(dir, 'add', MANIFEST);
  const mano = fs.readFileSync(file, 'utf8').replace('{ roto', h.repoManifest('api', h.workspace({ stack: 'de la persona' })));
  fs.writeFileSync(file, mano);
  const r = ajuste(dir, ['resuelve']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /ningún \.claude\/harness\.json en conflicto/);
  assert.equal(fs.readFileSync(file, 'utf8'), mano, 'la edición del árbol sigue');
});

test('guarda: con /arnes:init en curso, lo que corre --ajustar sobre un harness.json se guarda fuera del árbol; sin init, se niega', () => {
  const dir = repo();
  const file = path.join(dir, MANIFEST);
  const before = fs.readFileSync(file, 'utf8');
  const guarda = () => ajuste(dir, ['guarda', '--archivo', MANIFEST, '--detalle', 'nómina es zona de riesgo']);
  const first = guarda();
  assert.equal(first.status, 3, first.stderr);
  const draft = draftOf(first.stdout);
  const d = JSON.parse(fs.readFileSync(draft, 'utf8'));
  d.workspaces[0].riskPaths.push('src/nomina/**');
  fs.writeFileSync(draft, JSON.stringify(d, null, 2));
  const sin = guarda();
  assert.equal(sin.status, 1);
  assert.match(sin.stderr, /init/);
  assert.equal(h.run('lib/timeline.js', ['start', 'init', '--detail', 'ajuste'], { cwd: dir }).status, 0);
  const g = guarda();
  assert.equal(g.status, 0, g.stderr);
  assert.match(g.stdout, /^guardado: \.claude\/harness\.json · api · riskPaths: 1 más \(src\/nomina\/\*\*\)/m);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(h.git(dir, 'status', '--porcelain'), '');
  assert.deepEqual(read(file).data.workspaces[0].riskPaths, ['src/auth/**', 'src/nomina/**']);
  assert.ok(!fs.existsSync(draft));
});

// Sesión 07e377ae (renova365, 2026-11-12): el manifiesto del api llegó de otra rama con un campo que
// el arnés no conoce. Ninguna etapa corría, la propuesta de ajuste fallaba con ese mismo archivo y
// /arnes:init --ajustar tampoco abría el guard: no había forma de arreglarlo desde la sesión. Un campo
// desconocido ya no invalida nada (manifest.test.js); esto queda para el manifiesto roto de verdad.
function carpetaConManifiestoInvalido() {
  const root = h.tmp('ajuste-invalido');
  const ws = { ...h.workspace({ name: 'api' }), riskPaths: 'src/auth/**' };
  h.repo(path.join(root, 'api'), { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api', ws), 'src/a.ts': 'a\n' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'c', repos: [{ path: 'api' }] }));
  return root;
}
const MANIFIESTO = path.join('api', '.claude', 'harness.json');

test('un manifiesto inválido no deja la sesión sin salida: las etapas dicen cómo proponer el arreglo, y la propuesta y el «sí» lo arreglan sin tocar el archivo', () => {
  const root = carpetaConManifiestoInvalido();
  const aviso = say(root, 'arregla la vista de pendientes').out.hookSpecificOutput.additionalContext;
  assert.match(aviso, /^arnes: la configuración del proyecto no es válida, y ninguna etapa corre hasta arreglarla:\n- .*workspaces\[0\]\.riskPaths: debe ser array\nLéela con Read o con node "[^"]+\/lib\/manifest\.js" show <archivo>\. Para cambiarla usa node "[^"]+\/ajuste\.js": propone/);
  const start = h.run('plan-state.js', ['start', '--detail', 'vista de pendientes', '--en-checkout'], { cwd: root });
  assert.equal(start.status, 2);
  assert.match(start.stderr, /^manifiesto inválido:\n.*workspaces\[0\]\.riskPaths: debe ser array\nsiguiente: ese archivo es configuración del proyecto .* corre node "[^"]+\/ajuste\.js" propone --archivo/m);
  assert.ok(denied(edit(root, MANIFIESTO)), 'sin aprobación sigue protegido');
  const before = fs.readFileSync(path.join(root, MANIFIESTO), 'utf8');
  const { second, draft } = proposeChange(root, (d) => void (d.workspaces[0].riskPaths = ['src/auth/**']), MANIFIESTO);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(draft, path.join(root, '.tmp', 'harness', 'ajuste', 'api.json').split(path.sep).join('/'), 'el borrador va en la carpeta, con el nombre del repo');
  assert.ok(!denied(tool(root, 'Edit', draft)), 'en una carpeta, el borrador también se edita');
  assert.match(second.stdout, /^- api\/\.claude\/harness\.json$/m);
  stop(root);

  say(root, 'sí');
  const a = ajuste(root, ['aprueba']);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(fs.readFileSync(path.join(root, MANIFIESTO), 'utf8'), before, 'el archivo no se toca');
  assert.equal(h.run('plan-state.js', ['start', '--detail', 'vista de pendientes', '--en-checkout'], { cwd: root }).status, 0, 'y el arnés vuelve a correr');
});

test('/arnes:init --ajustar abre el manifiesto inválido de un repo de la carpeta: el guard mira la timeline de la carpeta, donde init lo anota', () => {
  const root = carpetaConManifiestoInvalido();
  assert.ok(denied(edit(root, MANIFIESTO)));
  assert.equal(h.run('lib/timeline.js', ['start', 'init', '--detail', 'ajuste'], { cwd: root }).status, 0);
  assert.ok(!denied(edit(root, MANIFIESTO)));
});
