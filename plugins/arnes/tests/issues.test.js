'use strict';
// El registro de lo que el arnés crea para cada issue y su limpieza (docs/PLAN.md §7): se borra solo
// lo registrado, en orden seguro, y nada más.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { isLink, link } = require('../scripts/lib/links.js');
const { loadProject } = require('../scripts/lib/manifest.js');
const tl = require('../scripts/lib/timeline.js');
const h = require('./helpers.js');

const PLAN = '# Plan: Cobros\n\n## Workspaces y orden\n1. api\n';

// Un repo con node_modules (y un centinela), su plan aprobado y la rama del issue creada.
function repo() {
  const dir = h.tmp('issues');
  h.repo(dir, {
    '.gitignore': '.tmp/\nnode_modules\n.claude/worktrees/\n',
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })),
    'src/a.ts': 'a\n',
  });
  h.write(dir, 'node_modules/paquete/centinela.js', 'module.exports = 1;\n');
  h.write(dir, '.tmp/harness/plan.md', PLAN);
  assert.equal(h.run('issue-branch.js', ['create', '--nombre', 'cobros'], { cwd: dir }).status, 0);
  return dir;
}

const issues = (dir, ...args) => h.run('issues.js', args, { cwd: dir });
const registry = (dir) => JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'issues', 'cobros.json'), 'utf8'));
const sentinel = (dir) => fs.existsSync(path.join(dir, 'node_modules', 'paquete', 'centinela.js'));

// Un set tarifas de una versión anterior, como lo dejaba worktree-ledger.js open: su worktree con
// node_modules enlazado, su registro y su lugar en el registro del issue.
function oldSet(dir) {
  const wt = path.join(dir, '.tmp', 'harness', 'worktrees', 'api', 'tarifas');
  h.git(dir, 'worktree', 'add', '-q', '-b', 'wt/cobros/tarifas', wt, 'cobros');
  link(path.join(dir, 'node_modules'), path.join(wt, 'node_modules'));
  const posix = (p) => p.split(path.sep).join('/');
  const e = { ws: 'api', path: posix(wt), branch: 'wt/cobros/tarifas', target: 'cobros', issue: 'cobros', openedAt: new Date().toISOString(), status: 'abierto', links: [posix(path.join(wt, 'node_modules'))], copies: [], copiedDirs: [] };
  h.write(dir, '.tmp/harness/worktrees.json', JSON.stringify({ version: 1, worktrees: [e] }));
  require('../scripts/lib/issues.js').record(loadProject(dir), { sets: [{ ws: 'api', path: e.path, branch: e.branch }] });
  return wt;
}

test('el registro junta la rama del issue, el plan, los worktrees de un set viejo y los informes', () => {
  const dir = repo();
  oldSet(dir);
  const inf = h.run('informe.js', ['path', 'verify'], { cwd: dir }).stdout.match(/^informe: (.+)$/m)[1];
  fs.writeFileSync(inf, 'detalle\n');
  const r = registry(dir);
  assert.deepEqual(r.branches.map((b) => b.branch), ['cobros']);
  assert.deepEqual(r.sets.map((s) => s.branch), ['wt/cobros/tarifas']);
  assert.ok(r.files.some((f) => f.endsWith('/plan.md')) && r.files.includes(inf));
});

test('clean con un enlace vivo: quita el enlace antes de borrar y el node_modules del principal queda', () => {
  const dir = repo();
  const wt = oldSet(dir);
  assert.ok(isLink(path.join(wt, 'node_modules')));
  let r = issues(dir, 'clean', 'cobros');
  assert.match(r.stdout, /^- carpeta .*tarifas \(rama wt\/cobros\/tarifas\) · .* · se borra con su rama$/m);
  assert.match(r.stdout, /^- rama cobros en .* · se queda: es la rama del issue: se borra al cerrar, cuando llegue a su destino$/m, 'sin MR, también se cierra');
  assert.match(r.stdout, /^se liberan /m);
  assert.ok(fs.existsSync(wt), 'sin --write no toca nada');
  r = issues(dir, 'clean', 'cobros', '--write');
  assert.match(r.stdout, /borrado carpeta .*tarifas/);
  assert.ok(!fs.existsSync(wt));
  assert.ok(sentinel(dir), 'el node_modules del principal sigue');
  assert.equal(h.git(dir, 'branch', '--list', 'wt/*'), '');
  assert.equal(h.git(dir, 'branch', '--list', 'cobros'), '* cobros', 'la rama del issue se queda');
  assert.ok(!fs.existsSync(path.join(dir, '.tmp', 'harness', 'plan.md')), 'el plan registrado se borra');
});

test('una rama wt/ con commits sin integrar se queda, con el porqué', () => {
  const dir = repo();
  const wt = oldSet(dir);
  h.write(wt, 'src/t.ts', 't\n');
  h.git(wt, 'add', 'src/t.ts');
  h.git(wt, 'commit', '-q', '-m', 'trabajo sin integrar');
  const r = issues(dir, 'clean', 'cobros', '--write');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /se queda carpeta .*tarifas \(rama wt\/cobros\/tarifas\): tiene 1 commit\(s\) sin integrar en cobros/);
  assert.ok(fs.existsSync(path.join(wt, 'src', 't.ts')));
  assert.match(h.git(dir, 'branch', '--list', 'wt/*'), /wt\/cobros\/tarifas/);
});

test('nada fuera del registro se toca: lo desconocido solo se nombra', () => {
  const dir = repo();
  h.write(dir, '.tmp/e2e-viejo/clon/archivo.txt', 'de otro arnés\n');
  h.write(dir, '.tmp/harness/informes/ajeno.md', 'no registrado\n');
  const otro = h.nativeWorktree(dir, 'suelto');
  issues(dir, 'clean', 'cobros', '--write');
  assert.ok(fs.existsSync(path.join(dir, '.tmp', 'e2e-viejo', 'clon', 'archivo.txt')));
  assert.ok(fs.existsSync(path.join(dir, '.tmp', 'harness', 'informes', 'ajeno.md')));
  assert.ok(fs.existsSync(otro));
  const u = issues(dir, 'unknown');
  assert.match(u.stdout, /^no lo conozco: .*\/\.tmp\/e2e-viejo · .*; decide tú si se borra$/m);
  assert.match(u.stdout, /^no lo conozco: .*\/\.claude\/worktrees\/suelto · /m);
  assert.ok(fs.existsSync(path.join(dir, '.tmp', 'e2e-viejo')), 'unknown no borra');
});

