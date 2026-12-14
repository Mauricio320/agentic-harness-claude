'use strict';
// La migración de la 0.9.0 (lib/migracion.js, paso 1.9 de docs/CAMBIOS-AUDITORIA-0.8.11.md). Hasta la
// 0.8.11 un ajuste aprobado reescribía el .claude/harness.json versionado y carry lo copiaba a cada
// worktree; en las máquinas de la persona quedaron 31 y 38 worktrees, muchos con una copia vieja, y 13 de
// 19 rescates de un repo guardaban solo esa copia (2026-12-14). Con la 0.9.0 esas copias cuentan como
// trabajo sin commitear y frenan el cierre de worktrees ya fusionados. La migración corre una vez por repo
// al arrancar: guarda copias en <.git común>/arnes/antes/, pasa al almacén lo que el checkout principal
// agregaba, devuelve los archivos a git y borra los rescates que solo guardaban ese archivo.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { read: readManifest, loadProject } = require('../scripts/lib/manifest.js');
const ajustes = require('../scripts/lib/ajustes.js');
const rescate = require('../scripts/lib/rescate.js');
const exec = require('../scripts/lib/exec.js');
const migracion = require('../scripts/lib/migracion.js');
const h = require('./helpers.js');

const own = (dir) => path.join(dir, '.claude', 'harness.json');
const text = (file) => fs.readFileSync(file, 'utf8');
const base = () => ({ version: 1, name: 'api', workspaces: [h.workspace({ name: 'api', defaultBranch: 'main', riskPaths: ['src/auth/**', 'src/cuentas/**'] })] });
const json = (d) => `${h.manifestJson(d)}\n`;
function edit(file, fn) {
  const d = JSON.parse(text(file));
  fn(d);
  fs.writeFileSync(file, json(d));
  return d;
}
const ws0 = (d) => d.workspaces[0];

function repo(prefix = 'migracion') {
  const dir = path.join(h.tmp(prefix), 'api');
  h.repo(dir, { '.gitignore': '.tmp/\n.claude/worktrees/\n', '.claude/harness.json': json(base()), 'src/a.ts': 'a\n' });
  return dir;
}

const start = (cwd) => {
  const r = h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: `s-${path.basename(cwd)}`, cwd });
  return r.out ? r.out.hookSpecificOutput.additionalContext : '';
};
const lineOf = (ctx) => ctx.split('\n').find((l) => /^- arnés \S+: lo que apruebas de la configuración ya no cambia el archivo harness\.json\./.test(l)) || null;
const antes = (dir) => {
  const d = path.join(dir, '.git', 'arnes', 'antes');
  return fs.existsSync(d) ? fs.readdirSync(d).sort() : [];
};
const refs = (dir) => h.git(dir, 'for-each-ref', '--format=%(refname)', 'refs/arnes/rescate/');
const status = (dir) => h.git(dir, 'status', '--porcelain');

// Lo que deja la 0.8.11: el principal con un ajuste aprobado en el archivo, dos worktrees con copias de
// carry, un rescate que solo guarda la copia y otro con trabajo de verdad. Los worktrees de los rescates
// ya no existen, como cuando Claude Code los borra sin pasar por el arnés.
function escenario() {
  const dir = repo();
  const uno = h.nativeWorktree(dir, 'uno');
  const dos = h.nativeWorktree(dir, 'dos');
  edit(own(uno), (d) => ws0(d).riskPaths.push('src/viejo/**'));
  edit(own(dos), (d) => (ws0(d).defaultBranch = 'develop'));
  const solo = h.nativeWorktree(dir, 'solo');
  edit(own(solo), (d) => (ws0(d).stack = 'nestjs'));
  assert.ok(rescate.save(solo, { name: 'solo', branch: 'worktree-solo' }).saved);
  h.git(dir, 'worktree', 'remove', '--force', solo);
  const obra = h.nativeWorktree(dir, 'obra');
  edit(own(obra), (d) => (ws0(d).stack = 'nestjs'));
  h.write(obra, 'src/a.ts', 'trabajo\n');
  assert.ok(rescate.save(obra, { name: 'obra', branch: 'worktree-obra' }).saved);
  h.git(dir, 'worktree', 'remove', '--force', obra);
  edit(own(dir), (d) => {
    ws0(d).riskPaths.push('src/pagos/**');
    ws0(d).defaultBranch = 'develop';
  });
  return { dir, uno, dos };
}

