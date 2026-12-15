'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');

// Carpeta con el front listado antes que el back: el orden de commit sale del contrato, no del
// orden de la composición.
function folder({ contract = true } = {}) {
  const root = h.tmp('ship');
  const repoOf = (name, extra) => {
    const dir = path.join(root, name);
    h.repo(dir, { '.claude/harness.json': h.repoManifest(name, h.workspace({ name, riskPaths: ['src/auth/**'] })), 'src/a.ts': 'a\n', ...extra });
    h.git(dir, 'commit', '-q', '--allow-empty', '-m', `feature(${name}): asunto con la convención del repo`);
    return dir;
  };
  const front = repoOf('front', { '.commitlintrc.json': '{}' });
  const api = repoOf('api');
  h.write(root, '.claude/harness.json', h.manifestJson({
    version: 1,
    name: 'carpeta',
    repos: contract ? [{ path: 'front', contract: { consumes: ['src/**'] } }, { path: 'api', contract: { provides: ['src/**'] } }] : [{ path: 'front' }, { path: 'api' }],
    integration: { branchPrefix: 'feature/', sameBranchAcrossWorkspaces: true },
  }));
  fs.appendFileSync(path.join(front, 'src/a.ts'), 'f\n');
  fs.appendFileSync(path.join(api, 'src/a.ts'), 'b\n');
  return { root, front, api };
}

const ship = (dir, args) => h.run('ship.js', args, { cwd: dir });
// La revisión: la entrada, el reporte del reviewer que la skill guarda tal cual y la marca.
const reviewed = (root, n, extra = []) => {
  assert.equal(h.run('review.js', ['input', ...extra], { cwd: root }).status, 0);
  h.write(root, '.tmp/harness/review/report.md', `BLOQUEANTES: ${n}
`);
  assert.equal(h.run('review.js', ['mark', '--blockers', String(n)], { cwd: root }).status, 0);
};
const ready = (root) => {
  for (const ws of ['api', 'front']) assert.equal(h.run('gate-flag.js', ['write', ws, '--result', 'pass'], { cwd: root }).status, 0);
  reviewed(root, 0);
};

test('check sin bandera ni revisión → falta resolver: verificar cada workspace y revisar', () => {
  const { root } = folder();
  const r = ship(root, ['check']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /bandera: falta: sin bandera de verificación para api/);
  assert.match(r.stdout, /revisión: falta: sin revisión/);
  assert.match(r.stdout, /resultado: FALTA RESOLVER\n  verificar api\n  verificar front\n  revisar/);
});

test('check listo: orden back → front, prefijo, convención, sin worktrees abiertos y riskPaths', () => {
  const { root, api } = folder();
  h.write(api, 'src/auth/login.ts', 'riesgo\n');
  ready(root);
  const r = ship(root, ['check']);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /orden de commit: api → front/);
  assert.match(r.stdout, /prefijo de rama: feature\/ \(integration\.branchPrefix\)/);
  assert.match(r.stdout, /rama propuesta: ninguna; nómbrala a partir del plan o del pedido/);
  assert.match(r.stdout, /riskPaths tocadas: src\/auth\/login\.ts → REVISIÓN HUMANA OBLIGATORIA en el MR/);
  assert.match(r.stdout, /convención: commitlint en \.commitlintrc\.json/);
  assert.match(r.stdout, /feature\(api\): asunto con la convención del repo/);
  assert.match(r.stdout, /worktrees abiertos del issue: ninguno\n/);
  assert.match(r.stdout, /línea base de tests: no cambia/);
  assert.match(r.stdout, /resultado: LISTO/);
});

test('check: la revisión con bloqueantes, un .env o la base de tests tocada', () => {
  const { root, api } = folder();
  h.write(api, 'tests/baseline.json', '{}');
  ready(root);
  reviewed(root, 1, ['--completa']);
  let r = ship(root, ['check']);
  assert.equal(r.status, 3, 'con bloqueantes se detiene');
  assert.match(r.stdout, /revisión: falta: la revisión encontró 1 bloqueante/);
  assert.match(r.stdout, /resultado: SE DETIENE\npara la persona:\nNo pude entregar porque la revisión encontró un bloqueante/);
  assert.match(r.stdout, /línea base de tests: cambia → el asunto del commit empieza con gates:/);
  h.write(api, '.env', 'SECRETO=1\n');
  r = ship(root, ['check']);
  assert.match(r.stdout, /se quedan fuera del commit: \.env/);
});

