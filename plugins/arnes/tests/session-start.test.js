'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');

function folder() {
  const root = h.tmp('start');
  const api = path.join(root, 'api');
  h.repo(api, { '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', stack: 'nestjs', riskPaths: ['prisma/**'] })), 'a.ts': 'a\n' });
  h.repo(path.join(root, 'front'), { '.claude/harness.json': h.repoManifest('front', h.workspace({ name: 'front', stack: 'nextjs' })) });
  h.git(path.join(root, 'front'), 'checkout', '-q', '-b', 'feature/x');
  h.repo(path.join(root, 'legacy'), { 'composer.json': '{}' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: ['api', 'front', 'legacy'].map((p) => ({ path: p })) }));
  return { root, api };
}

const start = (cwd, opts = {}) => h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', cwd }, opts);
const text = (r) => r.out.hookSpecificOutput.additionalContext;

test('con una composición resume cada repo: rama, árbol sucio, stack y no adoptables', () => {
  const { root, api } = folder();
  fs.appendFileSync(path.join(api, 'a.ts'), 'b\n');
  h.write(api, 'nuevo.ts', 'x\n');
  const r = start(path.join(api));
  assert.equal(r.status, 0);
  assert.equal(r.out.hookSpecificOutput.hookEventName, 'SessionStart');
  const t = text(r);
  assert.match(t, /^arnes · carpeta · carpeta con 3 repo\(s\)\n/);
  assert.doesNotMatch(t, /raíz|\.js\b/, 'sin rutas ni nombres de scripts');
  assert.match(t, /- api \(api\) · rama main · 2 archivo\(s\) sin commitear · nestjs\n/);
  assert.match(t, /- front \(front\) · rama feature\/x · limpio · nextjs · sin riskPaths/);
  assert.match(t, /- legacy \(legacy\) · rama main · no adoptable todavía/);
  assert.match(t, /Protocolo del arnés:/);
  assert.match(t, /La verificación va antes de entregar, no después de cada retoque/);
  assert.match(t, /revisa el cambio/);
  assert.doesNotMatch(t, /\/arnes:(verify|review|build)\b/, 'las skills que carga el modelo no se nombran');
  assert.match(t, /los integra la persona con \/arnes:worktree integrate <slug>, y entrega con \/arnes:ship/);
  assert.doesNotMatch(t, /gate-flag\.js write/, 'el protocolo no manda a escribir la bandera a mano');
  assert.match(t, /nunca que sea correcto en el negocio/);
  assert.ok(t.split('\n').length <= 40, `${t.split('\n').length} líneas`);
});

test('las cinco decisiones más recientes de docs/decisions de los repos, con su título', () => {
  const { root, api } = folder();
  for (let d = 1; d <= 6; d++) h.write(api, `docs/decisions/2026-10-0${d}-decision-${d}.md`, d === 6 ? '# Bandera por workspace\n' : 'sin título\n');
  h.write(path.join(root, 'front'), 'docs/decisions/2026-10-09-contrato-dto.md', '# Contrato DTO en el front\n');
  h.write(api, 'docs/decisions/notas-sueltas.md', 'no sigue el formato\n');
  const t = text(start(root));
  const lines = t.split('\n');
  const i = lines.indexOf('Decisiones recientes:');
  assert.deepEqual(lines.slice(i + 1, i + 6), [
    '- 2026-10-09 front: Contrato DTO en el front',
    '- 2026-10-06 api: Bandera por workspace',
    '- 2026-10-05 api: decision 5',
    '- 2026-10-04 api: decision 4',
    '- 2026-10-03 api: decision 3',
  ]);
  assert.ok(!t.includes('decision 2'), 'solo cinco');
});