test('el checkout principal pasa su ajuste al almacén, los worktrees y el principal quedan limpios, y el rescate de un solo archivo se va', () => {
  const { dir, uno, dos } = escenario();
  const efectiva = readManifest(own(dir)).data;
  const viejas = { uno: text(own(uno)), dos: text(own(dos)), principal: text(own(dir)) };
  const line = lineOf(start(dir));

  for (const d of [dir, uno, dos]) assert.equal(status(d), '', `${d}: limpio`);
  const store = ajustes.load(dir);
  assert.equal(store.ajustes.length, 1);
  assert.equal(store.ajustes[0].detalle, 'migrado de la versión anterior');
  assert.equal(store.ajustes[0].local, false, 'viaja en la entrega siguiente');
  assert.deepEqual(store.ajustes[0].ops, [
    { op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' },
    { op: 'add', path: ['workspaces', { name: 'api' }, 'riskPaths'], value: ['src/pagos/**'] },
  ]);
  assert.deepEqual(readManifest(own(dir)).data, efectiva, 'la configuración efectiva es la misma que antes de migrar');
  assert.deepEqual(readManifest(own(uno)).data, efectiva, 'y el worktree ve la del principal, no su copia vieja');
  assert.deepEqual(refs(dir), 'refs/arnes/rescate/obra', 'el rescate con trabajo de verdad no se toca');

  const copias = antes(dir);
  assert.equal(copias.length, 4, copias.join(', '));
  const copia = (re) => text(path.join(dir, '.git', 'arnes', 'antes', copias.find((f) => re.test(f))));
  assert.equal(copia(/^principal-/), viejas.principal);
  assert.equal(copia(/^worktree-uno-/), viejas.uno);
  assert.equal(copia(/^worktree-dos-/), viejas.dos);
  assert.match(copia(/^rescate-solo-/), /"stack": "nestjs"/);

  const meta = store.meta.migracion;
  assert.match(meta.fecha, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(meta.version, require('../.claude-plugin/plugin.json').version);
  assert.match(line, /Dejé como en el repositorio 3 copias viejas de ese archivo \(2 en worktrees\), guardé aparte 1 ajuste con lo que agregaba y borré 1 respaldo que solo tenía ese archivo; hay copia de todo en .+\/api\/\.git\/arnes\/antes\.$/);
  assert.doesNotMatch(line, /\?/, 'no pregunta nada');
});

test('una copia vieja del principal a la que le faltan líneas: las quitas no se migran y quedan las líneas del equipo', () => {
  const dir = repo();
  edit(own(dir), (d) => ws0(d).riskPaths.push('src/equipo1/**', 'src/equipo2/**'));
  h.commitAll(dir, 'el equipo agrega rutas');
  edit(own(dir), (d) => {
    ws0(d).riskPaths = ['src/auth/**', 'src/pagos/**'];
    ws0(d).commands = { test: 'npm test' };
  });
  const line = lineOf(start(dir));
  assert.equal(status(dir), '');
  const ef = ws0(readManifest(own(dir)).data);
  assert.deepEqual(ef.riskPaths, ['src/auth/**', 'src/cuentas/**', 'src/equipo1/**', 'src/equipo2/**', 'src/pagos/**']);
  assert.deepEqual(ef.commands, { typecheck: ['tsc --noEmit'], test: 'npm test' }, 'lo que agrega pasa; lo que quita no');
  assert.deepEqual(ajustes.load(dir).ajustes[0].ops.map((o) => o.op), ['set', 'add']);
  assert.match(line, /2 cambios que quitaban o reemplazaban algo no pasaron al ajuste: vale lo del repositorio, y la copia los guarda\./);
});

// En commands una lista es una serie de comandos en orden, no un conjunto: si la copia vieja cambiaba un
// comando por otro, migrar solo el add dejaría correr los dos (2026-12-14, revisión de la migración).
test('un comando reemplazado en commands no se migra; en riskPaths lo que se agrega sí, aunque se quite otra', () => {
  const dir = repo();
  edit(own(dir), (d) => {
    ws0(d).commands.typecheck = ['npx tsc --noEmit'];
    ws0(d).commands.typecheckFast = ['tsc -p tsconfig.fast.json'];
    ws0(d).riskPaths = ['src/auth/**', 'src/pagos/**'];
  });
  const line = lineOf(start(dir));
  assert.equal(status(dir), '');
  const ef = ws0(readManifest(own(dir)).data);
  assert.deepEqual(ef.commands, { typecheck: ['tsc --noEmit'], typecheckFast: ['tsc -p tsconfig.fast.json'] }, 'el reemplazo no pasa; el comando nuevo sí');
  assert.deepEqual(ef.riskPaths, ['src/auth/**', 'src/cuentas/**', 'src/pagos/**']);
  const ops = ajustes.load(dir).ajustes[0].ops;
  assert.ok(!ops.some((o) => o.path.includes('typecheck')), JSON.stringify(ops));
  assert.match(line, /3 cambios que quitaban o reemplazaban algo no pasaron al ajuste/);
});

test('un harness.json con marcas de conflicto vuelve a git y se dice; no se guarda ningún ajuste', () => {
  const dir = repo();
  const roto = `<<<<<<< HEAD\n${json(base())}=======\n{ "version": 1 }\n>>>>>>> otra\n`;
  fs.writeFileSync(own(dir), roto);
  const line = lineOf(start(dir));
  assert.equal(status(dir), '');
  assert.equal(text(own(dir)), json(base()));
  assert.deepEqual(ajustes.load(dir).ajustes, []);
  assert.equal(text(path.join(dir, '.git', 'arnes', 'antes', antes(dir)[0])), roto);
  assert.match(line, /El de api no se podía leer \(¿un conflicto de git\?\) y quedó como en el repositorio\./);
});

test('un worktree con un merge en curso no se toca; queda pendiente y se migra en un arranque después del merge', () => {
  const dir = repo();
  const mezcla = h.nativeWorktree(dir, 'mezcla');
  const limpio = h.nativeWorktree(dir, 'limpio');
  h.write(dir, 'src/a.ts', 'main\n');
  h.commitAll(dir, 'main');
  h.write(mezcla, 'src/a.ts', 'tema\n');
  h.commitAll(mezcla, 'tema');
  assert.throws(() => h.git(mezcla, 'merge', 'main'));
  edit(own(mezcla), (d) => (ws0(d).stack = 'viejo'));
  edit(own(limpio), (d) => (ws0(d).stack = 'viejo'));
  const copia = text(own(mezcla));

  const line = lineOf(start(dir));
  assert.match(line, /No toqué \.claude\/worktrees\/mezcla \(tiene un merge a medias\); lo hago cuando termine\./);
  assert.equal(text(own(mezcla)), copia, 'el archivo sigue como estaba');
  assert.ok(fs.existsSync(path.join(dir, '.git', 'worktrees', 'mezcla', 'MERGE_HEAD')), 'el merge sigue en curso');
  assert.match(status(mezcla), /^UU src\/a\.ts$/m);
  assert.equal(status(limpio), '', 'los demás sí');
  const meta = ajustes.load(dir).meta.migracion;
  assert.ok(meta, 'la marca se pone');
  assert.deepEqual(meta.pendientes, [mezcla.split(path.sep).join('/')], 'con el worktree pendiente');

  assert.equal(lineOf(start(dir)), null, 'sigue en curso: no repite nada');
  h.git(mezcla, 'merge', '--abort');
  const after = lineOf(start(dir));
  assert.match(after, /Dejé como en el repositorio 1 copia vieja de ese archivo en un worktree; hay copia de todo en /);
  assert.equal(status(mezcla), '');
  assert.deepEqual(ajustes.load(dir).meta.migracion.pendientes, []);
});

// 2026-12-14: git merge --squash deja en el stage el harness.json del otro lado sin MERGE_HEAD. Migrarlo
// lo devolvía a HEAD, y el cambio del equipo salía del commit del squash.
test('un worktree con un merge --squash a medias no se toca: el harness.json del otro lado sigue en el stage', () => {
  const dir = repo();
  const sq = h.nativeWorktree(dir, 'sq');
  h.git(dir, 'switch', '-q', '-c', 'equipo');
  edit(own(dir), (d) => ws0(d).riskPaths.push('src/nomina/**'));
  h.commitAll(dir, 'el equipo');
  h.git(dir, 'switch', '-q', 'main');
  h.git(sq, 'merge', '-q', '--squash', 'equipo');
  assert.match(status(sq), /^M {2}\.claude\/harness\.json$/m);
  assert.equal(migracion.enCurso(sq), 'un merge --squash');
  const line = lineOf(start(dir));
  assert.match(line, /No toqué \.claude\/worktrees\/sq \(tiene un merge --squash a medias\); lo hago cuando termine\./);
  assert.match(status(sq), /^M {2}\.claude\/harness\.json$/m, 'sigue en el stage, para el commit del squash');
  assert.match(text(own(sq)), /src\/nomina/);
});

// Todos los archivos bajo dir, con su contenido y su fecha: lo que el modo mirar no puede cambiar.
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const st = fs.statSync(p);
        out[path.relative(dir, p)] = `${st.size} ${st.mtimeMs} ${crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')}`;
      }
    }
  };
  walk(dir);
  return out;
}