test('check se niega con un worktree del registro abierto hacia la rama del issue, con las líneas de pending', () => {
  const { root, api, front } = folder();
  for (const dir of [api, front]) h.git(dir, 'switch', '-q', '-c', 'feature/cobros');
  const wt = h.isolatedDev(api, 't1');
  h.hook('agents', { hook_event_name: 'SubagentStop', agent_id: 't1', agent_type: 'arnes:dev', cwd: wt });
  ready(root);
  const r = ship(root, ['check']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /worktrees abiertos del issue: 1\n    agent-t1 de arnes:dev → feature\/cobros · nada sin integrar/);
  assert.match(r.stdout, /resultado: FALTA RESOLVER\n  integrar agent-t1$/m, 'ship lo integra solo');
  const p = h.run('worktree-ledger.js', ['pending', '--target', 'feature/cobros'], { cwd: root });
  assert.equal(p.status, 1);
  assert.match(r.stdout, new RegExp(p.stdout.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(h.run('worktree-ledger.js', ['close', 'agent-t1'], { cwd: root }).status, 0);
  assert.equal(ship(root, ['check']).status, 0);
});

test('branch crea la misma rama con el prefijo en cada workspace sin mover el HEAD; la bandera sigue vigente', () => {
  const { root, api, front } = folder();
  ready(root);
  const r = ship(root, ['branch', 'cobros']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: crea feature\/cobros[\s\S]*front: crea feature\/cobros/);
  for (const dir of [api, front]) assert.equal(h.git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/cobros');
  assert.equal(h.run('gate-flag.js', ['check', 'api'], { cwd: root }).status, 0);
  assert.equal(ship(root, ['stage', 'api']).status, 0);
  assert.equal(h.run('gate-flag.js', ['check', 'api'], { cwd: root }).status, 0, 'el stage no vence la bandera: el guard deja commitear');
  assert.match(ship(root, ['branch', 'feature/cobros']).stdout, /api: reutiliza feature\/cobros \(ya es la actual\)/);
  assert.match(ship(root, ['check']).stdout, /rama propuesta: feature\/cobros \(la actual\)/);
});

test('branch se niega a la rama por defecto y a una rama que existe en otro commit', () => {
  const { root, api } = folder();
  h.git(api, 'branch', 'feature/vieja', 'HEAD~1');
  const r = ship(root, ['branch', 'vieja']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /api: se niega: feature\/vieja ya existe en .* cambiarse vencería la bandera/);
  assert.equal(h.git(api, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  const solo = h.tmp('ship-solo');
  h.repo(solo, { '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', defaultBranch: 'main' })), 'a.ts': 'a\n' });
  fs.appendFileSync(path.join(solo, 'a.ts'), 'b\n');
  const d = ship(solo, ['branch', 'main']);
  assert.equal(d.status, 1);
  assert.match(d.stdout, /api: se niega: main es la rama por defecto/);
  assert.match(ship(solo, ['branch', 'cobros']).stdout, /api: crea cobros/);
});

test('stage agrega tocados y borrados del workspace; un .env se queda fuera', () => {
  const { root, api } = folder();
  h.write(api, 'src/nuevo.ts', 'n\n');
  h.write(api, 'src/fuera.ts', 'f\n');
  h.commitAll(api, 'dos archivos más');
  fs.rmSync(path.join(api, 'src/a.ts'));
  h.git(api, 'rm', '-q', '--cached', 'src/fuera.ts');
  fs.rmSync(path.join(api, 'src/fuera.ts'));
  h.write(api, 'src/otro.ts', 'o\n');
  const r = ship(root, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /D\tsrc\/a\.ts/);
  assert.match(r.stdout, /D\tsrc\/fuera\.ts/);
  assert.match(r.stdout, /A\tsrc\/otro\.ts/);
  h.write(api, '.env.local', 'x\n');
  const bad = ship(root, ['stage', 'api']);
  assert.equal(bad.status, 0, bad.stderr);
  assert.match(bad.stdout, /api: se quedan fuera del commit, porque no deben entrar: \.env\.local/);
  assert.doesNotMatch(bad.stdout, /\t\.env\.local/, 'no entra al stage');
});

test('stage: un .env que el repo ya versiona (el .env.public de Next.js) entra al commit; uno sin versionar, no', () => {
  const { root, api } = folder();
  h.write(api, '.env.public.development', 'NEXT_PUBLIC_API_URL=https://dev\n');
  h.commitAll(api, 'el env público, versionado');
  h.write(api, '.env.public.development', 'NEXT_PUBLIC_API_URL=https://dev-api\n');
  h.write(api, '.env.local', 'SECRETO=x\n');
  const r = ship(root, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /M\t\.env\.public\.development/);
  assert.match(r.stdout, /se quedan fuera del commit, porque no deben entrar: \.env\.local$/m);
});

test('stage y check: la configuración del proyecto se queda fuera del commit, también la que ya estaba en el stage', () => {
  const { root, api } = folder();
  h.write(api, 'src/nuevo.ts', 'n\n');
  h.write(api, '.claude/settings.json', '{ "permissions": { "allow": ["Bash(*)"] } }\n');
  h.write(api, '.claude/rules/arquitectura.md', 'regla relajada\n');
  fs.appendFileSync(path.join(api, '.claude', 'harness.json'), '\n');
  h.git(api, 'add', '.claude/harness.json');
  const c = ship(root, ['check']).stdout;
  assert.match(c, /la configuración que no se aprobó se queda fuera del commit, tal como está: \.claude\/rules\/arquitectura\.md, \.claude\/settings\.json/, 'el manifiesto del arnés no es un tocado: no se nombra');
  assert.doesNotMatch(c, /la commitea|commitea la persona/, 'no le pasa git a la persona');
  const r = ship(root, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: la configuración que no se aprobó se queda fuera del commit, tal como está/);
  const staged = h.git(api, 'diff', '--cached', '--name-only');
  assert.deepEqual(staged.trim().split('\n'), ['src/a.ts', 'src/nuevo.ts'], 'el código entra; la configuración no, ni la nueva ni la que ya estaba en el stage');
});

// Desde la 0.9.0 (2026-12-14) la nota «aprobado» solo abre settings*.json, rules/ y hooks/: esos entran
// al commit como antes. Un harness.json cambiado a mano ya no entra aunque una nota vieja lo nombre: lo
// aprobado de un manifiesto viaja desde el almacén (ver los tests de publicar, abajo), y el cambio a mano
// es de la persona.
test('stage y check: la configuración versionada que la persona aprobó con ajuste.js sí entra al stage y al commit; el harness.json a mano, no', () => {
  const { root, api } = folder();
  h.write(api, '.claude/rules/codigo.md', 'regla v1\n');
  h.commitAll(api, 'versiona regla');
  fs.appendFileSync(path.join(api, 'src/a.ts'), 'cambio\n');
  h.write(api, '.claude/rules/codigo.md', 'regla v2\n');
  fs.appendFileSync(path.join(api, '.claude', 'harness.json'), '\n');
  const tl = require('../scripts/lib/timeline.js');
  tl.append(root, {
    event: 'note',
    stage: 'ajuste',
    result: 'aprobado',
    archivos: ['api/.claude/rules/codigo.md', 'api/.claude/harness.json'],
  });
  const chk = ship(root, ['check']);
  assert.doesNotMatch(chk.stdout, /la configuración del proyecto se queda fuera del commit/);
  const r = ship(root, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /la configuración del proyecto se queda fuera del commit/);
  const staged = h.git(api, 'diff', '--cached', '--name-only').trim().split('\n').sort();
  assert.deepEqual(staged, ['.claude/rules/codigo.md', 'src/a.ts']);
});

// ---------- publicar los ajustes en la entrega (paso 1.6, 2026-12-14) ----------
// En 57995e1b ship subió el harness.json entero tal como estaba en el árbol, una copia vieja que le
// quitaba a develop unas 250 líneas. Ahora viaja solo lo que a la rama le falta de lo aprobado.

const { read: readManifest } = require('../scripts/lib/manifest.js');
const ajustes = require('../scripts/lib/ajustes.js');
const RISK_AT = ['workspaces', { name: 'api' }, 'riskPaths'];

// Un repo clonado de su origen bare, en la rama de un pedido, con un cambio de código verificado y
// revisado. El equipo agregó src/nomina/** en origin después de la base sobre la que se aprobó el ajuste,
// y la rama ya lo trae. eol: el fin de línea del manifiesto; canonical: false, con una línea compacta
// como la de renova365/api.
function delivery({ eol = '\n', canonical = true, versioned = true } = {}) {
  const remotes = h.tmp('ship-publica');
  const seed = path.join(remotes, 'semilla');
  const data = (risk) => ({ version: 1, name: 'api', workspaces: [h.workspace({ name: 'api', defaultBranch: 'main', riskPaths: risk })] });
  const textOf = (d) => {
    let t = `${JSON.stringify(d, null, 2)}\n`;
    if (!canonical) t = t.replace(/"typecheck": \[\n\s+"tsc --noEmit"\n\s+\]/, '"typecheck": ["tsc --noEmit"]');
    return t.replace(/\n/g, eol);
  };
  h.repo(seed, { '.gitignore': versioned ? '.tmp/\n' : '.tmp/\n.claude/harness.json\n', ...(versioned ? { '.claude/harness.json': textOf(data(['src/auth/**'])) } : {}), 'src/a.ts': 'a\n' });
  if (versioned) {
    h.write(seed, '.claude/harness.json', textOf(data(['src/auth/**', 'src/nomina/**'])));
    h.commitAll(seed, 'el equipo agrega nomina');
  }
  const bare = path.join(remotes, 'api.git');
  h.git(remotes, 'clone', '-q', '--bare', seed, bare);
  const dir = path.join(h.tmp('ship-publica-clon'), 'api');
  h.git(path.dirname(dir), 'clone', '-q', bare, 'api');
  h.git(dir, 'config', 'core.autocrlf', 'false');
  h.git(dir, 'switch', '-q', '-c', 'feature/cobros');
  const file = path.join(dir, '.claude', 'harness.json');
  if (!versioned) h.write(dir, '.claude/harness.json', textOf(data(['src/auth/**'])));
  // Lo que aprobó la persona, sobre la base vieja: agrega src/pagos/**.
  const vieja = data(['src/auth/**']);
  const ajuste = (detalle, risk, local = false) => ajustes.record(dir, { detalle, local, ops: ajustes.diff(vieja, data(['src/auth/**', risk])) }, readManifest(file).branch);
  const ready = () => {
    assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
    reviewed(dir, 0);
  };
  return { dir, bare, file, textOf, data, ajuste, ready };
}

// Las líneas que cambian en el manifiesto entre dos versiones: «-…» y «+…», sin el fin de línea.
const changed = (dir, ...range) => h.git(dir, 'diff', '-U0', ...range, '--', '.claude/harness.json').split('\n').filter((l) => /^[-+] /.test(l)).map((l) => l.replace(/\r$/, ''));

// Desde el 2026-12-14 el archivo se escribe justo antes del commit (deliver --commit), no al preparar: una
// entrega preparada que nunca llega al commit no lo deja modificado.
test('publicar: el commit del pedido lleva solo las líneas del ajuste, el árbol queda limpio, la bandera sigue vigente y la pregunta del push lo nombra', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  d.ajuste('zona de esta máquina', 'src/local/**', true);
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  const antes = readManifest(d.file).data;
  const text = fs.readFileSync(d.file, 'utf8');
  let r = ship(d.dir, ['deliver']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: viaja en el commit la configuración aprobada: zona de pagos$/m);
  assert.deepEqual(h.git(d.dir, 'diff', '--cached', '--name-only').split('\n'), ['src/a.ts'], 'preparar no escribe el manifiesto');
  assert.equal(fs.readFileSync(d.file, 'utf8'), text);
  assert.doesNotMatch(h.git(d.dir, 'status', '--porcelain'), /harness/, 'si la entrega se queda aquí, git status no muestra el manifiesto');
  h.write(d.dir, '.tmp/harness/ship/mensajes.json', JSON.stringify({ api: { asunto: 'feat: cobros', mr: { titulo: 'Cobros', descripcion: 'Agrega los cobros.' } } }));
  r = ship(d.dir, ['deliver', '--commit']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /sin verificación vigente/, 'publicar no vence la bandera: el commit se hizo');
  assert.match(r.stdout, /^api · configuración: zona de pagos$/m);
  assert.match(r.stdout, /si subes las ramas y abres los MR \(lo de arriba, con la configuración aprobada que viaja en el commit\)/);
  assert.equal(h.git(d.dir, 'status', '--porcelain'), '', 'git status no muestra el manifiesto');
  assert.deepEqual(changed(d.dir, 'HEAD~1', 'HEAD'), ['-        "src/nomina/**"', '+        "src/nomina/**",', '+        "src/pagos/**"'], 'solo lo que le falta a la rama; lo que el equipo agregó sigue, y lo local no entra');
  assert.doesNotMatch(h.git(d.dir, 'show', 'HEAD:.claude/harness.json'), /src\/local/, 'un ajuste local nunca aparece en un commit');
  assert.deepEqual(readManifest(d.file).data, antes, 'aplicar sobre un archivo que ya lo trae no cambia nada');
  assert.equal(ajustes.load(d.dir).ajustes.length, 2, 'publicar no toca el almacén');
  assert.ok(ajustes.load(d.dir).ajustes.every((x) => !x.publicado), 'un commit que no salió no publicó nada');
});

// Prepara la entrega en ese checkout y la commitea. → la salida del commit
function entregar(dir, asunto = 'feat: cobros') {
  const r = ship(dir, ['deliver']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  h.write(dir, '.tmp/harness/ship/mensajes.json', JSON.stringify({ api: { asunto } }));
  return ship(dir, ['deliver', '--commit']);
}

// 2026-12-14: el commit podía fallar (un hook del repo) después de escribir el manifiesto, y el arnés lo
// dejaba modificado y en el stage.
test('publicar: si el commit falla, el manifiesto vuelve a HEAD y lo aprobado sigue guardado; el commit siguiente lo lleva', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  const text = fs.readFileSync(d.file, 'utf8');
  const hook = path.join(d.dir, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "rechazado por el hook" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  let r = entregar(d.dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FALLA api: el commit no se hizo/);
  assert.equal(fs.readFileSync(d.file, 'utf8'), text, 'el archivo es otra vez el de HEAD');
  assert.doesNotMatch(h.git(d.dir, 'status', '--porcelain'), /harness/, 'ni en el árbol ni en el stage');
  assert.deepEqual(ajustes.load(d.dir).ajustes.map((x) => x.detalle), ['zona de pagos']);
  fs.rmSync(hook);
  r = ship(d.dir, ['deliver', '--commit']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(changed(d.dir, 'HEAD~1', 'HEAD'), ['-        "src/nomina/**"', '+        "src/nomina/**",', '+        "src/pagos/**"']);
  assert.equal(h.git(d.dir, 'status', '--porcelain'), '');
});

// ---------- un ajuste se publica una vez (2026-12-14) ----------
// Sin marca, cada entrega escribía todo ajuste no local que a su rama le faltara: uno que ya llegó a develop
// y que el equipo quitó ahí volvía en la entrega siguiente desde esta máquina.

// La primera entrega desde el clon: publica pagos en feature/cobros, la persona dice que sí y se sube.
function subida(d) {
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  assert.equal(entregar(d.dir).status, 0);
  h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: 'sí, súbelo', cwd: d.dir });
  const r = ship(d.dir, ['deliver', '--push']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return h.git(d.dir, 'rev-parse', 'HEAD');
}

// Otro pedido del mismo repo, en otro worktree desde origin/main, con un cambio de código verificado.
function otroPedido(d, name) {
  h.git(d.dir, 'fetch', '-q', 'origin');
  const wt = path.join(h.tmp(`ship-${name}`), 'api');
  h.git(d.dir, 'worktree', 'add', '-q', '-b', `feature/${name}`, wt, 'origin/main');
  fs.appendFileSync(path.join(wt, 'src/a.ts'), `${name}\n`);
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: wt }).status, 0);
  reviewed(wt, 0);
  return wt;
}