// Desde la 0.9.0 un ajuste aprobado vive fuera del árbol (lib/ajustes.js): la carpeta de decisiones
// sale de la configuración efectiva, no del archivo.
test('la carpeta de decisiones sale de la configuración efectiva: un ajuste guardado de memory.notes cuenta', () => {
  const ajustes = require('../scripts/lib/ajustes.js');
  const { root, api } = folder();
  const base = JSON.parse(fs.readFileSync(path.join(api, '.claude', 'harness.json'), 'utf8'));
  ajustes.record(api, { detalle: 'notas en docs/adr', ops: ajustes.diff(base, { ...base, memory: { notes: 'docs/adr' } }) }, base);
  h.write(api, 'docs/adr/2026-10-01-desde-el-ajuste.md', '# Decisión en la carpeta del ajuste\n');
  const t = text(start(root));
  assert.match(t, /^- 2026-10-01 api: Decisión en la carpeta del ajuste$/m);
});

test('con muchos workspaces nunca pasa de 40 líneas', () => {
  const dir = h.tmp('start-mono');
  const wss = Array.from({ length: 50 }, (_, i) => h.workspace({ name: `pkg-${i}`, path: `packages/p${i}`, git: '../..' }));
  h.repo(dir, { '.claude/harness.json': h.repoManifest('mono', ...wss) });
  const t = text(start(dir));
  assert.ok(t.split('\n').length <= 40, `${t.split('\n').length} líneas`);
  assert.match(t, /- … y \d+ workspace\(s\) más/);
});

test('sin manifiesto dice cómo crearlo y no inventa nada', () => {
  const t = text(start(h.tmp('start-nada')));
  assert.match(t, /^arnes: este proyecto todavía no tiene la configuración del arnés\./);
  assert.match(t, /\/arnes:init/);
  assert.doesNotMatch(t, /Protocolo|rama/);
});

test('con un manifiesto inválido lo dice y no inyecta el protocolo', () => {
  const dir = h.tmp('start-mal');
  h.repo(dir, { '.claude/harness.json': '{"version": 1, "name": "x", "workspaces": []}' });
  const t = text(start(dir));
  assert.match(t, /la configuración del arnés no es válida/);
  assert.match(t, /necesita al menos 1/);
  assert.doesNotMatch(t, /Protocolo/);
});

// 9ad32965 (renova365, 2026-12): un merge dejó marcas de conflicto en el harness.json y el arnés se
// apagó. Desde la 0.9.0 se usa la versión del último commit: una línea, sin alarma, y el comando que la
// junta va para el modelo. Un ajuste aprobado que no se aplica en esta rama, también una línea.
test('una configuración que no se lee se usa del último commit y se dice en una línea, sin alarma; un ajuste saltado, otra', () => {
  const ajustes = require('../scripts/lib/ajustes.js');
  const dir = path.join(h.tmp('start-head'), 'api');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'a.ts': 'a\n' });
  text(start(dir)); // la migración de la 0.9.0 corre aquí y queda marcada
  const file = path.join(dir, '.claude', 'harness.json');
  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sin = JSON.parse(JSON.stringify(base));
  delete sin.workspaces[0].commands;
  ajustes.record(dir, { detalle: 'sin comandos', ops: ajustes.diff(base, sin) }, base);
  fs.writeFileSync(file, `<<<<<<< HEAD\n${fs.readFileSync(file, 'utf8')}=======\n{}\n>>>>>>> otra\n`);
  const t = text(start(dir));
  assert.match(t, /^arnes · api · repo$/m, 'el arnés arranca entero');
  assert.match(t, /Protocolo del arnés:/);
  assert.match(t, /^- la configuración de api no se puede usar \(¿un conflicto de git\?\): uso la del último commit y todo corre igual\. Si está en conflicto, node "[^"]+\/ajuste\.js" resuelve la junta; si no, git restore la devuelve a la del commit$/m);
  assert.match(t, /^- un ajuste aprobado no se aplica en esta rama y se salta \(\d{4}-\d{2}-\d{2} · sin comandos: se salta, con él la configuración no valida .*\); lo demás corre igual$/m);
  assert.doesNotMatch(t, /no es válida|no verifica nada|ninguna etapa corre/, 'sin alarma');
});