test('el worktree nativo registrado se borra quitando antes sus enlaces; el de la sesión en curso, saliendo de él', () => {
  const dir = h.tmp('issues-nativo');
  h.repo(dir, {
    '.gitignore': '.tmp/\nnode_modules\n.claude/worktrees/\n',
    '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })),
    'src/a.ts': 'a\n',
  });
  h.write(dir, 'node_modules/paquete/centinela.js', 'module.exports = 1;\n');
  const wt = h.nativeWorktree(dir, 'cobros');
  h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd: wt });
  assert.ok(isLink(path.join(wt, 'node_modules')));
  h.write(wt, '.tmp/harness/plan.md', PLAN);
  assert.equal(h.run('issue-branch.js', ['create'], { cwd: wt }).status, 0);
  // Desde la 0.9.0 (2026-12-14) el arnés no copia el .claude/harness.json al worktree: no hay nada que
  // quitar antes de ExitWorktree.
  assert.equal(h.git(wt, 'status', '--porcelain'), '');
  assert.match(issues(wt, 'clean', 'cobros').stdout, /el worktree de esta sesión\) · .* · se borra saliendo de él/);
  const inWt = issues(wt, 'clean', 'cobros', '--write');
  assert.match(inWt.stdout, /falta carpeta .*sal de él con ExitWorktree/);
  assert.equal(h.git(wt, 'status', '--porcelain'), '');
  // Uno cambiado aquí es de la persona: cuenta como cualquier archivo, y el worktree se queda.
  fs.appendFileSync(path.join(wt, '.claude', 'harness.json'), '\n');
  const kept = issues(dir, 'clean', 'cobros', '--write');
  assert.match(kept.stdout, /se queda carpeta .*cobros: tiene cambios sin commitear \(\.claude\/harness\.json\)/, kept.stdout + kept.stderr);
  assert.ok(fs.existsSync(wt));
  h.git(wt, 'checkout', '-q', '--', '.claude/harness.json');
  const r = issues(dir, 'clean', 'cobros', '--write');
  assert.match(r.stdout, /borrado carpeta .*cobros/, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(wt));
  assert.ok(sentinel(dir), 'el node_modules del principal sigue');
  assert.match(h.git(dir, 'branch', '--list', 'cobros'), /cobros/, 'la rama del issue, con el nombre que le dio create, se queda hasta el merge');
});

test('un plan trivial dentro de un worktree nativo deja registrado el worktree y su rama, sin pasar por la rama del issue', () => {
  const dir = h.tmp('issues-trivial');
  h.repo(dir, { '.gitignore': '.tmp/\nnode_modules\n.claude/worktrees/\n', '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })), 'src/a.ts': 'a\n' });
  const wt = h.nativeWorktree(dir, 'salud');
  h.write(wt, '.tmp/harness/plan.md', '# Plan: Salud\n');
  assert.equal(h.run('informe.js', ['path', 'verify'], { cwd: wt }).status, 0);
  const r = JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'issues', 'salud.json'), 'utf8'));
  assert.equal(r.worktree.name, 'salud');
  assert.deepEqual(r.branches.map((b) => b.branch), ['worktree-salud']);
  assert.match(issues(dir, 'clean', 'salud').stdout, /^- carpeta .*\/\.claude\/worktrees\/salud · .* · se borra$/m);
});

// Un pid sin proceso, probado como lo prueba lockOf.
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

test('un worktree con el lock de una sesión que ya terminó se desenlaza, se desbloquea y se borra; con la sesión viva no se toca', () => {
  const dir = h.tmp('issues-lock');
  h.repo(dir, { '.gitignore': '.tmp/\nnode_modules\n.claude/worktrees/\n', '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })), 'src/a.ts': 'a\n' });
  h.write(dir, 'node_modules/paquete/centinela.js', 'module.exports = 1;\n');
  const wt = h.nativeWorktree(dir, 'cobros');
  h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd: wt });
  h.write(wt, '.tmp/harness/plan.md', PLAN);
  assert.equal(h.run('issue-branch.js', ['create'], { cwd: wt }).status, 0);
  h.git(dir, 'worktree', 'lock', '--reason', `claude session cobros (pid ${process.pid})`, wt);
  let r = issues(dir, 'clean', 'cobros');
  assert.match(r.stdout, new RegExp(`^- carpeta .*/cobros · .* · se queda: lo tiene abierto el proceso ${process.pid} \\(claude session cobros \\(pid ${process.pid}\\)\\); no lo toco mientras siga vivo$`, 'm'), r.stdout);
  issues(dir, 'clean', 'cobros', '--write');
  assert.ok(fs.existsSync(wt), 'con la sesión viva, no se toca');
  assert.ok(isLink(path.join(wt, 'node_modules')), 'ni se desenlaza');
  h.git(dir, 'worktree', 'unlock', wt);
  const dead = deadPid();
  h.git(dir, 'worktree', 'lock', '--reason', `claude session cobros (pid ${dead})`, wt);
  r = issues(dir, 'clean', 'cobros');
  assert.match(r.stdout, new RegExp(`/cobros · .* · se borra; estaba bloqueado por un proceso que ya no existe \\(${dead}\\), y se desbloquea$`, 'm'), r.stdout);
  r = issues(dir, 'clean', 'cobros', '--write');
  assert.match(r.stdout, /^borrado carpeta .*\/cobros$/m, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(wt));
  assert.doesNotMatch(h.git(dir, 'worktree', 'list'), /cobros/);
  assert.ok(sentinel(dir), 'el node_modules del principal sigue: se desenlazó antes del remove --force');
});

test('las referencias de MR de un issue en dos repos llevan el repo: api!586 y client!586 no son el mismo', () => {
  const { describe } = require('../scripts/lib/issues.js');
  const at = new Date().toISOString();
  const r = { slug: 'x', state: 'subido', states: [{ state: 'subido', at }], mr: [{ repo: 'C:/r/api', ref: '586' }, { repo: 'C:/r/client', ref: '586' }] };
  assert.match(describe(r), /MR api!586, client!586 esperando aprobación/);
  assert.match(describe({ ...r, mr: [{ repo: 'C:/r/api', ref: '586' }] }), /MR !586 esperando/, 'con un solo repo, como antes');
});

// H10 (2026-12-14): en academico se sube sin MR, y el estado decía «MR sin número esperando aprobación».
test('un pedido subido sin MR lo dice así, y uno fusionado que se vio en git no nombra un MR', () => {
  const { describe } = require('../scripts/lib/issues.js');
  const at = new Date(Date.now() - 3 * 86400000).toISOString();
  const r = { slug: 'notas', state: 'subido', states: [{ state: 'subido', at, detail: 'push sin MR' }], mr: [] };
  assert.equal(describe(r), 'notas: subido sin MR, desde hace 3 días');
  assert.equal(describe({ ...r, mr: undefined }), 'notas: subido sin MR, desde hace 3 días');
  const visto = { ...r, state: 'mergeado', states: [...r.states, { state: 'mergeado', at: new Date().toISOString(), detail: 'visto en git' }] };
  // Subido hace 3 días: se cierra solo cuando cumpla la semana sin tocarse, no con la próxima entrega.
  const { dayOf } = require('../scripts/lib/issues.js');
  assert.equal(describe(visto), `notas: su rama ya llegó a su destino: se cierra solo desde el ${dayOf(Date.parse(at) + 7 * 86400000)}, o ya con /arnes:cerrar notas`);
  const viejo = new Date(Date.now() - 10 * 86400000).toISOString();
  const visto2 = { ...visto, states: [{ state: 'subido', at: viejo, detail: 'push sin MR' }, { state: 'mergeado', at: new Date().toISOString(), detail: 'visto en git' }] };
  assert.equal(describe(visto2), 'notas: su rama ya llegó a su destino: se cierra solo con la próxima entrega, o ya con /arnes:cerrar notas', 'pasar a mergeado hoy no reinicia la semana');
});

// ---------- enterarse del merge por git (H9) ----------

const posix = (p) => p.split(path.sep).join('/');
const LARGO = 'uno\ndos\ntres\ncuatro\ncinco\nseis\nsiete\nocho\nnueve\ndiez\n';

