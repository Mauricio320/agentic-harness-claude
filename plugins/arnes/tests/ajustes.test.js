'use strict';
// Los ajustes aprobados viven fuera del árbol (lib/ajustes.js, etapa 1 de la 0.9.0). Origen: en
// 57995e1b, 9ad32965 y c97beca0 el harness.json versionado quedó modificado por un ajuste, git se negó a
// cambiar de rama, y la persona terminó corriendo git a mano; en 57995e1b ship subió además la copia
// vieja entera y le quitaba a develop unas 250 líneas.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const a = require('../scripts/lib/ajustes.js');
const h = require('./helpers.js');

const ws = (over = {}) => ({ name: 'api', path: '.', git: '.', commands: { typecheck: ['tsc --noEmit'] }, ...over });
const manifest = (...wss) => ({ version: 1, name: 'api', workspaces: wss.length ? wss : [ws()] });
const clone = (v) => JSON.parse(JSON.stringify(v));

test('valor simple: diff da una operación y apply la reproduce', () => {
  const antes = manifest(ws({ defaultBranch: 'main' }));
  const despues = manifest(ws({ defaultBranch: 'develop' }));
  const ops = a.diff(antes, despues);
  assert.deepEqual(ops, [{ op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' }]);
  const r = a.apply(antes, ops);
  assert.deepEqual(r.data, despues);
  assert.deepEqual(r.skipped, []);
  assert.equal(antes.workspaces[0].defaultBranch, 'main', 'apply no toca la base que recibe');
  assert.deepEqual(a.diff(antes, clone(antes)), [], 'sin cambios no hay operaciones');
  assert.deepEqual(a.diff(manifest(ws()), manifest(ws({ stack: 'nest' }))), [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'nest' }], 'un campo nuevo');
  assert.deepEqual(a.diff(manifest(ws({ stack: 'nest' })), manifest(ws())), [{ op: 'unset', path: ['workspaces', { name: 'api' }, 'stack'] }], 'un campo que se quita');
});

test('lista de textos: agregar y quitar miembros, con el orden de la base y lo nuevo al final', () => {
  const antes = manifest(ws({ riskPaths: ['a/**', 'b/**', 'c/**'] }));
  const despues = manifest(ws({ riskPaths: ['a/**', 'c/**', 'd/**', 'e/**'] }));
  const ops = a.diff(antes, despues);
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  assert.deepEqual(ops, [
    { op: 'remove', path: at, value: ['b/**'] },
    { op: 'add', path: at, value: ['d/**', 'e/**'] },
  ]);
  assert.deepEqual(a.apply(antes, ops).data, despues);
  // Una lista que no existía también se arma con miembros: si después el equipo agrega las suyas,
  // el ajuste no las pisa.
  const nueva = a.diff(manifest(ws()), manifest(ws({ forbidden: ['npm run lint'] })));
  assert.deepEqual(nueva, [{ op: 'add', path: ['workspaces', { name: 'api' }, 'forbidden'], value: ['npm run lint'] }]);
  // Reordenar no se puede decir con miembros: la lista se reemplaza entera.
  const orden = a.diff(manifest(ws({ commands: { typecheck: ['a', 'b'] } })), manifest(ws({ commands: { typecheck: ['b', 'a'] } })));
  assert.deepEqual(orden, [{ op: 'set', path: ['workspaces', { name: 'api' }, 'commands', 'typecheck'], value: ['b', 'a'] }]);
  // Cambiar de tipo (specPattern de texto a lista) también reemplaza.
  const tipo = a.diff(manifest(ws({ specPattern: '{dir}/{name}.spec.ts' })), manifest(ws({ specPattern: ['{dir}/{name}.spec.ts', '{dir}/{name}.test.ts'] })));
  assert.deepEqual(tipo.map((o) => o.op), ['set']);
});

test('workspace nuevo: se agrega entero, emparejado por name; repos por path', () => {
  const antes = manifest(ws());
  const web = ws({ name: 'web', path: 'web', git: '..' });
  const despues = manifest(ws(), web);
  const ops = a.diff(antes, despues);
  assert.deepEqual(ops, [{ op: 'set', path: ['workspaces', { name: 'web' }], value: web }]);
  assert.deepEqual(a.apply(antes, ops).data, despues);
  // Quitar un workspace.
  assert.deepEqual(a.diff(despues, antes), [{ op: 'unset', path: ['workspaces', { name: 'web' }] }]);
  assert.deepEqual(a.apply(despues, a.diff(despues, antes)).data, antes);
  // El orden de los workspaces no es un cambio.
  assert.deepEqual(a.diff(manifest(ws(), web), manifest(web, ws())), []);
  // En una composición, los repos van por path.
  const comp = { version: 1, name: 'c', repos: [{ path: 'api' }, { path: 'client' }] };
  const comp2 = { version: 1, name: 'c', repos: [{ path: 'api', contract: { provides: ['dto/**'] } }, { path: 'client' }] };
  assert.deepEqual(a.diff(comp, comp2), [{ op: 'set', path: ['repos', { path: 'api' }, 'contract'], value: { provides: ['dto/**'] } }]);
  assert.deepEqual(a.apply(comp, a.diff(comp, comp2)).data, comp2);
});

test('aplicar sobre una base a la que el equipo le agregó otras riskPaths: quedan las dos', () => {
  const antes = manifest(ws({ riskPaths: ['src/auth/**'] }));
  const ops = a.diff(antes, manifest(ws({ riskPaths: ['src/auth/**', 'src/nomina/**'] })));
  // Después el equipo agrega la suya en develop y cambia otra cosa.
  const equipo = manifest(ws({ riskPaths: ['src/auth/**', 'prisma/migrations/**'], stack: 'nestjs' }));
  const r = a.apply(equipo, ops);
  assert.deepEqual(r.data.workspaces[0].riskPaths, ['src/auth/**', 'prisma/migrations/**', 'src/nomina/**']);
  assert.equal(r.data.workspaces[0].stack, 'nestjs', 'lo demás del equipo sigue');
  assert.deepEqual(r.skipped, []);
});

test('una operación sobre un workspace que ya no existe se salta y se informa en una línea, sin error', () => {
  const ops = a.diff(manifest(ws(), ws({ name: 'web', path: 'web' })), manifest(ws(), ws({ name: 'web', path: 'web', stack: 'next' })));
  const r = a.apply(manifest(ws()), ops);
  assert.deepEqual(r.data, manifest(ws()), 'la base queda como estaba');
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0], /^web · stack = "next": ya no está el workspace web$/);
  assert.doesNotMatch(r.skipped[0], /\n/);
});