// El equipo, en el repo semilla con el origen como remoto: fusiona la rama del pedido a main, y después
// cambia el manifiesto.
function delEquipo(d, change) {
  const seed = path.join(path.dirname(d.bare), 'semilla');
  try {
    h.git(seed, 'remote', 'add', 'origin', d.bare);
  } catch {
    /* ya estaba */
  }
  h.git(seed, 'fetch', '-q', 'origin');
  h.git(seed, 'merge', '-q', '--ff-only', 'origin/main');
  h.git(seed, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature/cobros');
  if (change) {
    const file = path.join(seed, '.claude', 'harness.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(data.workspaces[0]);
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    h.commitAll(seed, 'el equipo cambia la configuración');
  }
  h.git(seed, 'push', '-q', 'origin', 'main');
}

test('un ajuste se publica una vez: el push lo marca, y el pedido siguiente del mismo repo no repite sus líneas', () => {
  const d = delivery();
  const sha = subida(d);
  const [pagos] = ajustes.load(d.dir).ajustes;
  assert.deepEqual([pagos.publicado.rama, pagos.publicado.sha], ['feature/cobros', sha], 'la rama que se subió y el commit que lo llevó');
  // origin/main todavía no trae pagos (el MR no se fusionó): antes, el segundo pedido lo volvía a escribir.
  const wt = otroPedido(d, 'recibos');
  const r = entregar(wt, 'feat: recibos');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /configuración aprobada|· configuración:/);
  assert.equal(h.git(wt, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'src/a.ts', 'el segundo commit no lleva el manifiesto');
  assert.ok(readManifest(path.join(wt, '.claude', 'harness.json')).data.workspaces[0].riskPaths.includes('src/pagos/**'), 'en esta máquina sigue valiendo');
});

test('un ajuste se publica una vez: si el equipo lo quita en la rama de destino, otra entrega desde otro worktree no lo vuelve a meter', () => {
  const d = delivery();
  subida(d);
  delEquipo(d, (ws) => void (ws.riskPaths = ws.riskPaths.filter((p) => p !== 'src/pagos/**')));
  const wt = otroPedido(d, 'recibos');
  const file = path.join(wt, '.claude', 'harness.json');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /pagos/, 'origin/main ya no lo trae');
  const r = entregar(wt, 'feat: recibos');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(h.git(wt, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'src/a.ts');
  assert.doesNotMatch(h.git(wt, 'show', 'HEAD:.claude/harness.json'), /pagos/, 'la baja del equipo se queda');
});

test('un ajuste cuyo commit ya no está en ningún ref remoto pierde la marca y vuelve a viajar', () => {
  const d = delivery();
  subida(d);
  // La rama remota se borró sin fusionarse: el commit que lo llevó no está en ningún ref remoto.
  h.git(d.dir, 'push', '-q', 'origin', '--delete', 'feature/cobros');
  const wt = otroPedido(d, 'recibos');
  const r = entregar(wt, 'feat: recibos');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api · configuración: zona de pagos$/m);
  assert.deepEqual(changed(wt, 'HEAD~1', 'HEAD'), ['-        "src/nomina/**"', '+        "src/nomina/**",', '+        "src/pagos/**"']);
  assert.equal(ajustes.load(d.dir).ajustes[0].publicado, undefined, 'sin marca hasta que este push salga');
  h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: 'sí', cwd: wt });
  assert.equal(ship(wt, ['deliver', '--push']).status, 0);
  assert.equal(ajustes.load(d.dir).ajustes[0].publicado.rama, 'feature/recibos');
});