// El origen bare, la semilla del equipo que fusiona en él, y el checkout principal de la persona. .tmp/ no
// se ignora, como en el repo de 35808028: git lo muestra como «?? .tmp/».
function conOrigen() {
  const base = h.tmp('issues-git');
  const seed = path.join(base, 'equipo');
  h.repo(seed, { '.gitignore': 'node_modules\n.claude/worktrees/\n', '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })), 'src/a.ts': 'a\n', 'src/largo.ts': LARGO });
  const bare = path.join(base, 'api.git');
  h.git(base, 'clone', '-q', '--bare', seed, bare);
  h.git(seed, 'remote', 'add', 'origin', bare);
  h.git(seed, 'fetch', '-q', 'origin');
  h.git(base, 'clone', '-q', '-c', 'core.autocrlf=false', bare, 'api');
  return { base, dir: path.join(base, 'api'), seed };
}

// Un pedido subido sin MR, como lo deja ship: su rama con un commit propio subida a origin, «entregado» con
// ese commit y «subido» con push sin MR. En academico se sube así (2026-12-14).
// Con dias, el commit y el registro son de hace esos días: el cierre sin preguntar espera una semana sin
// tocarse lo visto en git (2026-12-14), y los tests que lo ejercitan arman un pedido viejo.
function subido(dir, name, { worktree = false, dias = 0 } = {}) {
  return haceDias(dias, (when) => {
    const at = worktree ? h.nativeWorktree(dir, name, name) : dir;
    if (!worktree) h.git(dir, 'checkout', '-q', '-b', name, 'main');
    const sha = commit(at, `src/${name}.ts`, `${name}\n`);
    h.git(at, 'push', '-q', '-u', 'origin', name);
    if (!worktree) h.git(dir, 'checkout', '-q', 'main');
    anotar(dir, name, { branches: [{ repo: posix(dir), branch: name }], pushed: [{ repo: posix(dir), branch: name, sha }], ...(worktree ? { worktree: { path: posix(at), name, main: posix(dir), branch: name } } : {}) }, `api ${sha.slice(0, 7)}`, 'push sin MR', when);
    return at;
  });
}

// Corre fn con la fecha de hace n días en los commits que haga (git la toma del entorno) y se la pasa,
// para anotar el registro con esa fecha. Sin n, la de ahora.
function haceDias(n, fn) {
  const when = new Date(Date.now() - n * 86400000);
  if (!n) return fn(when);
  const keep = ['GIT_AUTHOR_DATE', 'GIT_COMMITTER_DATE'].map((k) => [k, process.env[k]]);
  for (const [k] of keep) process.env[k] = `${Math.floor(when.getTime() / 1000)} +0000`;
  try {
    return fn(when);
  } finally {
    for (const [k, v] of keep) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// Un commit con solo ese archivo: el registro vive en .tmp/, que este repo no ignora.
function commit(at, file, content, msg = `feat: ${path.basename(file)}`) {
  h.write(at, file, content);
  h.git(at, 'add', '--', file);
  h.git(at, 'commit', '-q', '-m', msg);
  return h.git(at, 'rev-parse', 'HEAD');
}

// El registro del pedido como lo dejan los scripts al pasar; sin entregado, un pedido que no commiteó.
function anotar(dir, name, add, entregado = null, how = 'push sin MR', now = new Date()) {
  const I = require('../scripts/lib/issues.js');
  const p = loadProject(dir);
  I.record(p, add, name, now);
  if (entregado) I.setState(p, 'entregado', entregado, name, now);
  I.setState(p, 'subido', how, name, now);
}

// El equipo fusiona la rama en main de origin: con un merge, o aplastada en un commit (squash).
function fusiona(seed, name, how = 'merge') {
  h.git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
  h.git(seed, 'fetch', '-q', 'origin', `${name}:${name}`);
  if (how === 'squash') {
    h.git(seed, 'merge', '-q', '--squash', name);
    h.git(seed, 'commit', '-q', '-m', `feat: ${name} (squash)`);
  } else h.git(seed, 'merge', '-q', '--no-ff', '-m', `Merge ${name}`, name);
  h.git(seed, 'push', '-q', 'origin', 'main');
}

const estado = (dir, slug) => {
  const r = JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'issues', `${slug}.json`), 'utf8'));
  return [r.state, (r.states.filter((s) => s.state === r.state).pop() || {}).detail || null];
};

test('un pedido subido sin MR cuya rama llegó a main pasa a mergeado «visto en git», por merge y por squash; con commits que no llegaron, sin commits propios o commiteado en main no cambia', () => {
  const { dir, seed } = conOrigen();
  // Commiteado directo en main y subido: main es un destino, nunca la rama de un pedido que se borra.
  const directo = commit(dir, 'src/directo.ts', 'directo\n');
  h.git(dir, 'push', '-q', 'origin', 'main');
  anotar(dir, 'directo', { branches: [{ repo: posix(dir), branch: 'main' }], pushed: [{ repo: posix(dir), branch: 'main', sha: directo }] }, `api ${directo.slice(0, 7)}`);
  subido(dir, 'normal');
  fusiona(seed, 'normal', 'merge');
  subido(dir, 'aplastado');
  fusiona(seed, 'aplastado', 'squash');
  // Aplastado, y después el equipo cambió otra línea del mismo archivo: main ya no tiene ese archivo igual a
  // la rama, pero mezclarla no cambiaría nada.
  h.git(dir, 'checkout', '-q', '-b', 'retocado', 'main');
  const retocado = commit(dir, 'src/largo.ts', LARGO.replace('dos', 'DOS'));
  h.git(dir, 'push', '-q', '-u', 'origin', 'retocado');
  h.git(dir, 'checkout', '-q', 'main');
  anotar(dir, 'retocado', { branches: [{ repo: posix(dir), branch: 'retocado' }], pushed: [{ repo: posix(dir), branch: 'retocado', sha: retocado }] }, `api ${retocado.slice(0, 7)}`);
  fusiona(seed, 'retocado', 'squash');
  commit(seed, 'src/largo.ts', LARGO.replace('dos', 'DOS').replace('nueve', 'NUEVE'), 'el equipo sigue');
  h.git(seed, 'push', '-q', 'origin', 'main');
  // Fusionado por squash, y después otro commit en la rama, subido y sin fusionar.
  subido(dir, 'a-medias');
  fusiona(seed, 'a-medias', 'squash');
  h.git(dir, 'checkout', '-q', 'a-medias');
  commit(dir, 'src/a-medias-2.ts', 'lo que falta\n');
  h.git(dir, 'push', '-q', 'origin', 'a-medias');
  h.git(dir, 'checkout', '-q', 'main');
  // Una rama recién creada y subida, sin commits propios: tampoco aporta nada a main.
  h.git(dir, 'branch', 'vacia', 'main');
  h.git(dir, 'push', '-q', '-u', 'origin', 'vacia');
  anotar(dir, 'vacia', { branches: [{ repo: posix(dir), branch: 'vacia' }] });

  const r = issues(dir, 'merged');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(estado(dir, 'normal'), ['mergeado', 'visto en git']);
  assert.deepEqual(estado(dir, 'aplastado'), ['mergeado', 'visto en git']);
  assert.deepEqual(estado(dir, 'retocado'), ['mergeado', 'visto en git']);
  assert.deepEqual(estado(dir, 'a-medias'), ['subido', 'push sin MR']);
  assert.deepEqual(estado(dir, 'vacia'), ['subido', 'push sin MR']);
  assert.deepEqual(estado(dir, 'directo'), ['subido', 'push sin MR']);
  assert.match(r.stdout, /^aplastado: su rama ya llegó a su destino: /m);
  assert.match(r.stdout, /^a-medias: subido sin MR, desde hace /m);
});

test('cerrar --mergeados --write cierra los pedidos sin MR que llegaron a main y no tienen trabajo sin commitear; deja el que sí', () => {
  const { dir, seed } = conOrigen();
  const cobros = subido(dir, 'cobros', { worktree: true, dias: 30 });
  h.write(cobros, '.tmp/harness/plan.md', '# Plan: Cobros\n');
  fusiona(seed, 'cobros', 'squash');
  const pagos = subido(dir, 'pagos', { worktree: true, dias: 30 });
  fusiona(seed, 'pagos', 'merge');
  const notas = subido(dir, 'notas', { worktree: true, dias: 30 });
  fusiona(seed, 'notas', 'squash');
  h.write(notas, 'src/sin-commitear.ts', 'de la persona\n');

  const r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [slug, wt] of [['cobros', cobros], ['pagos', pagos]]) {
    assert.match(r.stdout, new RegExp(`^${slug}: su rama ya estaba en su destino; quedó cerrado \\(la rama de origin no se toca\\)$`, 'm'), r.stdout);
    assert.ok(!fs.existsSync(wt), `el worktree de ${slug} se borró`);
    assert.equal(h.git(dir, 'branch', '--list', slug), '', `su rama local se borró`);
    // Sin MR no hay señal de que la rama de origin sea solo de este pedido: se queda (revisión, 2026-12-14).
    assert.notEqual(h.git(dir, 'ls-remote', 'origin', `refs/heads/${slug}`), '', 'la de origin se queda');
    assert.equal(estado(dir, slug)[0], 'cerrado');
  }
  assert.doesNotMatch(r.stdout, /^notas: .*cerrado/m);
  assert.ok(fs.existsSync(path.join(notas, 'src', 'sin-commitear.ts')), 'el trabajo de notas sigue');
  assert.match(h.git(dir, 'branch', '--list', 'notas'), /notas/);
  assert.deepEqual(estado(dir, 'notas'), ['mergeado', 'visto en git']);
  assert.ok(fs.existsSync(path.join(dir, 'src', 'cobros.ts')), 'main quedó al día con origin');
});

