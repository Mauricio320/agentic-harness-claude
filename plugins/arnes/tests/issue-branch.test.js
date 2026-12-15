'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tl = require('../scripts/lib/timeline.js');
const { slugOf } = require('../scripts/issue-branch.js');
const h = require('./helpers.js');

const PLAN = '# Plan: CRUD de Talleres con inscripción\n\nIssue: #7\n\n## Workspaces y orden\n1. api: endpoints\n2. front: la vista\n\n## Criterios de aceptación\n- C1 listar\n';

// Carpeta con api y front, cada uno clonado de su origen bare, en main; y en cada origen un commit
// más que el clon todavía no tiene: el main local va atrás.
function folder() {
  const root = h.tmp('ib');
  const remotes = h.tmp('ib-origen');
  for (const name of ['api', 'front']) {
    const seed = path.join(remotes, `${name}-semilla`);
    h.repo(seed, { '.claude/harness.json': h.repoManifest(name, h.workspace({ name, defaultBranch: 'main' })), '.gitignore': '.tmp/\n', 'src/a.ts': 'a\n' });
    const bare = path.join(remotes, `${name}.git`);
    h.git(remotes, 'clone', '-q', '--bare', seed, bare);
    h.git(root, 'clone', '-q', bare, name);
    h.git(path.join(root, name), 'config', 'core.autocrlf', 'false');
    h.write(seed, 'src/nuevo.ts', 'de otro\n');
    h.commitAll(seed, 'trabajo de otra persona');
    h.git(seed, 'push', '-q', bare, 'main');
  }
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'c', repos: [{ path: 'api' }, { path: 'front' }], integration: { branchPrefix: 'feature/' } }));
  h.write(root, '.tmp/harness/plan.md', PLAN);
  return root;
}

const ib = (root, ...args) => h.run('issue-branch.js', args, { cwd: root });
const at = (root, ws, ...args) => h.git(path.join(root, ws), ...args);
const branch = (root, ws) => at(root, ws, 'rev-parse', '--abbrev-ref', 'HEAD');
const plan = (root) => fs.readFileSync(path.join(root, '.tmp', 'harness', 'plan.md'), 'utf8');
const NAME = 'feature/crud-talleres-inscripcion';

test('el nombre sale del título del plan: sin tildes, en kebab-case, hasta cuatro palabras que digan algo', () => {
  assert.equal(slugOf('# Plan: CRUD de Talleres con inscripción y más cosas\n'), 'crud-talleres-inscripcion-cosas');
  assert.equal(slugOf('# Plan: centros de costo en las líneas de asiento\n'), 'centros-costo-lineas-asiento');
  assert.equal(slugOf('# Plan: de la\n'), 'de-la', 'si no queda ninguna, las que haya');
  assert.equal(slugOf('sin título'), 'issue');
});

test('en main limpio: fetch, main adelantado a origin/main y la misma rama del issue en todos los repos', () => {
  const root = folder();
  assert.equal(ib(root, 'check').status, 0);
  const r = ib(root, 'create');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const ws of ['api', 'front']) {
    assert.equal(branch(root, ws), NAME);
    assert.equal(at(root, ws, 'rev-parse', 'main'), at(root, ws, 'rev-parse', 'origin/main'), 'main al día');
    assert.equal(at(root, ws, 'rev-parse', 'HEAD'), at(root, ws, 'rev-parse', 'origin/main'), 'la rama nace de main fresco');
  }
  assert.match(r.stdout, /api: main adelantada 1 commit\(s\) hasta origin\/main\napi: crea feature\/crud-talleres-inscripcion desde main/);
  assert.match(plan(root), /^# Plan: CRUD de Talleres con inscripción\nRama: feature\/crud-talleres-inscripcion, creada al aprobar el plan en api, front\n/);
  const note = tl.read(root).find((e) => e.result === 'rama');
  assert.deepEqual([note.stage, note.detail], ['plan', `${NAME} en api, front`]);
  assert.match(ib(root, 'create').stdout, /api: reutiliza feature\/crud-talleres-inscripcion \(ya es la actual\)/);
});