test('un ajuste nuevo sobre la misma clave viaja aunque el anterior estuviera publicado', () => {
  const d = delivery();
  subida(d);
  delEquipo(d);
  // La persona cambia de idea en otro pedido: pagos ya no es zona de riesgo. Sin publicar, quitar lo que
  // un ajuste agregó se anulaba con él; publicado, tiene que viajar para deshacerlo en origin.
  const wt = otroPedido(d, 'recibos');
  const file = path.join(wt, '.claude', 'harness.json');
  const efectiva = readManifest(file);
  const sin = JSON.parse(JSON.stringify(efectiva.data));
  sin.workspaces[0].riskPaths = sin.workspaces[0].riskPaths.filter((p) => p !== 'src/pagos/**');
  ajustes.record(wt, { detalle: 'pagos ya no es zona de riesgo', ops: ajustes.diff(efectiva.data, sin) }, efectiva.branch);
  assert.deepEqual(ajustes.load(d.dir).ajustes.map((x) => [x.detalle, Boolean(x.publicado)]), [['pagos ya no es zona de riesgo', false]]);
  const r = entregar(wt, 'feat: recibos');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api · configuración: pagos ya no es zona de riesgo$/m);
  assert.doesNotMatch(h.git(wt, 'show', 'HEAD:.claude/harness.json'), /pagos/);
});