test('el modo mirar dice lo que haría y no escribe nada: ni archivos, ni el índice, ni refs, ni el almacén', () => {
  const { dir } = escenario();
  const top = path.dirname(dir);
  const before = snapshot(top);
  const refsBefore = refs(dir);
  const r = h.run('lib/migracion.js', ['mirar'], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshot(top), before, 'ningún archivo cambió, tampoco .git/index ni el almacén');
  assert.equal(refs(dir), refsBefore);
  assert.match(status(dir), /^ ?M \.claude\/harness\.json$/m);
  assert.ok(!fs.existsSync(path.join(dir, '.tmp')), 'ni la timeline');
  const out = r.stdout;
  assert.match(out, /^modo mirar: no escribe nada/m);
  assert.match(out, /^repo api · /m);
  assert.match(out, /guardaría un ajuste «migrado de la versión anterior»:\n {6}api · defaultBranch: main → develop\n {6}api · riskPaths: 1 más \(src\/pagos\/\*\*\)/);
  assert.match(out, /^ {2}worktrees bajo \.claude\/worktrees: 2; volverían a git 2:$/m);
  assert.match(out, /^ {4}\.claude\/worktrees\/uno$/m);
  assert.match(out, /^ {2}rescates: 2; borraría 1 que solo guarda \.claude\/harness\.json: solo$/m);
});