test('aplicar dos veces da lo mismo', () => {
  const antes = manifest(ws({ riskPaths: ['a/**', 'b/**'], defaultBranch: 'main' }));
  const despues = manifest(ws({ riskPaths: ['a/**', 'c/**'], defaultBranch: 'develop', stack: 'x' }), ws({ name: 'web', path: 'web' }));
  const ops = a.diff(antes, despues);
  const una = a.apply(antes, ops).data;
  assert.deepEqual(una, despues);
  assert.deepEqual(a.apply(una, ops).data, una);
});

test('composición: agregar y luego quitar el mismo miembro se anulan; un valor nuevo reemplaza al anterior', () => {
  const base = manifest(ws({ riskPaths: ['a/**'] }));
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const primero = { fecha: '2026-12-14T10:00:00.000Z', detalle: 'agrega b', ops: [{ op: 'add', path: at, value: ['b/**', 'c/**'] }] };
  const segundo = { fecha: '2026-12-14T11:00:00.000Z', detalle: 'quita b', ops: [{ op: 'remove', path: at, value: ['b/**'] }] };
  const out = a.compose([primero], segundo, base);
  assert.deepEqual(out.map((x) => x.detalle), ['agrega b'], 'el segundo no cambia nada respecto de la rama más lo guardado: se va');
  assert.deepEqual(out[0].ops, [{ op: 'add', path: at, value: ['c/**'] }], 'del primero queda solo c');
  // Si el único miembro se anula, el ajuste entero se va.
  assert.deepEqual(a.compose([{ ...primero, ops: [{ op: 'add', path: at, value: ['b/**'] }] }], segundo, base), []);
  // Quitar un miembro que la rama sí trae no se anula con nada: queda.
  const quitaA = { fecha: '2026-12-14T12:00:00.000Z', detalle: 'quita a', ops: [{ op: 'remove', path: at, value: ['a/**'] }] };
  assert.deepEqual(a.compose([], quitaA, base).map((x) => x.detalle), ['quita a']);
  // Dos valores simples seguidos: gana el último, y si vuelve al de la rama no queda nada.
  const rama = ['workspaces', { name: 'api' }, 'defaultBranch'];
  const develop = { fecha: 'f1', detalle: 'develop', ops: [{ op: 'set', path: rama, value: 'develop' }] };
  const qa = { fecha: 'f2', detalle: 'qa', ops: [{ op: 'set', path: rama, value: 'qa' }] };
  assert.deepEqual(a.compose([develop], qa, base).map((x) => x.detalle), ['qa']);
  assert.deepEqual(a.compose([develop], { fecha: 'f3', detalle: 'quita', ops: [{ op: 'unset', path: rama }] }, base), []);
});