test('en main con cambios sin commitear: crea la rama igual, con los cambios, pero no adelanta main', () => {
  const root = folder();
  fs.appendFileSync(path.join(root, 'api', 'src/a.ts'), 'a medias\n');
  const before = at(root, 'api', 'rev-parse', 'main');
  const r = ib(root, 'create');
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /api: main tiene 1 archivo\(s\) sin commitear: no lo adelanto, y la rama nueva se los lleva/);
  assert.equal(branch(root, 'api'), NAME);
  assert.equal(at(root, 'api', 'rev-parse', 'main'), before, 'main no se movió');
  assert.match(at(root, 'api', 'status', '--porcelain'), /src\/a\.ts/, 'los cambios viajaron a la rama');
  assert.equal(at(root, 'front', 'rev-parse', 'HEAD'), at(root, 'front', 'rev-parse', 'origin/main'), 'el repo limpio sí se adelanta');
});

test('en otra rama: check hace la pregunta con recomendación y create no la mueve sin el sí', () => {
  const root = folder();
  at(root, 'api', 'switch', '-q', '-c', 'feature/x');
  let r = ib(root, 'check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /pregunta: Estás en feature\/x\. Recomiendo crear feature\/crud-talleres-inscripcion desde main actualizado para este issue; la alternativa es construirlo aquí mismo, en feature\/x, si este pedido es continuación de ese trabajo\./);
  r = ib(root, 'create');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /api: está en feature\/x, no en main: no la muevo sin el sí de la persona/);
  assert.equal(branch(root, 'api'), 'feature/x');
  const note = tl.read(root).filter((e) => e.result === 'rama').pop();
  assert.deepEqual([note.detail, note.faltan], [`${NAME} en front`, ['api']], 'la nota dice dónde no quedó');

  const todos = folder();
  for (const ws of ['api', 'front']) at(todos, ws, 'switch', '-q', '-c', 'feature/x');
  assert.equal(ib(todos, 'create').status, 1);
  const ninguno = tl.read(todos).filter((e) => e.result === 'rama').pop();
  assert.deepEqual([ninguno.detail, ninguno.faltan], [`${NAME} en ningún workspace`, ['api', 'front']], 'sin rama en ninguno, la nota igual queda');
});

test('un repo sin remoto en otra rama se queda en ella sin preguntar, aun con --desde-otra: su main local va atrás', () => {
  const root = folder();
  at(root, 'front', 'remote', 'remove', 'origin');
  at(root, 'front', 'switch', '-q', '-c', 'feature/x');
  fs.appendFileSync(path.join(root, 'front', 'src/a.ts'), 'a medias\n');
  const c = ib(root, 'check');
  assert.equal(c.status, 0, c.stdout);
  assert.match(c.stdout, /^front: en feature\/x · por defecto main · 1 archivo\(s\) sin commitear · sin remoto origin\n {2}se construye en feature\/x: el repo no tiene remoto, y main local no sirve de base$/m);
  assert.doesNotMatch(c.stdout, /pregunta:/);
  assert.match(c.stdout, new RegExp(`^rama del issue: ${NAME}, feature/x$`, 'm'));
  for (const args of [['create'], ['create', '--desde-otra']]) {
    const r = ib(root, ...args);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /^front: se queda en feature\/x: el repo no tiene remoto, y main local no sirve de base$/m);
    assert.equal(branch(root, 'front'), 'feature/x');
    assert.match(at(root, 'front', 'status', '--porcelain'), /src\/a\.ts/, 'no toca lo que había');
  }
  assert.equal(branch(root, 'api'), NAME, 'el que tiene remoto sigue el camino de siempre');
  const note = tl.read(root).filter((e) => e.result === 'rama').pop();
  assert.deepEqual([note.detail, note.faltan], [`${NAME} en api, feature/x en front`, undefined]);
  assert.match(plan(root), new RegExp(`^Rama: ${NAME}, creada al aprobar el plan en api; feature/x en front: el repo no tiene remoto, se queda en la rama del checkout$`, 'm'));
  const rec = fs.readdirSync(path.join(root, '.tmp', 'harness', 'issues')).map((f) => JSON.parse(fs.readFileSync(path.join(root, '.tmp', 'harness', 'issues', f), 'utf8')));
  assert.deepEqual(rec.flatMap((r) => r.branches || []).map((b) => b.branch), [NAME], 'la rama que se queda es de la persona: el registro no la anota');
});