test('lo visto en git se vuelve a mirar al cerrar: si la rama de origin recibió un commit que no llegó, no se borra nada', () => {
  const { dir, seed } = conOrigen();
  const cobros = subido(dir, 'cobros', { worktree: true });
  fusiona(seed, 'cobros', 'squash');
  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git']);
  // Otra persona empuja a la rama del pedido después del squash.
  const otro = path.join(path.dirname(dir), 'otro');
  h.git(path.dirname(dir), 'clone', '-q', '-b', 'cobros', path.join(path.dirname(dir), 'api.git'), 'otro');
  h.write(otro, 'src/despues.ts', 'después del merge\n');
  h.commitAll(otro, 'feat: después');
  h.git(otro, 'push', '-q', 'origin', 'cobros');
  fs.rmSync(path.join(dir, '.git', 'arnes-fetch.json'), { force: true });
  // Mirar ya lo muestra subido, sin anotarlo; cerrar lo anota, y desde ahí sigue lo de un pedido subido sin
  // MR: se quedaba mergeado para siempre, y close prometía cerrarlo (2026-12-14). Mirar no trae origin.
  let r = issues(dir, 'close', 'cobros');
  assert.match(r.stdout, /^cobros · mergeado: al cerrar$/m, 'sin traer origin no lo sabe');
  h.git(dir, 'fetch', '-q', 'origin');
  r = issues(dir, 'close', 'cobros');
  assert.match(r.stdout, /^cobros: no lo cierro: su rama ya no está entera en su destino; vuelve a subido$/m, r.stdout);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git'], 'mirar no anota nada');
  r = issues(dir, 'close', 'cobros', '--write');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^cobros: no lo cierro: su rama ya no está entera en su destino; vuelve a subido$/m);
  assert.deepEqual(estado(dir, 'cobros'), ['subido', 'su rama ya no está entera en su destino']);
  assert.ok(fs.existsSync(cobros));
  assert.notEqual(h.git(dir, 'ls-remote', 'origin', 'refs/heads/cobros'), '');
  r = issues(dir, 'cerrar', 'cobros');
  assert.match(r.stdout, /^cobros · subido$/m, r.stdout);
  assert.match(issues(dir, 'merged').stdout, /^cobros: subido sin MR, desde hace /m);
});

test('lo visto en git cuya rama recibe un retoque después vuelve a subido en la entrega siguiente, y mirar no lo anota; uno con su MR mergeado nunca vuelve', () => {
  const { dir, seed } = conOrigen();
  const cobros = subido(dir, 'cobros', { worktree: true, dias: 30 });
  fusiona(seed, 'cobros', 'merge');
  // pagos cerró por su MR, y después alguien siguió en su rama: eso no lo devuelve.
  const pagos = subido(dir, 'pagos', { worktree: true });
  const I = require('../scripts/lib/issues.js');
  I.record(loadProject(dir), { mr: [{ repo: posix(dir), ref: '13' }] }, 'pagos');
  I.setState(loadProject(dir), 'mergeado', 'MR mergeado', 'pagos');
  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git']);
  // La persona vuelve a cada worktree para un retoque y lo sube.
  for (const at of [cobros, pagos]) {
    commit(at, 'src/retoque.ts', 'retoque\n');
    h.git(at, 'push', '-q', 'origin', path.basename(at));
  }
  let r = issues(dir, 'cerrar');
  assert.match(r.stdout, /^cobros · subido$/m, r.stdout);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git'], 'mirar no anota nada');
  r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(estado(dir, 'cobros'), ['subido', 'su rama ya no está entera en su destino']);
  assert.ok(fs.existsSync(cobros), 'su worktree sigue');
  assert.match(h.git(dir, 'branch', '--list', 'cobros'), /cobros/);
  assert.deepEqual(estado(dir, 'pagos'), ['mergeado', 'MR mergeado']);
  // Cuando el retoque llega a su destino, vuelve a mergeado, y la semana se cuenta desde el retoque.
  fusiona(seed, 'cobros', 'merge');
  h.git(dir, 'fetch', '-q', 'origin');
  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git']);
  r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.doesNotMatch(r.stdout, /^cobros: /m, r.stdout);
  assert.ok(fs.existsSync(cobros));
});

// ---------- list responde (H12) ----------