// El almacén es uno por repo y lo comparten el checkout principal y todos los worktrees, cada uno en su
// rama (2026-12-14). Un ajuste «agrega X» ya publicado en la rama de un pedido sin fusionar le sigue
// faltando a main: si al guardar otro ajuste en ese worktree se podara lo viejo contra el archivo de
// esa rama, main y los demás worktrees lo perderían. Solo prune (paso 1.7, contra origin) lo quita.
test('al guardar, lo que ya estaba guardado no se poda contra el archivo de la rama desde la que se guarda', () => {
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const rama = ['workspaces', { name: 'api' }, 'defaultBranch'];
  const agregaX = { fecha: '2026-12-14T10:00:00.000Z', detalle: 'agrega x', ops: [{ op: 'add', path: at, value: ['x/**'] }] };
  // La rama del pedido ya trae x (se publicó en su entrega); main no.
  const delPedido = manifest(ws({ riskPaths: ['a/**', 'x/**'] }));
  const otro = { fecha: '2026-12-14T11:00:00.000Z', detalle: 'rama develop', ops: [{ op: 'set', path: rama, value: 'develop' }] };
  const out = a.compose([agregaX], otro, delPedido);
  assert.deepEqual(out.map((x) => x.detalle), ['agrega x', 'rama develop'], 'agrega x sigue en el almacén');
  assert.deepEqual(out[0].ops, agregaX.ops, 'entero');
  // De lo nuevo sí se descarta lo que no cambia nada respecto de la rama más lo guardado, y lo viejo
  // queda entero aunque lo nuevo repita su miembro.
  const repetido = { fecha: 'f3', detalle: 'x otra vez y y', ops: [{ op: 'add', path: at, value: ['x/**', 'y/**'] }] };
  for (const desde of [delPedido, manifest(ws({ riskPaths: ['a/**'] }))]) {
    const out2 = a.compose([agregaX], repetido, desde);
    assert.deepEqual(out2.map((x) => x.ops), [agregaX.ops, [{ op: 'add', path: at, value: ['y/**'] }]]);
  }
  // Quitar en el pedido lo que agregaba un ajuste guardado: el viejo se va y el quitar queda, porque la
  // rama del pedido lo trae; en main no cambia nada.
  const quitaX = a.compose([agregaX], { fecha: 'f5', detalle: 'quita x', ops: [{ op: 'remove', path: at, value: ['x/**'] }] }, delPedido);
  assert.deepEqual(quitaX.map((x) => x.detalle), ['quita x']);
  assert.deepEqual(a.compose([agregaX], { fecha: 'f4', detalle: 'nada', ops: [{ op: 'add', path: at, value: ['a/**'] }] }, manifest(ws({ riskPaths: ['a/**'] }))).map((x) => x.detalle), ['agrega x']);
  // Lo mismo en disco, con record: main sigue viendo x.
  const dir = h.tmp('ajustes-compartido');
  h.repo(dir, { 'a.txt': 'a\n' });
  a.record(dir, agregaX, manifest(ws({ riskPaths: ['a/**'] })));
  a.record(dir, otro, delPedido);
  const main = a.effective(manifest(ws({ riskPaths: ['a/**'] })), a.load(dir).ajustes, () => []);
  assert.deepEqual(main.data.workspaces[0].riskPaths, ['a/**', 'x/**']);
  assert.equal(main.data.workspaces[0].defaultBranch, 'develop');
});