test('con el sí a la recomendación: desde otra rama limpia, rama nueva desde main al día; con cambios sin commitear, no sigue', () => {
  const root = folder();
  at(root, 'api', 'switch', '-q', '-c', 'feature/x');
  fs.appendFileSync(path.join(root, 'api', 'src/a.ts'), 'a medias\n');
  let r = ib(root, 'create', '--desde-otra');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /api: feature\/x tiene 1 archivo\(s\) sin commitear y la carpeta no es un repo de git\. Lo primero: hazla repo de carpeta, que deja el checkout intacto y lleva el issue a un worktree nuevo: la persona, en una terminal en .+, corre git init y commitea \.gitignore \(que ignore los repos de adentro, \/\.tmp\/ y \/\.claude\/worktrees\/\), CLAUDE\.md, \.claude\/harness\.json y \.claude\/settings\.json\. Si no, commitéalos o guárdalos \(git stash\) antes; git se los llevaría a la rama nueva\. No sigo/, 'la carpeta no es repo: primero hacerla repo de carpeta, después commit o stash');
  assert.equal(branch(root, 'api'), 'feature/x');
  h.git(root, 'init', '-q');
  r = ib(root, 'create', '--desde-otra');
  assert.match(r.stdout, /api: feature\/x tiene 1 archivo\(s\) sin commitear: commitéalos o guárdalos \(git stash\) antes; git se los llevaría a la rama nueva\. No sigo/, 'con la carpeta ya repo, commit o stash, como siempre');
  assert.doesNotMatch(r.stdout, /repo de carpeta/);
  fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
  at(root, 'api', 'checkout', '--', 'src/a.ts');
  r = ib(root, 'create', '--desde-otra');
  assert.equal(r.status, 0, r.stdout);
  assert.equal(branch(root, 'api'), NAME);
  assert.equal(at(root, 'api', 'rev-parse', 'HEAD'), at(root, 'api', 'rev-parse', 'origin/main'));
  assert.equal(at(root, 'api', 'rev-parse', 'main'), at(root, 'api', 'rev-parse', 'origin/main'), 'main local al día');
  assert.match(r.stdout, /api: main local al día con origin\/main\napi: crea feature\/crud-talleres-inscripcion desde origin\/main/);
  assert.equal(at(root, 'api', 'rev-parse', 'feature/x'), at(root, 'api', 'rev-parse', 'main~1'), 'feature/x queda como estaba');
});

test('con la alternativa: se queda en su rama, avisa si va atrás de main y lo anota en el plan', () => {
  const root = folder();
  at(root, 'api', 'switch', '-q', '-c', 'feature/x');
  const r = ib(root, 'stay');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /api: feature\/x va 1 commit\(s\) atrás de origin\/main; tráelos con \/arnes:sync/);
  assert.equal(branch(root, 'api'), 'feature/x');
  assert.match(plan(root), /^Rama: feature\/x en api, main en front: la persona eligió construir en la rama actual/m);
});

test('behind, al empezar plan y sin plan todavía: fetch y una línea por rama atrás de origin, sin pull', () => {
  const root = folder();
  fs.rmSync(path.join(root, '.tmp', 'harness', 'plan.md'));
  at(root, 'front', 'switch', '-q', '-c', 'feature/x');
  const before = at(root, 'front', 'rev-parse', 'HEAD');
  const r = ib(root, 'behind');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: main va 1 commit\(s\) atrás de origin\/main; la rama del issue saldrá de origin\/main al aprobar el plan$/m);
  assert.match(r.stdout, /^front: feature\/x va 1 commit\(s\) atrás de origin\/main; \/arnes:sync los trae antes de seguir$/m);
  assert.equal(at(root, 'front', 'rev-parse', 'HEAD'), before, 'no hace pull');
  assert.notEqual(at(root, 'api', 'rev-parse', 'main'), at(root, 'api', 'rev-parse', 'origin/main'), 'tampoco adelanta main');
  at(root, 'front', 'merge', '-q', '--ff-only', 'origin/main');
  at(root, 'api', 'merge', '-q', '--ff-only', 'origin/main');
  const ok = ib(root, 'behind');
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /todas las ramas al día con origin/);
});

// La carpeta hecha repo de carpeta y la sesión nacida en un worktree de la app de escritorio: nombre al
// azar y rama claude/<nombre>, como en 00bc2ebe, bfbe00f5 y 209155c4 (2026-12). SessionStart trae api y
// front en feature/<nombre>; el plan escrito y respondido por la persona.
function appWorktree() {
  const root = folder();
  h.repo(root, { '.gitignore': '/api/\n/front/\n/.tmp/\n/.claude/worktrees/\n' });
  const wt = h.nativeWorktree(root, 'loving-neumann-a3ef72', 'claude/loving-neumann-a3ef72');
  h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-app', cwd: wt });
  h.write(wt, '.tmp/harness/plan.md', PLAN);
  for (const e of [{ event: 'start', stage: 'plan' }, { event: 'end', stage: 'plan', result: 'ok' }, h.answer()]) tl.append(wt, e);
  return { root, wt };
}
const OLD = 'feature/loving-neumann-a3ef72';