// 2026-12-14: con 31 worktrees, issues.js list no respondió en más de dos minutos en renova365. Medido en un
// juguete como este: el tamaño no era (la junction de node_modules no se sigue); eran los rescates, leídos
// con un git por rescate y por cada issue: 40 issues y 15 rescates, 640 git y 12 s. Después, 0,3 s. El tope
// de 5 s deja más de diez veces de margen para una máquina cargada (la suite corre archivos en paralelo) y
// sigue fallando claro con lo de antes.
test('issues.js list con 40 worktrees, cada uno con node_modules enlazado, y 15 rescates responde en segundos', () => {
  const dir = h.tmp('issues-40');
  h.repo(dir, { '.gitignore': '.tmp/\nnode_modules\n.claude/worktrees/\n', '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })), 'src/a.ts': 'a\n' });
  for (let i = 0; i < 2000; i++) h.write(dir, `node_modules/p${i % 50}/f${i}.js`, 'x'.repeat(1000));
  const p = loadProject(dir);
  const I = require('../scripts/lib/issues.js');
  for (let i = 0; i < 40; i++) {
    const name = `pedido-${i}`;
    const wt = h.nativeWorktree(dir, name);
    link(path.join(dir, 'node_modules'), path.join(wt, 'node_modules'));
    I.record(p, { branches: [{ repo: posix(dir), branch: `worktree-${name}` }], worktree: { path: posix(wt), name, main: posix(dir), branch: `worktree-${name}` } }, name);
    I.setState(p, 'subido', 'push sin MR', name);
  }
  const tree = h.git(dir, 'rev-parse', 'HEAD^{tree}');
  for (let i = 0; i < 15; i++) {
    const msg = `arnes: rescate de r${i}\n\nworktree: C:/no/existe/r${i}\nrama: r${i}\nissue: pedido-${i}\narchivos: 1\n- src/x.ts\n`;
    const c = require('child_process').spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', tree, '-p', 'HEAD'], { cwd: dir, input: msg, encoding: 'utf8' }).stdout.trim();
    h.git(dir, 'update-ref', `refs/arnes/rescate/r${i}`, c);
  }
  const t = Date.now();
  const r = issues(dir, 'list');
  const ms = Date.now() - t;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(h.lines(r.stdout).length, 40);
  assert.match(r.stdout, /^pedido-3 · subido · 1 cosa\(s\) en disco, \d+ B · 1 rescate\(s\) de trabajo sin commitear sin su worktree$/m, 'el tamaño no cuenta el node_modules enlazado (2 MB)');
  assert.match(r.stdout, /^pedido-20 · subido · 1 cosa\(s\) en disco, \d+ B$/m);
  assert.ok(ms < 5000, `list tardó ${ms} ms`);
});

test('medir un tamaño se corta en su hora y lo dice', () => {
  const { measure } = require('../scripts/lib/issues.js');
  const dir = h.tmp('issues-medir');
  h.write(dir, 'a/b.txt', 'x'.repeat(10));
  assert.deepEqual(measure(dir), { bytes: 10, whole: true });
  assert.equal(measure(dir, Date.now() - 1).whole, false);
});

// ---------- el modo mirar no escribe nada ----------

// Cada archivo y carpeta bajo dir, sin seguir enlaces, con su tamaño, su fecha y su contenido.
function foto(dir, out = {}) {
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) out[p] = `enlace ${fs.readlinkSync(p)}`;
    else if (st.isDirectory()) {
      out[p] = 'carpeta';
      foto(p, out);
    } else out[p] = `${st.size} ${st.mtimeMs} ${require('crypto').createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`;
  }
  return out;
}

test('cerrar sin --write mira sin escribir nada: ni el registro, ni refs, ni un fetch, ni el índice; dice lo que sabe con los refs que hay', () => {
  const { base, dir, seed } = conOrigen();
  h.write(dir, 'node_modules/paquete/centinela.js', 'module.exports = 1;\n');
  const cobros = subido(dir, 'cobros', { worktree: true });
  link(path.join(dir, 'node_modules'), path.join(cobros, 'node_modules'));
  // Aplastado, y el equipo siguió en el mismo archivo: saberlo pide mezclar ese archivo, sin escribir.
  commit(cobros, 'src/largo.ts', LARGO.replace('dos', 'DOS'));
  h.git(cobros, 'push', '-q', 'origin', 'cobros');
  fusiona(seed, 'cobros', 'squash');
  commit(seed, 'src/largo.ts', LARGO.replace('dos', 'DOS').replace('nueve', 'NUEVE'), 'el equipo sigue');
  h.git(seed, 'push', '-q', 'origin', 'main');
  h.git(dir, 'fetch', '-q', 'origin');
  // Lo que se fusiona después no se trae: mirar no hace fetch.
  const pagos = subido(dir, 'pagos', { worktree: true });
  h.write(pagos, 'src/sin-commitear.ts', 'de la persona\n');
  fusiona(seed, 'pagos', 'merge');
  // Un rescate de pagos, de trabajo sin commitear que quedó sin su worktree.
  const tree = h.git(dir, 'rev-parse', 'HEAD^{tree}');
  const msg = 'arnes: rescate de viejo\n\nworktree: C:/no/existe/viejo\nrama: viejo\nissue: pagos\narchivos: 1\n- src/x.ts\n';
  const c = require('child_process').spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', tree, '-p', 'HEAD'], { cwd: dir, input: msg, encoding: 'utf8' }).stdout.trim();
  h.git(dir, 'update-ref', 'refs/arnes/rescate/viejo', c);
  // Archivos recién escritos: git status los ve con la fecha dudosa y, si puede, reescribe el índice.
  h.write(cobros, 'src/cobros.ts', 'cobros\n');
  const refs = () => [dir, path.join(base, 'api.git')].map((d) => h.git(d, 'for-each-ref')).join('\n');
  const before = { files: foto(base), refs: refs() };

  const r = issues(dir, 'cerrar');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^cobros · mergeado: al cerrar$/m, r.stdout);
  assert.match(r.stdout, /^pagos · subido$/m, 'sin fetch no sabe que pagos se fusionó');
  assert.match(r.stdout, /rescate viejo de api/);
  assert.deepEqual({ files: foto(base), refs: refs() }, before, 'nada cambió en el proyecto ni en origin');
  assert.ok(isLink(path.join(cobros, 'node_modules')));
});

// ---------- aceptación de la etapa 2: el cierre sin MR no borra de más (revisión, 2026-12-14) ----------
// La persona trabaja varios pedidos por worktree y por rama, sube sin MR, a veces directo a ramas
// compartidas de larga vida (dev, feature/base-main), y el cierre corre sin preguntar en cada entrega.

// glab falso, como en ciclo.test.js: el estado del MR sale de GLAB_STATE.
const GLAB = "if (process.argv[2] === 'mr' && process.argv[3] === 'view') { console.log(JSON.stringify({ iid: Number(process.argv[4]), state: process.env.GLAB_STATE || 'opened' })); process.exit(0); }\nprocess.exit(1);\n";
const conGlab = (state) => h.withPath(h.fakeBin(h.tmp('bin-issues'), 'glab', GLAB), { GLAB_STATE: state });
const en = (dir, env, ...args) => h.run('issues.js', args, { cwd: dir, env });
const rama = (cwd, name) => h.git(cwd, 'branch', '--list', name);
const enOrigen = (dir, name) => h.git(dir, 'ls-remote', 'origin', `refs/heads/${name}`);
const refsDe = (...dirs) => dirs.map((d) => h.git(d, 'for-each-ref')).join('\n');

test('aceptación 1: subido sin MR y fusionado por otra persona pasa a mergeado «visto en git»; el cierre borra su worktree y su rama local, y la de origin se queda', () => {
  const { dir, seed } = conOrigen();
  const wt = subido(dir, 'cobros', { worktree: true, dias: 30 });
  fusiona(seed, 'cobros', 'merge');
  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git']);
  // El modo de solo leer es del proceso que mira: heredado, un cierre que borra no anotaba lo cerrado.
  const r = en(dir, { ARNES_SOLO_LEER: '1' }, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), 'cobros: su rama ya estaba en su destino; quedó cerrado (la rama de origin no se toca)');
  assert.ok(!fs.existsSync(wt), 'el worktree se borró');
  assert.equal(rama(dir, 'cobros'), '', 'la rama local se borró');
  assert.match(enOrigen(dir, 'cobros'), /refs\/heads\/cobros$/, 'la de origin sigue: sin MR puede ser de más gente');
  assert.equal(estado(dir, 'cobros')[0], 'cerrado');
});