// Un ajuste se publica una vez (2026-12-14). Lo nuevo nunca hereda la marca de publicado, y deshacer lo
// que uno ya publicado agregó no se anula contra él: tiene que viajar para deshacerlo en origin.
test('composición con un ajuste publicado: lo nuevo va sin marca y no se anula contra él; lo que queda del viejo conserva la suya', () => {
  const base = manifest(ws({ riskPaths: ['a/**'] }));
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const rama = ['workspaces', { name: 'api' }, 'defaultBranch'];
  const marca = { rama: 'feature/x', sha: 'abc123', fecha: '2026-12-14T10:00:00.000Z' };
  const develop = { id: 'd1', fecha: 'f1', detalle: 'develop', local: false, publicado: marca, ops: [{ op: 'set', path: rama, value: 'develop' }] };
  // Otro valor sobre la misma clave: el viejo se va entero, el nuevo queda sin marca y con id propio.
  const qa = a.compose([develop], { fecha: 'f2', detalle: 'qa', publicado: marca, ops: [{ op: 'set', path: rama, value: 'qa' }] }, base);
  assert.deepEqual(qa.map((x) => [x.detalle, Boolean(x.publicado)]), [['qa', false]]);
  assert.match(qa[0].id, /^[0-9a-f]{12}$/);
  assert.notEqual(qa[0].id, 'd1');
  // Volver al valor de la rama: sin publicar se anulaba (ver «composición», arriba); publicado, queda.
  assert.deepEqual(a.compose([develop], { fecha: 'f3', detalle: 'quita', ops: [{ op: 'unset', path: rama }] }, base).map((x) => [x.detalle, Boolean(x.publicado)]), [['quita', false]]);
  // Agregar b y c, publicado; quitar b: lo que queda del viejo (c) sigue marcado, y quitar b viaja.
  const bc = { id: 'bc', fecha: 'f4', detalle: 'b y c', local: false, publicado: marca, ops: [{ op: 'add', path: at, value: ['b/**', 'c/**'] }] };
  const out = a.compose([bc], { fecha: 'f5', detalle: 'quita b', ops: [{ op: 'remove', path: at, value: ['b/**'] }] }, base);
  assert.deepEqual(out.map((x) => [x.detalle, x.ops, x.publicado]), [
    ['b y c', [{ op: 'add', path: at, value: ['c/**'] }], marca],
    ['quita b', [{ op: 'remove', path: at, value: ['b/**'] }], undefined],
  ]);
});

test('marcar y desmarcar por id; load le da un id fijo al que no tiene y descarta una marca sin commit', () => {
  const dir = h.tmp('ajustes-marca');
  h.repo(dir, { 'a.txt': 'a\n' });
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  a.save(dir, { ajustes: [
    { fecha: 'f1', detalle: 'viejo, sin id', local: false, ops: [{ op: 'add', path: at, value: ['b/**'] }] },
    { id: 'x1', fecha: 'f2', detalle: 'marca rota', local: false, publicado: { rama: 'r' }, ops: [{ op: 'add', path: at, value: ['c/**'] }] },
  ] });
  const [viejo, roto] = a.load(dir).ajustes;
  assert.match(viejo.id, /^[0-9a-f]{12}$/);
  assert.equal(a.load(dir).ajustes[0].id, viejo.id, 'el mismo en cada lectura');
  assert.equal(roto.publicado, undefined, 'una marca sin commit no vale');
  assert.equal(a.marcar(dir, [viejo.id], { rama: 'feature/x', sha: 'abc' }), true);
  const marcado = a.load(dir).ajustes[0];
  assert.equal(marcado.id, viejo.id, 'el id queda guardado');
  assert.deepEqual([marcado.publicado.rama, marcado.publicado.sha], ['feature/x', 'abc']);
  assert.match(marcado.publicado.fecha, /^\d{4}-\d\d-\d\dT/);
  assert.equal(a.load(dir).ajustes[1].publicado, undefined);
  assert.equal(a.marcar(dir, ['no-existe'], { rama: 'r', sha: 's' }), false);
  assert.equal(a.desmarcar(dir, [viejo.id]), true);
  assert.equal(a.load(dir).ajustes[0].publicado, undefined);
});