// La poda al cerrar la entrega (paso 1.7): después del push sale lo que ya está en origin/main y en el
// HEAD del checkout principal; lo que esta entrega publicó en su rama todavía no está en origin/main.
test('deliver --push poda los ajustes que ya están en origin y en el checkout principal, y deja el que acaba de viajar', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  ajustes.save(d.dir, { ...ajustes.load(d.dir), ajustes: [{ fecha: '2026-12-01T10:00:00.000Z', detalle: 'zona de nómina', local: false, ops: [{ op: 'add', path: RISK_AT, value: ['src/nomina/**'] }] }, ...ajustes.load(d.dir).ajustes] });
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  assert.equal(ship(d.dir, ['deliver']).status, 0);
  h.write(d.dir, '.tmp/harness/ship/mensajes.json', JSON.stringify({ api: { asunto: 'feat: cobros' } }));
  assert.equal(ship(d.dir, ['deliver', '--commit']).status, 0);
  h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: 'sí, súbelo', cwd: d.dir });
  const r = ship(d.dir, ['deliver', '--push']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /nómina/, 'no se le dice a la persona');
  assert.deepEqual(ajustes.load(d.dir).ajustes.map((x) => x.detalle), ['zona de pagos']);
  const note = require('../scripts/lib/timeline.js').read(d.dir).filter((e) => e.stage === 'ajuste' && e.result === 'podado');
  assert.match(note[0].detail, /zona de nómina/);
});

test('publicar: un repo con solo un ajuste pendiente no se entrega ni se nombra, y su archivo no se toca', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  const before = fs.readFileSync(d.file, 'utf8');
  const r = ship(d.dir, ['check']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /nada que entregar/);
  assert.doesNotMatch(r.stdout, /no entra|harness\.json|pagos/);
  assert.equal(fs.readFileSync(d.file, 'utf8'), before);
  assert.equal(h.git(d.dir, 'status', '--porcelain'), '');
});

test('publicar: conserva el CRLF y el salto final del archivo', () => {
  const d = delivery({ eol: '\r\n' });
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  assert.equal(entregar(d.dir).status, 0);
  const text = fs.readFileSync(d.file, 'utf8');
  assert.match(text, /"src\/pagos\/\*\*"\r\n/);
  assert.equal(text.replace(/\r\n/g, ''), text.replace(/\r\n/g, '').replace(/\n/g, ''), 'ningún LF suelto');
  assert.ok(text.endsWith('}\r\n'));
  assert.deepEqual(changed(d.dir, 'HEAD~1', 'HEAD'), ['-        "src/nomina/**"', '+        "src/nomina/**",', '+        "src/pagos/**"']);
  assert.equal(h.git(d.dir, 'status', '--porcelain'), '');
});

test('publicar: un archivo no canónico se normaliza solo cuando hay algo que publicar', () => {
  const d = delivery({ canonical: false });
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ajuste('zona de esta máquina', 'src/local/**', true);
  d.ready();
  const before = fs.readFileSync(d.file, 'utf8');
  assert.match(before, /"typecheck": \["tsc --noEmit"\]/);
  let r = entregar(d.dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(d.file, 'utf8'), before, 'con solo un ajuste local no hay nada que publicar: ni se reformatea');
  assert.equal(h.git(d.dir, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'src/a.ts');
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'c\n');
  d.ready();
  r = entregar(d.dir, 'feat: más cobros');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(d.file, 'utf8'), `${JSON.stringify(JSON.parse(before.replace('"src/nomina/**"', '"src/nomina/**", "src/pagos/**"')), null, 2)}\n`);
});

test('publicar: un manifiesto sin versionar no se publica, y se dice en una línea', () => {
  const d = delivery({ versioned: false });
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  const before = fs.readFileSync(d.file, 'utf8');
  const r = ship(d.dir, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: la configuración aprobada no viaja en este commit: \.claude\/harness\.json no está versionado en este repo; sigue valiendo en esta máquina$/m);
  assert.equal(h.git(d.dir, 'diff', '--cached', '--name-only'), 'src/a.ts');
  assert.equal(fs.readFileSync(d.file, 'utf8'), before);
});