test('el protocolo dice que lo aprobado vale sin tocar el archivo, y no que el arnés lleva la configuración a cada worktree', () => {
  const t = text(start(folder().root));
  assert.match(t, /^1\. Manda la configuración de cada repo: .* Lo aprobado vale encima del archivo, en el checkout y sus worktrees, sin tocarlo ni pedirle git a la persona\.$/m);
  assert.doesNotMatch(t, /la lleva a cada worktree|la trae de vuelta/);
});

// 00bc2ebe, bfbe00f5 y 209155c4 (2026-12): una sesión lanzó a otra con use_worktree y la hija nació en un
// worktree de la app con nombre al azar; la rama del pedido salió feature/loving-neumann-a3ef72. El
// worktree del pedido lo abre el arnés. El protocolo lo lee el modelo en cada arranque: no crece.
test('el protocolo dice que al lanzar otra sesión no se pide worktree, sin crecer', () => {
  const { PROTOCOL } = require('../scripts/hooks/session-start.js');
  const t = text(start(folder().root));
  assert.match(t, /^2\. .* Su worktree lo abre el arnés: al lanzar otra sesión, no le pidas worktree \(use_worktree\)\.$/m);
  // Al acortar el 3 no se pierde el «solo si»: la marca la escribe la verificación solo si todo pasa.
  assert.match(t, /^3\. .* la escribe ella solo si todo pasa, nunca a mano\.$/m);
  assert.ok(PROTOCOL.join('\n').length <= 1553, `el protocolo mide ${PROTOCOL.join('\n').length}; medía 1553 antes de la línea`);
});

// renova365, 2026-11-17 y 18: el api traía allowedExceptions en main, y cada worktree nuevo nacía con
// el arnés apagado. Un campo de más se dice en una línea, y el arnés corre con lo que sí conoce.
test('con un campo que el arnés no conoce arranca igual, y lo dice en una línea con el repo y el campo', () => {
  const root = h.tmp('start-campo');
  const ws = { ...h.workspace({ name: 'api', stack: 'nestjs' }), allowedExceptions: [{ command: 'bash tools/ensayo.sh' }] };
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api', ws), 'a.ts': 'a\n' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }] }));
  const t = text(start(root));
  assert.match(t, /^arnes · carpeta · carpeta con 1 repo\(s\)\n/);
  assert.match(t, /^- la configuración de api trae campos que este arnés no conoce \(allowedExceptions\): los ignora, y lo demás corre igual$/m);
  assert.match(t, /- api \(api\) · rama main · limpio · nestjs/);
  assert.match(t, /Protocolo del arnés:/);
  assert.equal(h.run('plan-state.js', ['start', '--detail', 'vista de pendientes', '--en-checkout'], { cwd: root }).status, 0, 'y las etapas corren');
});

test('usa el cwd del evento, no el del proceso ni CLAUDE_PROJECT_DIR', () => {
  const { api } = folder();
  const r = start(api, { cwd: h.tmp('otro'), env: { CLAUDE_PROJECT_DIR: h.tmp('otro-mas') } });
  assert.match(text(r), /^arnes · carpeta/);
});

// ---------- worktrees del registro ----------

test('no recuerda lo que dejaron otras sesiones: ni worktrees sin integrar, ni otras sesiones abiertas', () => {
  const dir = h.tmp('start-wt');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'a.ts': 'a\n' });
  h.git(dir, 'checkout', '-q', '-b', 'feature/x');
  h.isolatedDev(dir, 'viejo1');
  const t = text(start(dir));
  assert.doesNotMatch(t, /Worktrees sin integrar|agent-viejo1|Issues abiertos|Aviso: hay/, 'olvidar una sesión es parte del trabajo');
  assert.match(t, /^Protocolo del arnés:$/m);
});

// ---------- sesión concurrente ----------