test('pending: lo que todavía cambia algo sobre una base, con los miembros que faltan', () => {
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const ops = [
    { op: 'add', path: at, value: ['a/**', 'b/**'] },
    { op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' },
    { op: 'set', path: ['workspaces', { name: 'web' }, 'stack'], value: 'next' },
  ];
  const base = manifest(ws({ riskPaths: ['a/**'], defaultBranch: 'develop' }));
  assert.deepEqual(a.pending(base, ops), [{ op: 'add', path: at, value: ['b/**'] }], 'lo que la rama ya trae y lo que no puede aplicarse no cuenta');
  assert.deepEqual(a.pending(a.apply(base, ops).data, ops), []);
});

test('merge3: las listas de textos quedan con la unión; el mismo valor simple cambiado en los dos lados lo gana el que llega', () => {
  const base = manifest(ws({ riskPaths: ['a/**'], defaultBranch: 'main', stack: 'nest' }));
  const nuestro = manifest(ws({ riskPaths: ['a/**', 'b/**'], defaultBranch: 'develop', stack: 'nest' }));
  const suyo = manifest(ws({ riskPaths: ['a/**', 'c/**'], defaultBranch: 'qa', stack: 'nestjs' }));
  const r = a.merge3(base, nuestro, suyo);
  assert.deepEqual(r.data.workspaces[0].riskPaths, ['a/**', 'b/**', 'c/**']);
  assert.equal(r.data.workspaces[0].defaultBranch, 'qa');
  assert.equal(r.data.workspaces[0].stack, 'nestjs', 'lo que solo cambió el que llega entra sin aviso');
  assert.equal(r.conflicts.length, 1);
  assert.match(r.conflicts[0], /^api · defaultBranch: los dos lados lo cambiaron; queda "qa", el que llega, y no "develop"$/);
  // Sin cambios del que llega, queda lo nuestro.
  assert.deepEqual(a.merge3(base, nuestro, base).data, nuestro);
});

test('storePath: la carpeta .git común, desde el checkout principal y desde un worktree, sin lanzar git; fuera de un repo, .tmp/harness', () => {
  const dir = h.tmp('ajustes-donde');
  h.repo(dir, { 'a.txt': 'a\n' });
  const main = a.storePath(dir);
  assert.equal(main, path.join(dir, '.git', 'arnes', 'ajustes.json'));
  const wt = h.nativeWorktree(dir, 'uno');
  assert.equal(fs.realpathSync.native(path.dirname(path.dirname(a.storePath(wt)))), fs.realpathSync.native(path.join(dir, '.git')), 'el worktree comparte el del principal');
  const suelta = h.tmp('ajustes-suelta');
  assert.equal(a.storePath(suelta), path.join(suelta, '.tmp', 'harness', 'ajustes.json'));
});

test('load, record y save: el formato en disco con meta, y prune quita lo que la rama ya trae', () => {
  const dir = h.tmp('ajustes-disco');
  h.repo(dir, { 'a.txt': 'a\n' });
  assert.deepEqual(a.load(dir).ajustes, [], 'sin almacén: vacío');
  const base = manifest(ws({ riskPaths: ['a/**'] }));
  const ops = a.diff(base, manifest(ws({ riskPaths: ['a/**', 'b/**'], defaultBranch: 'develop' })));
  a.record(dir, { detalle: 'api · rama develop y b', ops, local: false, fecha: '2026-12-14T10:00:00.000Z' }, base);
  a.record(dir, { detalle: 'puerto de esta máquina', local: true, ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }] }, base);
  const disk = JSON.parse(fs.readFileSync(a.storePath(dir), 'utf8'));
  assert.equal(disk.version, 1);
  assert.deepEqual(disk.meta, {});
  assert.deepEqual(disk.ajustes.map((x) => [x.detalle, x.local]), [['api · rama develop y b', false], ['puerto de esta máquina', true]]);
  assert.equal(disk.ajustes[0].fecha, '2026-12-14T10:00:00.000Z');
  assert.match(disk.ajustes[1].fecha, /^\d{4}-\d\d-\d\dT/, 'sin fecha, la de ahora');
  // meta queda para quien la necesite (la migración marca ahí que ya corrió).
  const s = a.load(dir);
  s.meta.migrado = '2026-12-14';
  a.save(dir, s);
  assert.equal(a.load(dir).meta.migrado, '2026-12-14');
  // Si la rama ya trae la rama develop, prune la quita y deja lo demás.
  const r = a.prune(dir, manifest(ws({ riskPaths: ['a/**', 'b/**'], defaultBranch: 'develop' })));
  assert.equal(r.dropped, 1);
  assert.deepEqual(a.load(dir).ajustes.map((x) => x.detalle), ['puerto de esta máquina']);
  assert.equal(a.load(dir).meta.migrado, '2026-12-14', 'meta sobrevive');
  // Un almacén ilegible no rompe a quien lo lee: vacío, con el motivo.
  fs.writeFileSync(a.storePath(dir), '{ roto');
  const roto = a.load(dir);
  assert.deepEqual(roto.ajustes, []);
  assert.match(roto.error, /ilegible/);
});