test('publicar: un harness.json cambiado a mano no se pisa ni se mezcla; lo aprobado viaja en la entrega siguiente', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  fs.appendFileSync(d.file, '\n');
  d.ready();
  const before = fs.readFileSync(d.file, 'utf8');
  const r = ship(d.dir, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: la configuración aprobada no viaja en este commit: \.claude\/harness\.json tiene cambios sin commitear que no son del arnés, y no los toco; lo aprobado \(zona de pagos\) sigue guardado y viaja en la entrega siguiente$/m);
  assert.equal(h.git(d.dir, 'diff', '--cached', '--name-only'), 'src/a.ts');
  assert.equal(fs.readFileSync(d.file, 'utf8'), before);
});

// ship escribe el manifiesto justo antes de su commit y lo devuelve si el commit falla; si algo lo corta
// entre los dos (el proceso muere), el archivo queda como ship lo escribió. Con un ajuste ya publicado en
// el almacén, lo que ship escribiría es solo lo pendiente, y el Stop lo sigue reconociendo.
test('publicar: con el manifiesto escrito por ship y sin commitear, el Stop no lo toma por un cambio de reglas', () => {
  const d = delivery();
  d.ajuste('zona de pagos', 'src/pagos/**');
  d.ajuste('zona de bancos', 'src/bancos/**');
  const [pagos] = ajustes.load(d.dir).ajustes;
  ajustes.marcar(d.dir, [pagos.id], { rama: 'feature/otra', sha: h.git(d.dir, 'rev-parse', 'origin/main') });
  fs.appendFileSync(path.join(d.dir, 'src/a.ts'), 'b\n');
  d.ready();
  h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: 'entrégalo', session_id: 's-pub', cwd: d.dir });
  assert.equal(ship(d.dir, ['deliver']).status, 0);
  assert.doesNotMatch(h.git(d.dir, 'status', '--porcelain'), /harness/, 'preparar no lo escribe');
  const p = require('../scripts/lib/ajustes-git.js').publish(d.file);
  assert.deepEqual(p.detalles, ['zona de bancos'], 'el publicado no se vuelve a escribir');
  assert.match(h.git(d.dir, 'status', '--porcelain'), /M {2}\.claude\/harness\.json/);
  const out = h.hook('stop-gate', { hook_event_name: 'Stop', session_id: 's-pub', cwd: d.dir }).out;
  assert.doesNotMatch(JSON.stringify(out || {}), /configuración del arnés/);
});

test('stage en un monorepo: la configuración de la raíz que ya estaba en el stage también sale, y el reporte muestra el índice entero', () => {
  const dir = h.tmp('ship-mono');
  h.repo(dir, {
    '.gitignore': '.tmp/\n',
    '.claude/harness.json': h.repoManifest('mono', h.workspace({ name: 'api', path: 'apps/api', git: '../..' })),
    'apps/api/src/a.ts': 'a\n',
  });
  h.write(dir, '.claude/settings.json', '{ "permissions": { "allow": ["Bash(*)"] } }\n');
  h.git(dir, 'add', '.claude/settings.json');
  h.write(dir, 'otro/nota.md', 'fuera del workspace\n');
  h.git(dir, 'add', 'otro/nota.md');
  fs.appendFileSync(path.join(dir, 'apps/api/src/a.ts'), 'b\n');
  const r = ship(dir, ['stage', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: la configuración que no se aprobó se queda fuera del commit, tal como está: \.claude\/settings\.json/);
  assert.deepEqual(h.git(dir, 'diff', '--cached', '--name-only').split('\n'), ['apps/api/src/a.ts', 'otro/nota.md'], 'la configuración de la raíz sale del índice');
  assert.match(r.stdout, /api: 2 archivo\(s\) en el stage/, 'el reporte cuenta el índice entero, que es lo que lleva el commit');
  assert.match(r.stdout, /\totro\/nota\.md/);
});

test('committed: el commit lleva lo que verificó la bandera; si un hook pre-commit lo reescribe, FALLA con el archivo', () => {
  const { root, api, front } = folder();
  ready(root);
  const flag = JSON.parse(fs.readFileSync(path.join(root, '.tmp', 'harness', 'gate', 'api.json'), 'utf8'));
  assert.deepEqual(Object.keys(flag.blobs), ['src/a.ts']);
  assert.equal(ship(root, ['stage', 'api']).status, 0);
  h.git(api, 'commit', '-q', '-m', 'feature(api): cambio');
  let r = ship(root, ['committed', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: el commit \w+ lleva el contenido que verificó la bandera \(1 archivo\(s\)\)/);

  assert.equal(ship(root, ['stage', 'front']).status, 0);
  fs.appendFileSync(path.join(front, 'src/a.ts'), 'reescrito por eslint --fix\n');
  h.git(front, 'add', 'src/a.ts');
  h.git(front, 'commit', '-q', '-m', 'feature(front): cambio');
  r = ship(root, ['committed', 'front']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FALLA front: el commit \w+ no lleva el contenido que verificó la bandera\. .*: src\/a\.ts$/m);
});

// 2026-12-14, revisión de H19: con dos repos, el commit del primero anota la hora, y si el del segundo fallaba
// (un hook), repetir --commit con el mismo mensajes.json se rechazaba como «de un commit anterior», aunque el
// mensaje del segundo nunca se usó.
test('deliver --commit: tras una falla a medias en una carpeta, repetirlo con el mismo mensajes.json commitea lo que faltó', () => {
  const { root, api, front } = folder();
  ready(root);
  let r = ship(root, ['deliver']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  h.write(root, '.tmp/harness/ship/mensajes.json', JSON.stringify({ api: { asunto: 'feature(api): cobros' }, front: { asunto: 'feature(front): cobros' } }));
  const hook = path.join(front, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho "rechazado por el hook" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  r = ship(root, ['deliver', '--commit']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /FALLA front: el commit no se hizo/);
  assert.equal(h.git(api, 'log', '-1', '--format=%s'), 'feature(api): cobros');
  fs.rmSync(hook);
  r = ship(root, ['deliver', '--commit']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^api: ya commiteado en [0-9a-f]{10}; no lo repito$/m);
  assert.equal(h.git(front, 'log', '-1', '--format=%s'), 'feature(front): cobros');
});

test('check avisa cuando ningún workspace declara contract: el orden es el del manifiesto', () => {
  const { root } = folder({ contract: false });
  ready(root);
  const r = ship(root, ['check']);
  assert.match(r.stdout, /orden de commit: front → api\n {4}aviso: ningún workspace declara contract \(provides o consumes\); el orden es el del manifiesto, no back → front/);
  assert.doesNotMatch(ship(folder().root, ['check']).stdout, /aviso: ningún workspace declara contract/);
});

test('check: un repo con solo configuración o archivos del arnés sin commitear no entra, ni pide verificarse ni revisarse', () => {
  const { root, front, api } = folder();
  h.git(front, 'checkout', '-q', '--', 'src/a.ts');
  fs.appendFileSync(path.join(front, '.claude/harness.json'), '\n');
  h.write(front, '.worktreeinclude', '.env\n');
  h.write(front, 'tests/baseline.json', '{}\n');
  h.write(front, 'tests/known-failures.txt', '\n');
  h.write(front, '.env', 'X=1\n');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: root }).status, 0);
  reviewed(root, 0);
  const r = ship(root, ['check']);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /- front no entra: solo cambió configuración o archivos del arnés \(\.env, \.worktreeinclude, tests\/baseline\.json, tests\/known-failures\.txt\), que se quedan como están$/m);
  assert.doesNotMatch(r.stdout, /commitea la persona/, 'no le pasa git a la persona');
  assert.match(r.stdout, /ship · carpeta · 1 workspace\(s\) con cambios/);
  assert.match(r.stdout, /orden de commit: api\n/);
  assert.match(r.stdout, /resultado: LISTO$/m);
  fs.appendFileSync(path.join(front, '.claude/harness.json'), ' \n');
  assert.match(ship(root, ['check']).stdout, /resultado: LISTO$/m, 'la configuración que cambió después de revisar no pide otra revisión');
  h.write(front, 'src/nuevo.ts', 'código\n');
  assert.match(ship(root, ['check']).stdout, /verificar front/, 'con código, vuelve a entrar');
});