test('aceptación 2: dos pedidos en el mismo worktree y la misma rama; cerrar el primero, fusionado, no se lleva el worktree ni la rama del segundo, que sigue sin commits', () => {
  const { dir, seed } = conOrigen();
  const wt = subido(dir, 'cobros', { worktree: true });
  fusiona(seed, 'cobros', 'squash');
  const I = require('../scripts/lib/issues.js');
  const p = loadProject(dir);
  I.record(p, { branches: [{ repo: posix(dir), branch: 'cobros' }], worktree: { path: posix(wt), name: 'cobros', main: posix(dir), branch: 'cobros' } }, 'recaudos');
  I.setState(p, 'planeado', null, 'recaudos');
  let r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ningún issue mergeado que se pueda cerrar sin preguntar$/m);
  assert.deepEqual(estado(dir, 'cobros'), ['mergeado', 'visto en git']);
  r = issues(dir, 'close', 'cobros');
  assert.match(r.stdout, /^- api: la rama cobros se queda: la usa también recaudos, que sigue en curso$/m);
  assert.match(r.stdout, /^- el worktree cobros se queda: lo usa también recaudos, que sigue en curso$/m);
  assert.doesNotMatch(r.stdout, /borro la rama cobros/);
  r = issues(dir, 'close', 'cobros', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(wt), 'el worktree sigue');
  assert.equal(h.git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'cobros');
  assert.match(rama(dir, 'cobros'), /cobros/, 'la rama sigue');
  assert.match(enOrigen(dir, 'cobros'), /cobros/);
  assert.equal(estado(dir, 'cobros')[0], 'cerrado');
  assert.equal(estado(dir, 'recaudos')[0], 'planeado');
});

test('aceptación 3: dev, una rama compartida de larga vida registrada por pedidos que subieron directo a ella, nunca se borra, ni local ni en origin', () => {
  const { dir, seed } = conOrigen();
  h.git(seed, 'push', '-q', 'origin', 'main:dev');
  h.git(dir, 'fetch', '-q', 'origin');
  // notas se trabajó en dev, en el checkout principal, y subió «push a dev».
  h.git(dir, 'checkout', '-q', '-b', 'dev', 'origin/dev');
  const notas = commit(dir, 'src/notas.ts', 'notas\n');
  h.git(dir, 'push', '-q', 'origin', 'dev');
  anotar(dir, 'notas', { branches: [{ repo: posix(dir), branch: 'dev' }], pushed: [{ repo: posix(dir), branch: 'dev', sha: notas }] }, `api ${notas.slice(0, 7)}`, 'push a dev, sin MR');
  // otro también tiene dev registrada y subió sin nombrar destino: dev es destino de notas, y eso basta.
  const otro = commit(dir, 'src/otro.ts', 'otro\n');
  h.git(dir, 'push', '-q', 'origin', 'dev');
  anotar(dir, 'otro', { branches: [{ repo: posix(dir), branch: 'dev' }], pushed: [{ repo: posix(dir), branch: 'dev', sha: otro }] }, `api ${otro.slice(0, 7)}`);
  // tarifas, en su worktree y su rama, subió directo a dev: llegó a su destino en el mismo push. Hace un
  // mes: recién subido, el cierre sin preguntar esperaría la semana.
  const wt = path.join(dir, '.claude', 'worktrees', 'tarifas');
  haceDias(30, (when) => {
    h.git(dir, 'worktree', 'add', '-q', '-b', 'tarifas', wt, 'origin/dev');
    const tarifas = commit(wt, 'src/tarifas.ts', 'tarifas\n');
    h.git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/dev');
    anotar(dir, 'tarifas', { branches: [{ repo: posix(dir), branch: 'tarifas' }], worktree: { path: posix(wt), name: 'tarifas', main: posix(dir), branch: 'tarifas' } }, `api ${tarifas.slice(0, 7)}`, 'push a dev, sin MR', when);
  });
  // El equipo lleva dev entera a main: sin la protección, dev contaría como una rama ya fusionada.
  h.git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
  h.git(seed, 'fetch', '-q', 'origin', 'dev:dev');
  h.git(seed, 'merge', '-q', '--no-ff', '-m', 'Merge dev', 'dev');
  h.git(seed, 'push', '-q', 'origin', 'main');
  const devAntes = enOrigen(dir, 'dev');

  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'notas'), ['subido', 'push a dev, sin MR']);
  assert.deepEqual(estado(dir, 'otro'), ['subido', 'push sin MR']);
  assert.deepEqual(estado(dir, 'tarifas'), ['mergeado', 'visto en git']);
  let r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^tarifas: su rama ya estaba en su destino; quedó cerrado/m);
  assert.ok(!fs.existsSync(wt));
  assert.equal(rama(dir, 'tarifas'), '');
  r = issues(dir, 'cerrar', '--write');
  assert.equal(r.status, 1, 'notas y otro dejan su rama: es la del issue, y no se fusionó como pedido');
  assert.match(rama(dir, 'dev'), /dev/, 'dev sigue en local');
  assert.equal(h.git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'y el checkout sigue en ella');
  assert.equal(enOrigen(dir, 'dev'), devAntes, 'y en origin, donde estaba');
});

test('aceptación 4: con el MR mergeado, la rama registrada que es develop o la rama por defecto de otro workspace no se borra', () => {
  const base = h.tmp('issues-mr');
  const seed = path.join(base, 'equipo');
  const manifest = h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' }), h.workspace({ name: 'web', path: 'web', defaultBranch: 'release' }));
  h.repo(seed, { '.gitignore': 'node_modules\n.claude/worktrees/\n', '.claude/harness.json': manifest, 'src/a.ts': 'a\n', 'web/index.ts': 'web\n' });
  const bare = path.join(base, 'api.git');
  h.git(base, 'clone', '-q', '--bare', seed, bare);
  h.git(bare, 'branch', 'develop', 'main');
  h.git(bare, 'branch', 'release', 'main');
  h.git(base, 'clone', '-q', '-c', 'core.autocrlf=false', bare, 'api');
  const dir = path.join(base, 'api');
  const I = require('../scripts/lib/issues.js');
  const p = loadProject(dir);
  assert.deepEqual(p.workspaces.map((w) => w.defaultBranch), ['main', 'release']);
  const wts = {};
  for (const [slug, branch, ref] of [['cobros', 'develop', '12'], ['pagos', 'release', '13']]) {
    const wt = path.join(dir, '.claude', 'worktrees', slug);
    h.git(dir, 'worktree', 'add', '-q', wt, branch);
    const sha = commit(wt, `src/${slug}.ts`, `${slug}\n`);
    h.git(wt, 'push', '-q', 'origin', branch);
    I.record(p, { branches: [{ repo: posix(dir), branch }], pushed: [{ repo: posix(dir), branch, sha }], mr: [{ repo: posix(dir), ref }], worktree: { path: posix(wt), name: slug, main: posix(dir), branch } }, slug);
    I.setState(p, 'entregado', `api ${sha.slice(0, 7)}`, slug);
    I.setState(p, 'subido', `MR ${ref}`, slug);
    wts[slug] = wt;
  }
  const r = en(dir, conGlab('merged'), 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [slug, branch] of [['cobros', 'develop'], ['pagos', 'release']]) {
    assert.match(r.stdout, new RegExp(`^${slug}: su MR ya estaba mergeado; quedó cerrado \\(la rama por defecto al día\\)$`, 'm'), r.stdout);
    assert.match(r.stdout, new RegExp(`^api: la rama ${branch} se queda: a ella llega el trabajo, nunca se borra$`, 'm'));
    assert.ok(!fs.existsSync(wts[slug]), `el worktree de ${slug} sí se borra`);
    assert.match(rama(dir, branch), new RegExp(branch), `${branch} sigue en local`);
    assert.match(enOrigen(dir, branch), new RegExp(branch), `${branch} sigue en origin`);
    assert.equal(estado(dir, slug)[0], 'cerrado');
  }
});