// 2026-12-14: load de un almacén ilegible da vacío, y el record siguiente lo pisaba con lo que tenía.
test('un almacén ilegible no se pisa sin copia: antes de escribir encima, queda tal cual en antes/', () => {
  const dir = h.tmp('ajustes-ilegible');
  h.repo(dir, { 'a.txt': 'a\n' });
  fs.mkdirSync(path.dirname(a.storePath(dir)), { recursive: true });
  const roto = '{ "version": 1, "ajustes": [ { "detalle": "lo que se perdía"';
  fs.writeFileSync(a.storePath(dir), roto);
  assert.match(a.load(dir).error, /ilegible/);
  a.record(dir, { detalle: 'nuevo', ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }] }, manifest());
  assert.deepEqual(a.load(dir).ajustes.map((x) => x.detalle), ['nuevo'], 'el almacén vuelve a leerse');
  const copias = fs.readdirSync(a.antesDir(dir));
  assert.equal(copias.length, 1, copias.join(', '));
  assert.match(copias[0], /^ajustes-ilegible-\d{4}-/);
  assert.equal(fs.readFileSync(path.join(a.antesDir(dir), copias[0]), 'utf8'), roto, 'tal cual');
  // Uno legible no deja copia.
  a.record(dir, { detalle: 'otro', ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'y' }] }, manifest());
  assert.equal(fs.readdirSync(a.antesDir(dir)).length, 1);
});

// La poda mira dos bases a la vez (paso 1.7, 2026-12-14): en renova365 los PR entran a develop y el
// checkout principal vive en main. Si bastara con origin, el ajuste «rama base develop» se borraría en
// cuanto llega a develop, main volvería a mandar en el checkout principal y se repetiría H7.
test('prune con dos bases: una operación se quita solo si ya no cambia nada en las dos', () => {
  const dir = h.tmp('ajustes-dos-bases');
  h.repo(dir, { 'a.txt': 'a\n' });
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const rama = ['workspaces', { name: 'api' }, 'defaultBranch'];
  const base = manifest(ws({ riskPaths: ['a/**'] }));
  a.save(dir, { ajustes: [
    { fecha: '2026-12-14T10:00:00.000Z', detalle: 'rama develop', local: false, ops: [{ op: 'set', path: rama, value: 'develop' }] },
    { fecha: '2026-12-14T11:00:00.000Z', detalle: 'b y c', local: false, ops: [{ op: 'add', path: at, value: ['b/**', 'c/**'] }] },
    { fecha: '2026-12-14T12:00:00.000Z', detalle: 'puerto', local: true, ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }] },
  ] });
  // origin/develop ya trae la rama y b; el checkout principal (main) trae b, todavía no la rama.
  const origin = manifest(ws({ riskPaths: ['a/**', 'b/**'], defaultBranch: 'develop' }));
  const head = manifest(ws({ riskPaths: ['a/**', 'b/**'] }));
  let r = a.prune(dir, [origin, head]);
  assert.equal(r.dropped, 0, 'la rama sigue faltando en el checkout principal: se queda');
  assert.deepEqual(a.load(dir).ajustes.map((x) => [x.detalle, x.ops]), [
    ['rama develop', [{ op: 'set', path: rama, value: 'develop' }]],
    ['b y c', [{ op: 'add', path: at, value: ['c/**'] }]],
    ['puerto', [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }]],
  ], 'de «b y c» se va b, que ya traen los dos; c y el local, que nadie trae, se quedan');
  // c está en origin pero no en el principal: un miembro que falta en uno solo de los dos se queda.
  r = a.prune(dir, [manifest(ws({ riskPaths: ['a/**', 'b/**', 'c/**'], defaultBranch: 'develop' })), head]);
  assert.equal(a.load(dir).ajustes.length, 3);
  // Cuando el principal ya trae la rama y c, se van; el local sigue.
  const llego = manifest(ws({ riskPaths: ['a/**', 'b/**', 'c/**'], defaultBranch: 'develop' }));
  r = a.prune(dir, [llego, llego]);
  assert.equal(r.dropped, 2);
  assert.deepEqual(a.load(dir).ajustes.map((x) => x.detalle), ['puerto']);
  assert.deepEqual(a.prune(dir, [base]).dropped, 0, 'una sola base también vale');
});

// El repo de juguete de la poda: un origen bare con develop, y el checkout principal en main.
function podable() {
  const seed = h.tmp('poda-semilla');
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  const conRama = (rama, extra = []) => h.manifestJson(manifest(ws({ riskPaths: ['a/**', ...extra], ...(rama ? { defaultBranch: rama } : {}) })));
  h.repo(seed, { '.claude/harness.json': conRama(null) });
  const bare = path.join(h.tmp('poda-origen'), 'api.git');
  h.git(path.dirname(bare), 'clone', '-q', '--bare', seed, bare);
  const dir = path.join(h.tmp('poda-clon'), 'api');
  h.git(path.dirname(dir), 'clone', '-q', bare, 'api');
  h.git(dir, 'config', 'core.autocrlf', 'false');
  const store = () => a.save(dir, { ajustes: [
    { fecha: '2026-12-14T10:00:00.000Z', detalle: 'rama develop', local: false, ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' }] },
    { fecha: '2026-12-14T11:00:00.000Z', detalle: 'zona b', local: false, ops: [{ op: 'add', path: at, value: ['b/**'] }] },
    { fecha: '2026-12-14T12:00:00.000Z', detalle: 'puerto', local: true, ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }] },
  ] });
  return { dir, seed, bare, conRama, store, file: path.join(dir, '.claude', 'harness.json') };
}