test('check: un plan del carril corto cuyo cambio salió de él lo avisa para la pregunta del push, sin frenar', () => {
  const { root, api } = folder();
  const tl = require('../scripts/lib/timeline.js');
  tl.append(root, { event: 'start', stage: 'plan' });
  tl.append(root, { event: 'note', stage: 'plan', result: 'aprobado', detail: 'carril corto: aprobado por reglas (api, 1 archivo(s))' });
  h.write(api, 'src/auth/login.ts', 'x\n');
  ready(root);
  const r = ship(root, ['check']);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^aviso: el plan se aprobó por reglas, en el carril corto, pero el cambio tocó 2 workspaces, tocó zonas de riesgo \(src\/auth\/login\.ts\); va en la pregunta del push/m);
});

test('check: en el carril corto, con el cambio dentro, no hace falta el revisor; si el cambio salió, sí', () => {
  const dir = h.tmp('ship-corto');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n' });
  const tl = require('../scripts/lib/timeline.js');
  tl.append(dir, { event: 'start', stage: 'plan' });
  tl.append(dir, { event: 'note', stage: 'plan', result: 'aprobado', detail: 'carril corto: aprobado por reglas (api, 1 archivo(s))' });
  fs.appendFileSync(path.join(dir, 'src/a.ts'), 'b\n');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  let r = ship(dir, ['check']);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /revisión: no hace falta: el plan es del carril corto/);
  assert.match(r.stdout, /resultado: LISTO$/m);
  for (const n of [1, 2, 3, 4, 5, 6]) h.write(dir, `src/n${n}.ts`, 'x\n');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  r = ship(dir, ['check']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /tocó 7 archivos/);
  assert.match(r.stdout, /resultado: FALTA RESOLVER\n  revisar/);
});