test('en un worktree de carpeta que abrió la app, check dice que la rama pasa al nombre del plan, y aprobar la renombra en cada repo traído', () => {
  const { root, wt } = appWorktree();
  for (const ws of ['api', 'front']) assert.equal(branch(wt, ws), OLD);
  const c = ib(wt, 'check');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.match(c.stdout, new RegExp(`^api: estás en el worktree loving-neumann-a3ef72, en la rama ${OLD}; al aprobar pasa a ${NAME}, que es la rama del issue; no creo otra$`, 'm'));
  assert.match(c.stdout, new RegExp(`^rama del issue: ${NAME}$`, 'm'));
  const r = h.run('plan-state.js', ['approve'], { cwd: wt });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const ws of ['api', 'front']) {
    assert.match(r.stdout, new RegExp(`^${ws}: la rama pasa de ${OLD} a ${NAME}, la rama del issue; todavía no se subió$`, 'm'));
    assert.equal(branch(wt, ws), NAME);
  }
  assert.doesNotMatch(r.stdout, /al aprobar pasa a/, 'ya se aprobó');
  assert.equal(branch(root, 'api'), 'main', 'el checkout principal no se mueve');
});

test('en un worktree de carpeta que abrió la app, una rama ya subida se queda y lo dice; la otra pasa al nombre del plan, y el registro sigue a cada una', () => {
  const { root, wt } = appWorktree();
  at(wt, 'api', 'push', '-q', '-u', 'origin', OLD);
  const r = h.run('plan-state.js', ['approve'], { cwd: wt });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^api: la rama ${OLD} ya está en origin; no la renombro a ${NAME}, para no dejar colgada la que se subió$`, 'm'));
  assert.match(r.stdout, new RegExp(`^front: la rama pasa de ${OLD} a ${NAME}`, 'm'));
  assert.equal(branch(wt, 'api'), OLD);
  assert.equal(branch(wt, 'front'), NAME);
  assert.match(r.stdout, new RegExp(`^rama: ${OLD} en api, ${NAME} en front$`, 'm'));
  const rec = JSON.parse(fs.readFileSync(path.join(root, '.tmp', 'harness', 'issues', 'crud-talleres-inscripcion.json'), 'utf8'));
  const byRepo = Object.fromEntries(rec.branches.map((b) => [path.basename(b.repo), b.branch]));
  assert.deepEqual(byRepo, { api: OLD, front: NAME });
  assert.equal(rec.branches.length, 2, 'una rama por repo, sin la vieja de front');
});

test('en un worktree de carpeta que abrió la app, si la rama del plan ya existe en un repo, ese se queda y lo dice', () => {
  const { root, wt } = appWorktree();
  at(root, 'front', 'branch', NAME);
  const r = ib(wt, 'create');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^front: la rama ${OLD} se queda: ${NAME} ya existe en el repo$`, 'm'));
  assert.equal(branch(wt, 'front'), OLD);
  assert.equal(branch(wt, 'api'), NAME);
});

// Revisión de la etapa 4 (2026-12-15): un pedido aprobado cuya rama se quedó con el nombre viejo, porque
// el del plan ya existía, y un pedido siguiente en el mismo worktree. Esa rama es la del primero, que no se
// cerró: renombrarla al nombre del segundo se la quitaba de debajo, y su registro quedaba con una que ya no
// existe.
test('en un worktree de carpeta que abrió la app, la rama que se quedó con el nombre viejo y anota otro pedido abierto no se renombra al aprobar el siguiente', () => {
  const { root, wt } = appWorktree();
  at(root, 'front', 'branch', NAME);
  const first = h.run('plan-state.js', ['approve'], { cwd: wt });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(branch(wt, 'front'), OLD);
  h.write(wt, '.tmp/harness/plan.md', '# Plan: Reporte de asistencia\n\n## Workspaces y orden\n1. front\n');
  for (const e of [{ event: 'start', stage: 'plan' }, { event: 'end', stage: 'plan', result: 'ok' }, h.answer()]) tl.append(wt, e);
  const r = h.run('plan-state.js', ['approve'], { cwd: wt });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^front: la rama ${OLD} se queda: la usa también el pedido crud-talleres-inscripcion, que no se cerró$`, 'm'));
  assert.equal(branch(wt, 'front'), OLD);
});