test('correrla dos veces da lo mismo, y con la marca puesta el arranque no lanza git por esto', () => {
  const { dir } = escenario();
  assert.ok(lineOf(start(dir)));
  const store = text(ajustes.storePath(dir));
  const copias = antes(dir);
  assert.equal(lineOf(start(dir)), null, 'la segunda vez no dice nada');
  assert.equal(text(ajustes.storePath(dir)), store);
  assert.deepEqual(antes(dir), copias);

  const real = exec.git;
  let calls = 0;
  exec.git = (...args) => {
    calls++;
    return real(...args);
  };
  try {
    const r = migracion.arranque(loadProject(dir));
    assert.equal(r.line, null);
    assert.equal(calls, 0);
  } finally {
    exec.git = real;
  }
});

test('si no alcanza a terminar no queda marcada, y la corrida siguiente termina sin perder nada', () => {
  const { dir } = escenario();
  const project = loadProject(dir);
  const r = migracion.arranque(project, { deadline: Date.now() - 1 });
  assert.equal(ajustes.load(dir).meta.migracion, undefined);
  assert.match(r.line || '', /No alcancé a revisar todo; sigo en el próximo arranque\./);
  const s = migracion.arranque(project);
  assert.ok(ajustes.load(dir).meta.migracion);
  assert.match(s.line, /3 copias viejas/);
  assert.equal(status(dir), '');
});

// Una carpeta de varios repos, como la deja la 0.8.11: el worktree de la carpeta con los repos de adentro
// como worktrees de sus repos, y en cada uno una copia de carry. api versiona su manifiesto; web no, y
// carry le dejó una copia sin versionar que tapa la del principal.
test('una carpeta de varios repos: migra el repo de carpeta y los de adentro, cuyos worktrees viven dentro del de la carpeta', () => {
  const root = h.tmp('migracion-carpeta');
  const api = path.join(root, 'api');
  const web = path.join(root, 'web');
  h.repo(api, { '.gitignore': '.tmp/\n', '.claude/harness.json': json(base()), 'src/a.ts': 'a\n' });
  h.repo(web, { '.gitignore': '.tmp/\n', 'src/b.ts': 'b\n' });
  h.write(web, '.claude/harness.json', h.repoManifest('web'));
  h.repo(root, { '.gitignore': '/api/\n/web/\n/.tmp/\n/.claude/worktrees/\n', '.claude/harness.json': json({ version: 1, name: 'c', repos: [{ path: 'api' }, { path: 'web' }] }) });
  const wt = h.nativeWorktree(root, 'informes');
  h.git(api, 'worktree', 'add', '-q', '-b', 'informes', path.join(wt, 'api'));
  h.git(web, 'worktree', 'add', '-q', '-b', 'informes', path.join(wt, 'web'));
  edit(own(wt), (d) => (d.integration = { branchPrefix: 'feature/' }));
  edit(own(path.join(wt, 'api')), (d) => ws0(d).riskPaths.push('src/viejo/**'));
  h.write(path.join(wt, 'web'), '.claude/harness.json', h.repoManifest('web', h.workspace({ name: 'web', stack: 'angular' })));

  const line = lineOf(start(wt));
  assert.match(line, /Dejé como en el repositorio 3 copias viejas de ese archivo en 3 worktrees;/);
  assert.equal(status(wt), '', 'el worktree de la carpeta');
  assert.equal(status(path.join(wt, 'api')), '');
  assert.equal(status(path.join(wt, 'web')), '');
  assert.ok(!fs.existsSync(own(path.join(wt, 'web'))), 'la copia sin versionar se va: vale la del principal');
  assert.equal(text(own(web)), h.repoManifest('web'), 'la del principal no se toca');
  assert.equal(loadProject(wt).workspaces.find((w) => w.name === 'web').stack, undefined);
  for (const [d, re] of [[root, /^worktree-informes-\d/], [api, /^worktree-informes-api-/], [web, /^worktree-informes-web-/]]) {
    assert.ok(antes(d).some((f) => re.test(f)), `${d}: ${antes(d).join(', ')}`);
    assert.ok(ajustes.load(d).meta.migracion, `${d}: marcado`);
  }
});