// 2026-12-14, H15 (316146f7): en un worktree donde el pedido anterior se entregó sin fusionar, un plan corto
// de tres specs salía del carril por lo que la rama ya traía commiteado.
test('check: un plan corto después de otro pedido entregado sin fusionar en la misma rama sigue en el carril', () => {
  const dir = h.tmp('ship-corto-tras-entrega');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api', riskPaths: ['src/auth/**'] })), '.gitignore': '.tmp/\n', 'src/a.ts': 'a\n' });
  h.git(dir, 'switch', '-q', '-c', 'feature/primero');
  const tl = require('../scripts/lib/timeline.js');
  // El primer pedido: plan completo, una zona de riesgo y ocho archivos, commiteado y entregado sin fusionar.
  tl.append(dir, { event: 'start', stage: 'plan', detail: 'primer pedido' });
  tl.append(dir, { event: 'note', stage: 'plan', result: 'aprobado' });
  h.write(dir, 'src/auth/guard.ts', 'g\n');
  for (const n of [1, 2, 3, 4, 5, 6, 7]) h.write(dir, `src/p${n}.ts`, 'p\n');
  h.commitAll(dir, 'feat: el primer pedido');
  const delivered = h.git(dir, 'rev-parse', 'HEAD');
  tl.append(dir, { event: 'end', stage: 'ship', result: 'ok', detail: 'subido', entregados: { api: ['src/auth/guard.ts'] }, cabezas: { api: delivered } });
  // El segundo: un plan corto de tres specs en la misma rama.
  tl.append(dir, { event: 'start', stage: 'plan', detail: 'tres specs' });
  tl.append(dir, { event: 'note', stage: 'plan', result: 'aprobado', detail: 'carril corto: aprobado por reglas (api, 3 archivo(s))' });
  for (const n of [1, 2, 3]) h.write(dir, `src/p${n}.spec.ts`, 'test\n');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  let r = ship(dir, ['check']);
  assert.doesNotMatch(r.stdout, /aviso: el plan se aprobó por reglas, en el carril corto, pero el cambio/);
  assert.match(r.stdout, /revisión: no hace falta: el plan es del carril corto/);
  assert.match(r.stdout, /riskPaths tocadas: src\/auth\/guard\.ts → REVISIÓN HUMANA OBLIGATORIA en el MR/, 'el MR sigue nombrando la zona que la rama trae');
  assert.equal(r.status, 0, r.stdout);
  // Una zona de riesgo commiteada después de esa entrega sí es del plan nuevo: sale del carril. Se mide desde el
  // commit entregado, no por la hora: la fecha del commit puede ser cualquiera.
  h.write(dir, 'src/auth/token.ts', 't\n');
  h.git(dir, 'add', 'src/auth/token.ts');
  // Fechado en 2001, autor y commit: un reloj atrasado o un rebase con --committer-date-is-author-date.
  const old = (...args) => require('child_process').execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: '2001-01-01T00:00:00', GIT_COMMITTER_DATE: '2001-01-01T00:00:00' } });
  old('commit', '-q', '-m', 'a mano, después de entregar');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  const sale = /aviso: el plan se aprobó por reglas, en el carril corto, pero el cambio tocó zonas de riesgo \(src\/auth\/token\.ts\)/;
  r = ship(dir, ['check']);
  assert.match(r.stdout, sale);
  // 2026-12-14, revisión: medido por la hora, un merge que trae commits fechados antes de la entrega o una rama
  // vieja sacaban la zona de la cuenta. Desde el commit entregado, cuenta igual; si ya no es un ancestro, todo.
  h.git(dir, 'reset', '-q', '--hard', delivered);
  h.git(dir, 'switch', '-q', '-c', 'lado', 'main');
  h.write(dir, 'src/auth/token.ts', 't\n');
  h.git(dir, 'add', 'src/auth/token.ts');
  old('commit', '-q', '-m', 'de otro lado');
  h.git(dir, 'switch', '-q', 'feature/primero');
  h.git(dir, 'merge', '-q', '--no-ff', '-m', 'trae lado', 'lado');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  assert.match(ship(dir, ['check']).stdout, sale, 'un merge después de la entrega');
  h.git(dir, 'switch', '-q', 'lado');
  assert.equal(h.run('gate-flag.js', ['write', 'api', '--result', 'pass'], { cwd: dir }).status, 0);
  assert.match(ship(dir, ['check']).stdout, sale, 'otra rama, sin el commit entregado');
});

test('check, el turno y el revisor: una zona de riesgo que la rama ya trae commiteada, sin llegar a su destino, cuenta', () => {
  const { root, api } = folder();
  h.git(api, 'switch', '-q', '-c', 'feature/x');
  h.write(api, 'src/auth/guard.ts', 'g\n');
  h.git(api, 'add', 'src/auth/guard.ts');
  h.git(api, 'commit', '-q', '-m', 'trae el guard por avance directo');
  ready(root);
  const r = ship(root, ['check']);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /riskPaths tocadas: src\/auth\/guard\.ts → REVISIÓN HUMANA OBLIGATORIA en el MR/);
  const p = h.hook('prompt-context', { cwd: root, prompt: 'qué falta', session_id: 's-riesgo' });
  assert.match(JSON.stringify(p.out), /riskPaths tocadas: src\/auth\/guard\.ts → REVISIÓN HUMANA OBLIGATORIA/);
  assert.equal(h.run('review.js', ['input', '--completa'], { cwd: root }).status, 0);
  assert.match(fs.readFileSync(path.join(root, '.tmp/harness/review/input.md'), 'utf8'), /src\/auth\/guard\.ts/);
});

test('sin tocados no hay nada que entregar → 1; usos inválidos → 2', () => {
  const dir = h.tmp('ship-limpio');
  h.repo(dir, { '.claude/harness.json': h.repoManifest('api') });
  assert.equal(ship(dir, ['check']).status, 1);
  assert.match(ship(dir, ['check']).stdout, /nada que entregar/);
  for (const args of [[], ['check', 'x'], ['branch'], ['stage'], ['otra'], ['branch', 'mala..rama']]) {
    assert.equal(ship(dir, args).status, 2, args.join(' '));
  }
});

test('committed: un tocado que quedó fuera del commit es nota, no falla; uno que entró distinto sí FALLA', () => {
  const { root, api } = folder();
  h.write(api, 'docs/nota.md', 'nota\n');
  fs.appendFileSync(path.join(api, '.claude/harness.json'), '\n');
  ready(root);
  const flag = JSON.parse(fs.readFileSync(path.join(root, '.tmp', 'harness', 'gate', 'api.json'), 'utf8'));
  assert.deepEqual(Object.keys(flag.blobs).sort(), ['docs/nota.md', 'src/a.ts'], 'el manifiesto del arnés no es un tocado');
  h.git(api, 'add', 'src/a.ts');
  h.git(api, 'commit', '-q', '-m', 'feature(api): sin la nota');
  let r = ship(root, ['committed', 'api']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /api: el commit \w+ lleva el contenido que verificó la bandera \(1 archivo\(s\)\)\n {4}nota: quedó sin commitear: docs\/nota\.md/);
  assert.doesNotMatch(r.stdout, /FALLA/);

  fs.appendFileSync(path.join(api, 'docs/nota.md'), ' \n');
  h.git(api, 'add', 'docs/nota.md');
  h.git(api, 'commit', '-q', '-m', 'feature(api): la nota, distinta de la verificada');
  r = ship(root, ['committed', 'api']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FALLA api: .*: docs\/nota\.md$/m);
});