test('aceptación 5: con el merge en origin sin traer, mirar dice lo que sabe sin fetch y no cambia nada; con --write trae, lo ve y lo cierra', () => {
  const { base, dir, seed } = conOrigen();
  const wt = subido(dir, 'cobros', { worktree: true });
  fusiona(seed, 'cobros', 'squash');
  const bare = path.join(base, 'api.git');
  const before = { files: foto(base), refs: refsDe(dir, bare) };
  let r = issues(dir, 'cerrar');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^cobros · subido$/m, 'sin traer origin no sabe que se fusionó');
  assert.doesNotMatch(r.stdout, /^cobros · mergeado/m);
  assert.deepEqual({ files: foto(base), refs: refsDe(dir, bare) }, before, 'mirar no cambió nada');
  r = issues(dir, 'cerrar', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^cobros: cerrado$/m);
  assert.match(r.stdout, /^api: la rama cobros de origin se queda: sin un MR fusionado puede ser de más gente$/m);
  assert.ok(!fs.existsSync(wt));
  assert.equal(rama(dir, 'cobros'), '');
  assert.match(enOrigen(dir, 'cobros'), /cobros/);
  assert.equal(estado(dir, 'cobros')[0], 'cerrado');
});

test('aceptación 6: cerrar sin --write, list, unknown y clean sin --write no cambian un solo archivo ni ref, con worktrees, rescates, un merge sin traer y archivos recién escritos', () => {
  const { base, dir, seed } = conOrigen();
  const bare = path.join(base, 'api.git');
  h.write(dir, 'node_modules/paquete/centinela.js', 'module.exports = 1;\n');
  // cobros: aplastado y el equipo siguió en el mismo archivo; mirar lo ve con merge-file, sin escribir.
  const cobros = subido(dir, 'cobros', { worktree: true });
  link(path.join(dir, 'node_modules'), path.join(cobros, 'node_modules'));
  commit(cobros, 'src/largo.ts', LARGO.replace('dos', 'DOS'));
  h.git(cobros, 'push', '-q', 'origin', 'cobros');
  fusiona(seed, 'cobros', 'squash');
  commit(seed, 'src/largo.ts', LARGO.replace('dos', 'DOS').replace('nueve', 'NUEVE'), 'el equipo sigue');
  h.git(seed, 'push', '-q', 'origin', 'main');
  // notas: fusionado y traído, con cambios sin commitear en su worktree.
  const notas = subido(dir, 'notas', { worktree: true });
  fusiona(seed, 'notas', 'merge');
  h.git(dir, 'fetch', '-q', 'origin');
  h.write(notas, 'src/a-medias.ts', 'de la persona\n');
  // pagos: fusionado en origin y sin traer, con un rescate de trabajo que quedó sin su worktree.
  const pagos = subido(dir, 'pagos', { worktree: true });
  fusiona(seed, 'pagos', 'merge');
  const tree = h.git(dir, 'rev-parse', 'HEAD^{tree}');
  const msg = 'arnes: rescate de viejo\n\nworktree: C:/no/existe/viejo\nrama: viejo\nissue: pagos\narchivos: 1\n- src/x.ts\n';
  const c = require('child_process').spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', tree, '-p', 'HEAD'], { cwd: dir, input: msg, encoding: 'utf8' }).stdout.trim();
  h.git(dir, 'update-ref', 'refs/arnes/rescate/viejo', c);
  // Algo que ningún registro conoce, y archivos recién escritos: git status los ve con la fecha dudosa y,
  // si puede, reescribe el índice.
  h.write(dir, '.tmp/suelto/x.txt', 'suelto\n');
  for (const at of [dir, cobros, notas, pagos]) h.write(at, 'src/a.ts', 'a\n');
  const before = { files: foto(base), refs: refsDe(dir, bare) };

  for (const args of [['cerrar'], ['cerrar', 'cobros', 'notas'], ['list'], ['list', '--json'], ['unknown'], ['clean', 'pagos'], ['clean', 'notas']]) {
    const r = issues(dir, ...args);
    assert.ok([0, 1].includes(r.status), `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.deepEqual({ files: foto(base), refs: refsDe(dir, bare) }, before, `${args.join(' ')} no cambió nada`);
  }
  const r = issues(dir, 'cerrar');
  assert.match(r.stdout, /^cobros · mergeado: al cerrar$/m);
  assert.match(r.stdout, /^pagos · subido$/m, 'sin traer origin no sabe que pagos se fusionó');
  assert.match(r.stdout, /rescate viejo de api/);
  assert.match(r.stdout, /^no lo conozco: .*\/\.tmp\/suelto/m);
  assert.match(issues(dir, 'list').stdout, /^pagos · subido · 1 cosa\(s\) en disco, .* · 1 rescate\(s\) de trabajo sin commitear sin su worktree$/m);
  assert.ok(sentinel(dir) && isLink(path.join(cobros, 'node_modules')));
});

// Mirar listaba «borro la rama…» de un pedido fusionado con cambios sin commitear en su worktree, que
// después --write no cerraba: lo que mirar dice que hará tiene que ser lo que hace (revisión, 2026-12-14).
test('mirar dice lo que hace --write: un pedido fusionado con cambios sin commitear en su worktree no lista borrar su rama, y --write tampoco lo cierra', () => {
  const { dir, seed } = conOrigen();
  const notas = subido(dir, 'notas', { worktree: true });
  fusiona(seed, 'notas', 'merge');
  h.write(notas, 'src/a-medias.ts', 'de la persona\n');
  assert.equal(issues(dir, 'merged').status, 0);
  const mirar = issues(dir, 'close', 'notas');
  const hacer = issues(dir, 'close', 'notas', '--write');
  for (const r of [mirar, hacer]) {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^se queda carpeta .*\/worktrees\/notas: tiene cambios sin commitear \(src\/a-medias\.ts\)$/m);
    assert.match(r.stdout, /^notas: no lo cierro mientras eso siga ahí$/m);
    assert.doesNotMatch(r.stdout, /borro la rama/);
  }
  assert.equal(mirar.stdout, hacer.stdout, 'mirar y hacer dicen lo mismo');
  assert.ok(fs.existsSync(path.join(notas, 'src', 'a-medias.ts')));
  assert.match(rama(dir, 'notas'), /notas/);
  assert.deepEqual(estado(dir, 'notas'), ['mergeado', 'visto en git']);
});

// Subir directo a otra rama («push a dev») llega a su destino en el mismo push. Cerrarlo en esa entrega
// borraba el plan de la sesión y le cambiaba la rama al checkout donde la persona sigue (revisión, 2026-12-14).
test('el pedido de esta sesión que subió directo a dev no se cierra en su misma entrega, y cerrarlo después no le cambia la rama al checkout principal', () => {
  const { dir, seed } = conOrigen();
  h.git(seed, 'push', '-q', 'origin', 'main:dev');
  h.git(dir, 'fetch', '-q', 'origin');
  h.git(dir, 'checkout', '-q', '-b', 'notas', 'origin/dev');
  const plan = h.write(dir, '.tmp/harness/plan.md', '# Plan: Notas\n');
  // Hace un mes, para que lo que lo frene sea ser de esta sesión y no la semana de espera.
  haceDias(30, (when) => {
    const sha = commit(dir, 'src/notas.ts', 'notas\n');
    h.git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/dev');
    anotar(dir, 'notas', { branches: [{ repo: posix(dir), branch: 'notas' }], files: [plan] }, `api ${sha.slice(0, 7)}`, 'push a dev, sin MR', when);
  });
  let r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ningún issue mergeado que se pueda cerrar sin preguntar$/m);
  assert.deepEqual(estado(dir, 'notas'), ['mergeado', 'visto en git']);
  assert.ok(fs.existsSync(plan), 'su plan sigue');
  // Con otro pedido en el checkout ya no es el de la sesión: cierra, y la rama abierta ahí se queda.
  h.write(dir, '.tmp/harness/plan.md', '# Plan: Recibos\n');
  r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^notas: su rama ya estaba en su destino; quedó cerrado \(la rama de origin no se toca\)$/m);
  assert.match(r.stdout, /^api: la rama notas se queda: está abierta en el checkout principal$/m);
  assert.equal(h.git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'notas');
  assert.equal(estado(dir, 'notas')[0], 'cerrado');
  assert.equal(fs.readFileSync(plan, 'utf8'), '# Plan: Recibos\n', 'el plan del pedido nuevo no se toca');
});

// git diff --raw muestra el mismo blob en los dos lados cuando solo cambian los permisos: contaba como que
// main ya lo tenía, y la rama se daba por fusionada sin estarlo (revisión, 2026-12-14).
test('una rama cuyo único cambio son los permisos de un archivo no cuenta como fusionada', () => {
  const { dir } = conOrigen();
  h.git(dir, 'checkout', '-q', '-b', 'permisos', 'main');
  h.git(dir, 'update-index', '--chmod=+x', 'src/a.ts');
  h.git(dir, 'commit', '-q', '-m', 'chmod');
  const sha = h.git(dir, 'rev-parse', 'HEAD');
  h.git(dir, 'push', '-q', '-u', 'origin', 'permisos');
  h.git(dir, 'checkout', '-q', 'main');
  anotar(dir, 'permisos', { branches: [{ repo: posix(dir), branch: 'permisos' }], pushed: [{ repo: posix(dir), branch: 'permisos', sha }] }, `api ${sha.slice(0, 7)}`);
  assert.equal(issues(dir, 'merged').status, 0);
  assert.deepEqual(estado(dir, 'permisos'), ['subido', 'push sin MR']);
});

// Sin MR, una subida directa a su destino queda fusionada en el mismo push, y la entrega siguiente, desde
// cualquier sesión, le borraba el worktree a los minutos: la persona vuelve a él (2026-12-14).
test('lo visto en git espera una semana sin tocarse para cerrarse solo: el recién subido se queda y mirar dice desde cuándo; con el sí se cierra ya; uno subido hace un mes y visto hoy se cierra hoy', () => {
  const I = require('../scripts/lib/issues.js');
  const { dir, seed } = conOrigen();
  const nuevo = subido(dir, 'nuevo', { worktree: true });
  fusiona(seed, 'nuevo', 'merge');
  const viejo = subido(dir, 'viejo', { worktree: true, dias: 30 });
  fusiona(seed, 'viejo', 'squash');
  let r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), 'viejo: su rama ya estaba en su destino; quedó cerrado (la rama de origin no se toca)', 'pasar a mergeado hoy no reinicia su semana');
  assert.ok(!fs.existsSync(viejo));
  assert.ok(fs.existsSync(nuevo), 'el recién subido conserva su worktree');
  assert.match(h.git(dir, 'branch', '--list', 'nuevo'), /nuevo/);
  assert.deepEqual(estado(dir, 'nuevo'), ['mergeado', 'visto en git']);
  const reg = JSON.parse(fs.readFileSync(path.join(dir, '.tmp', 'harness', 'issues', 'nuevo.json'), 'utf8'));
  const dia = I.dayOf(I.closesAt(reg));
  assert.ok(I.closesAt(reg) - Date.now() > 6.9 * 86400000, 'una semana desde su subida');
  r = issues(dir, 'cerrar');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^nuevo · mergeado: al cerrar$/m, r.stdout);
  assert.match(r.stdout, new RegExp(`^- se cierra solo desde el ${dia}, o ahora con tu sí$`, 'm'));
  assert.match(issues(dir, 'merged').stdout, new RegExp(`^nuevo: su rama ya llegó a su destino: se cierra solo desde el ${dia}, o ya con /arnes:cerrar nuevo$`, 'm'));
  r = issues(dir, 'cerrar', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^nuevo: cerrado$/m);
  assert.ok(!fs.existsSync(nuevo), 'con el sí de la persona no espera');
  assert.equal(estado(dir, 'nuevo')[0], 'cerrado');
});

// dirtyIn solo veía lo sin commitear: un worktree en HEAD suelto se borraba con git worktree remove --force y
// sus commits quedaban huérfanos (2026-12-14).
test('un worktree en HEAD suelto con commits que no están en ninguna rama no se borra por ningún camino del cierre; en una rama, sí', () => {
  const { dir, seed } = conOrigen();
  const cobros = subido(dir, 'cobros', { worktree: true, dias: 30 });
  fusiona(seed, 'cobros', 'merge');
  h.git(cobros, 'checkout', '-q', '--detach');
  const suelto = commit(cobros, 'src/suelto.ts', 'suelto\n');
  let r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ningún issue mergeado que se pueda cerrar sin preguntar$/m);
  r = issues(dir, 'clean', 'cobros');
  // 2026-12-14: el motivo dice la salida, ponerles una rama, como hooks/worktree-remove.js para un repo traído.
  const rama = 'tiene commits que no están en ninguna rama: ponles una rama con git -C "[^"]+/worktrees/cobros" switch -c \\S+-suelto';
  assert.match(r.stdout, new RegExp(`^- carpeta .*/worktrees/cobros · .*se queda: ${rama}$`, 'm'), r.stdout);
  for (const args of [['close', 'cobros', '--write'], ['clean', 'cobros', '--write'], ['cerrar', '--write'], ['cerrar', 'cobros', '--write', '--con-cambios']]) {
    r = issues(dir, ...args);
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`^se queda carpeta .*/worktrees/cobros: ${rama}$`, 'm'), `${args.join(' ')}: ${r.stdout}`);
    assert.ok(fs.existsSync(cobros), `${args.join(' ')}: el worktree sigue`);
    assert.equal(h.git(cobros, 'rev-parse', 'HEAD'), suelto);
  }
  assert.equal(estado(dir, 'cobros')[0], 'mergeado');
  // En una rama, sus commits ya no se pierden: cierra.
  h.git(cobros, 'branch', 'guardado');
  r = issues(dir, 'cerrar', '--mergeados', '--write');
  assert.match(r.stdout, /^cobros: su rama ya estaba en su destino; quedó cerrado/m, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(cobros));
  assert.equal(h.git(dir, 'rev-parse', 'guardado'), suelto);
});