test('podar contra git: se quita lo que ya está en origin/<rama por defecto> y en el HEAD del checkout principal', () => {
  const p = podable();
  const g = require('../scripts/lib/ajustes-git.js');
  p.store();
  // develop en origin trae la rama y b; el checkout principal sigue en main sin nada.
  h.git(p.seed, 'switch', '-q', '-c', 'develop');
  h.write(p.seed, '.claude/harness.json', p.conRama('develop', ['b/**']));
  h.commitAll(p.seed, 'develop trae el ajuste');
  h.git(p.seed, 'push', '-q', p.bare, 'develop');
  h.git(p.dir, 'fetch', '-q');
  let r = g.podar(p.file, 'develop');
  assert.equal(r.dropped, 0, 'en origin pero no en el checkout principal: se queda');
  assert.equal(a.load(p.dir).ajustes.length, 3);
  // El principal trae b (alguien lo fusionó a main y se hizo pull), la rama todavía no.
  h.write(p.dir, '.claude/harness.json', p.conRama(null, ['b/**']));
  h.commitAll(p.dir, 'main trae b');
  r = g.podar(p.file, 'develop');
  assert.deepEqual(a.load(p.dir).ajustes.map((x) => x.detalle), ['rama develop', 'puerto'], 'b ya está en los dos: se va');
  assert.deepEqual(r.quitados, ['zona b']);
  // Sin esa rama en origin vale solo el HEAD del principal.
  h.write(p.dir, '.claude/harness.json', p.conRama('develop', ['b/**']));
  h.commitAll(p.dir, 'main trae la rama');
  r = g.podar(p.file, 'qa');
  assert.deepEqual(a.load(p.dir).ajustes.map((x) => x.detalle), ['puerto'], 'origin/qa no existe: basta el principal');
  assert.equal(h.git(p.dir, 'status', '--porcelain'), '', 'la poda no escribe en el árbol');
});

test('podar: un ajuste local que ningún lado trae se queda; sin origin vale el HEAD del principal; un worktree poda contra el principal', () => {
  const dir = h.tmp('poda-sin-origin');
  h.repo(dir, { '.claude/harness.json': h.manifestJson(manifest(ws({ riskPaths: ['a/**', 'b/**'] }))) });
  const g = require('../scripts/lib/ajustes-git.js');
  const at = ['workspaces', { name: 'api' }, 'riskPaths'];
  a.save(dir, { ajustes: [
    { fecha: 'f1', detalle: 'zona b', local: false, ops: [{ op: 'add', path: at, value: ['b/**'] }] },
    { fecha: 'f2', detalle: 'zona c, solo aquí', local: true, ops: [{ op: 'add', path: at, value: ['c/**'] }] },
  ] });
  const wt = h.nativeWorktree(dir, 'pedido');
  h.write(wt, '.claude/harness.json', h.manifestJson(manifest(ws({ riskPaths: ['a/**', 'b/**', 'c/**'] }))));
  h.commitAll(wt, 'el pedido trae c');
  const r = g.podar(path.join(wt, '.claude', 'harness.json'), 'main');
  assert.deepEqual(r.quitados, ['zona b']);
  assert.deepEqual(a.load(dir).ajustes.map((x) => x.detalle), ['zona c, solo aquí'], 'la rama del worktree trae c, pero el principal no: se queda');
});

test('podar con el almacén vacío no lanza git', () => {
  const dir = h.tmp('poda-vacia');
  h.repo(dir, { '.claude/harness.json': h.manifestJson(manifest()) });
  const exec = require('../scripts/lib/exec.js');
  const g = require('../scripts/lib/ajustes-git.js');
  const real = exec.git;
  let calls = 0;
  exec.git = (...args) => {
    calls++;
    return real(...args);
  };
  try {
    const r = g.podar(path.join(dir, '.claude', 'harness.json'), null);
    assert.equal(r.dropped, 0);
  } finally {
    exec.git = real;
  }
  assert.equal(calls, 0);
});