const as = (cwd, session, pid, event = 'SessionStart') =>
  h.hook('session-start', { hook_event_name: event, source: 'startup', session_id: session, cwd }, { env: { CLAUDE_PID: pid == null ? '' : String(pid) } });
const lockPath = (dir, session) => path.join(dir, '.tmp', 'harness', 'sessions', `${session}.json`);

test('otra sesión activa en el mismo proyecto: cada una deja su lock y no se avisa; SessionEnd suelta el lock', () => {
  const { root, api } = folder();
  const a = as(root, 'sesion-a', process.pid);
  assert.doesNotMatch(text(a), /Aviso: hay otra sesión/);
  const lock = JSON.parse(fs.readFileSync(lockPath(root, 'sesion-a'), 'utf8'));
  assert.equal(lock.pid, process.pid);
  assert.equal(lock.session, 'sesion-a');
  assert.equal(lock.cwd, root.split(path.sep).join('/'));
  assert.ok(!Number.isNaN(Date.parse(lock.at)));

  const b = text(as(api, 'sesion-b', process.ppid));
  assert.doesNotMatch(b, /Aviso: hay otra sesión|claude --worktree/, 'la otra sesión no es asunto de esta: si pide código, el plan la lleva a su worktree');
  assert.ok(fs.existsSync(lockPath(root, 'sesion-a')) && fs.existsSync(lockPath(root, 'sesion-b')), 'los dos locks, que lee lib/sesiones.js');

  const end = as(root, 'sesion-a', process.pid, 'SessionEnd');
  assert.equal(end.status, 0);
  assert.equal(end.out, null);
  assert.ok(!fs.existsSync(lockPath(root, 'sesion-a')));
});

// Un pid sin proceso, probado como lo prueba SessionStart (process.kill(pid, 0) con ESRCH). El pid de
// un hijo que ya salió no sirve: Windows lo reusa enseguida, y el test fallaba de vez en cuando. Se
// busca desde arriba, donde no llegan los pids de una máquina normal.
function deadPid() {
  for (let pid = 4194300; pid > 4096; pid -= 4) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') return pid;
    }
  }
  throw new Error('no encontré un pid sin proceso');
}

test('un lock de un proceso que ya no existe, o de más de 24 h, se borra sin avisar; sin pid vale por su fecha', () => {
  const dir = h.tmp('start-lock');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api') });
  const dead = deadPid();
  const at = new Date().toISOString();
  h.write(dir, '.tmp/harness/sessions/muerta.json', JSON.stringify({ pid: dead, cwd: 'x', at }));
  h.write(dir, '.tmp/harness/sessions/vieja.json', JSON.stringify({ pid: process.pid, cwd: 'x', at: '2020-01-01T00:00:00.000Z' }));
  h.write(dir, '.tmp/harness/sessions/rota.json', 'no es json');
  assert.doesNotMatch(text(as(dir, 'nueva', process.ppid)), /Aviso/);
  for (const s of ['muerta', 'vieja', 'rota']) assert.ok(!fs.existsSync(lockPath(dir, s)), `${s} borrado`);
  h.write(dir, '.tmp/harness/sessions/sin-pid.json', JSON.stringify({ pid: null, cwd: 'otra/carpeta', at }));
  as(dir, 'nueva', null);
  assert.ok(fs.existsSync(lockPath(dir, 'sin-pid')), 'sin pid, el lock vale por su fecha y se queda');
});

test('un lock con el mismo pid es de esta misma sesión (un /clear cambia el session_id): no avisa', () => {
  const dir = h.tmp('start-clear');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api') });
  as(dir, 'antes', process.pid);
  assert.doesNotMatch(text(as(dir, 'despues', process.pid)), /Aviso/);
  assert.ok(!fs.existsSync(lockPath(dir, 'antes')));
});