test('effective: cada ajuste entero o nada; uno que rompe la validación se salta y se dice', () => {
  const base = manifest(ws());
  const bueno = { fecha: '2026-12-14T10:00:00.000Z', detalle: 'rama develop', ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'defaultBranch'], value: 'develop' }] };
  const malo = { fecha: '2026-12-14T11:00:00.000Z', detalle: 'rompe', ops: [{ op: 'set', path: ['workspaces', { name: 'api' }, 'stack'], value: 'x' }, { op: 'unset', path: ['workspaces', { name: 'api' }, 'commands'] }] };
  const check = (d) => (d.workspaces.every((w) => w.commands) ? [] : ['workspaces[0]: falta "commands"']);
  const r = a.effective(base, [bueno, malo], check);
  assert.equal(r.data.workspaces[0].defaultBranch, 'develop');
  assert.equal(r.data.workspaces[0].stack, undefined, 'del que rompe no entra nada');
  assert.deepEqual(r.applied.map((x) => x.detalle), ['rama develop']);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0], /rompe.*no valida.*falta "commands"/);
});

test('changeText: el cambio en palabras contra la base sobre la que se propuso', () => {
  const antes = manifest(ws({ defaultBranch: 'main', riskPaths: ['a/**', 'b/**'] }));
  const despues = manifest(ws({ defaultBranch: 'develop', riskPaths: ['a/**', 'c/**', 'd/**', 'e/**', 'f/**'], stack: 'nest' }), ws({ name: 'web', path: 'web' }));
  assert.deepEqual(a.changeText(antes, a.diff(antes, despues)), [
    'api · defaultBranch: main → develop',
    'api · riskPaths: 1 menos (b/**)',
    'api · riskPaths: 4 más (c/**, d/**, e/**, …)',
    'api · stack: sin valor → nest',
    'web: workspace nuevo',
  ]);
  assert.deepEqual(a.changeText(despues, a.diff(despues, antes)).slice(-2), ['api · stack: nest → sin valor', 'web: quitado']);
});

test('describe y fingerprint: el ajuste en una línea, y su huella cambia con sus operaciones', () => {
  const ajuste = { fecha: '2026-12-14T10:00:00.000Z', detalle: '', local: true, ops: [{ op: 'add', path: ['workspaces', { name: 'api' }, 'riskPaths'], value: ['a/**', 'b/**'] }] };
  assert.equal(a.describe(ajuste), '2026-12-14 · api · riskPaths: + a/**, b/** · solo esta máquina');
  assert.equal(a.describe({ ...ajuste, detalle: 'zonas de nómina', local: false }), '2026-12-14 · zonas de nómina');
  assert.match(a.fingerprint([ajuste.ops]), /^[0-9a-f]{64}$/);
  assert.notEqual(a.fingerprint([ajuste.ops]), a.fingerprint([[{ ...ajuste.ops[0], value: ['a/**'] }]]));
});

// 2026-12-14: el almacén es uno por repo y lo usan a la vez varias sesiones (aprueba en una, la poda o la
// migración al arrancar otra). Cada una leía, le sumaba lo suyo y escribía: la última borraba lo de las
// demás, y la persona veía «guardado» de un ajuste que ya no estaba.
test('varias sesiones que guardan a la vez no se pisan: queda todo lo que cada una guardó', () => {
  const dir = h.tmp('ajustes-a-la-vez');
  h.repo(dir, { 'a.txt': 'a\n' });
  const { spawn } = require('child_process');
  const lib = path.join(h.SCRIPTS, 'lib', 'ajustes.js');
  const at = Date.now() + 1500;
  const child = (n) => `const a = require(${JSON.stringify(lib)});
while (Date.now() < ${at});
for (let i = 0; i < 5; i++) a.record(${JSON.stringify(dir)}, { detalle: 's${n}-' + i, ops: [{ op: 'add', path: ['workspaces', { name: 'api' }, 'riskPaths'], value: ['s${n}-' + i + '/**'] }] }, ${JSON.stringify(manifest())});`;
  const runs = [0, 1, 2, 3, 4, 5].map(
    (n) =>
      new Promise((resolve) => {
        const p = spawn(process.execPath, ['-e', child(n)], { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => resolve({ code, err }));
      }),
  );
  return Promise.all(runs).then((rs) => {
    for (const r of rs) assert.equal(r.code, 0, r.err);
    assert.equal(a.load(dir).ajustes.length, 30, a.load(dir).ajustes.map((x) => x.detalle).join(', '));
    assert.ok(!fs.existsSync(`${a.storePath(dir)}.lock`), 'el candado se suelta');
  });
});