test('SessionStart anota la superficie de la sesión en la timeline y en el informe de la sesión', () => {
  const dir = h.tmp('start-superficie');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api') });
  const env = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', TERM_PROGRAM: 'vscode', CLAUDE_CODE_SESSION_ATTENDED: '1', CLAUDE_CODE_CHILD_SESSION: '0' };
  h.hook('session-start', { hook_event_name: 'SessionStart', source: 'resume', session_id: 'abc-123', cwd: dir }, { env });
  const note = fs.readFileSync(path.join(dir, '.tmp', 'harness', 'timeline.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.stage === 'sesion');
  assert.equal(note.result, 'superficie');
  assert.equal(note.detail, 'resume · CLAUDE_CODE_ENTRYPOINT=claude-vscode · TERM_PROGRAM=vscode · CLAUDE_CODE_SESSION_ATTENDED=1 · CLAUDE_CODE_CHILD_SESSION=0');
  const informes = path.join(dir, '.tmp', 'harness', 'informes');
  const md = fs.readFileSync(path.join(informes, 'sesion-actual.md'), 'utf8');
  assert.match(md, /^# Sesión abc-123$/m);
  assert.match(md, /^- CLAUDE_CODE_ENTRYPOINT: claude-vscode\n- TERM_PROGRAM: vscode\n- CLAUDE_CODE_SESSION_ATTENDED: 1\n- CLAUDE_CODE_CHILD_SESSION: 0$/m);
});

test('el informe de la sesión es uno solo, que cada arranque sobrescribe, y los de versiones anteriores se van', () => {
  const dir = h.tmp('start-informe');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api') });
  h.write(dir, '.tmp/harness/informes/sesion-101500.md', 'viejo\n');
  h.write(dir, '.tmp/harness/informes/build-101600.md', 'de un issue\n');
  for (const id of ['uno', 'dos']) h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: id, cwd: dir });
  const informes = path.join(dir, '.tmp', 'harness', 'informes');
  assert.deepEqual(fs.readdirSync(informes).sort(), ['build-101600.md', 'sesion-actual.md']);
  assert.match(fs.readFileSync(path.join(informes, 'sesion-actual.md'), 'utf8'), /^# Sesión dos$/m);
  assert.doesNotMatch(h.run('issues.js', ['unknown'], { cwd: dir }).stdout, /sesion-/, 'cerrar no lo nombra');
});

// La poda al arrancar en el checkout principal (paso 1.7, 2026-12-14): sale del almacén lo que ya trae el
// HEAD del principal (sin origin, solo él). En un worktree no corre. No se le dice nada a la persona: una
// nota en la timeline.
test('al arrancar en el checkout principal se poda el almacén contra su HEAD; en un worktree, no', () => {
  const ajustes = require('../scripts/lib/ajustes.js');
  const dir = h.tmp('start-poda');
  h.repo(dir, { '.gitignore': '.tmp/\n.claude/worktrees/\n', '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', riskPaths: ['a/**', 'b/**'] })) });
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const store = () => ajustes.save(dir, { ajustes: [
    { fecha: '2026-12-14T10:00:00.000Z', detalle: 'zona b', local: false, ops: [{ op: 'add', path: at, value: ['b/**'] }] },
    { fecha: '2026-12-14T11:00:00.000Z', detalle: 'zona c', local: false, ops: [{ op: 'add', path: at, value: ['c/**'] }] },
  ] });
  store();
  const wt = h.nativeWorktree(dir, 'pedido');
  start(wt);
  assert.equal(ajustes.load(dir).ajustes.length, 2, 'en un worktree no poda');
  const r = start(dir);
  assert.equal(r.status, 0);
  assert.doesNotMatch(text(r), /zona b|pod/, 'no se le dice a la persona');
  assert.deepEqual(ajustes.load(dir).ajustes.map((x) => x.detalle), ['zona c']);
  const note = require('../scripts/lib/timeline.js').read(dir).filter((e) => e.stage === 'ajuste' && e.result === 'podado');
  assert.equal(note.length, 1);
  assert.match(note[0].detail, /zona b/);
  assert.equal(h.git(dir, 'status', '--porcelain'), '', 'no escribe en el árbol');
});
