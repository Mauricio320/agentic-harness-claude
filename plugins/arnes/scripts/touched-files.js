#!/usr/bin/env node
// Archivos tocados por workspace: modificados respecto de <base>, sin borrados, ∪ sin trackear.
// Lee los workspaces del manifiesto (docs/PLAN.md §5) subiendo desde el cwd; cada workspace se
// consulta en su propio repo, con core.quotePath=false para que las tildes salgan literales.
//
// Uso: node touched-files.js [--ws <nombre>]... [--base <ref>] [--ext ts,tsx] [--relative]
//   --ws        limita a esos workspaces (repetible); por defecto, todos
//   --base      ref contra el que se compara, resuelto en el repo de cada workspace; por defecto HEAD
//   --ext       solo esas extensiones, y solo archivos que existen en disco
//   --relative  rutas relativas al workspace, sin prefijo; exige exactamente un --ws
//   --workspaces  en vez de rutas, una línea por workspace con tocados:
//                 <nombre>\t<n tocados>\t<adoptable | no adoptable>
// Salida: una ruta por línea, relativa a la raíz del proyecto (el prefijo es la carpeta del workspace).
// Exit: 0 ok · 2 uso inválido, sin manifiesto o inválido, workspace desconocido, o git falló

'use strict';

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { requireProject, selectWorkspaces, harnessDir, posix, MANIFEST } = require('./lib/manifest.js');
const { git, lines, firstLine, help, die } = require('./lib/exec.js');

const OWN = posix(MANIFEST);
const { refExists, mergeTargets, targetBranch } = require('./lib/branches.js');

// Lo que nunca es código del issue aunque el repo no lo ignore: el grafo de graphify, el estado del
// arnés, las dependencias, en cualquier nivel (también un node_modules enlazado, que git ve como
// archivo), y los worktrees de Claude Code: el de un agente aislado vive en .claude/worktrees del
// checkout que lo lanzó, y sin ignorar git lo lista como una carpeta sin trackear.
const NEVER = /(^|\/)(graphify-out|\.tmp|node_modules|\.claude\/worktrees)(\/|$)/;

// La salida generada que el repo no ignora (un build de Astro, la cobertura, la caché de Angular): sin
// trackear nunca es código del issue, y contarla hacía que el Stop pidiera verificar miles de archivos
// y que ship la llevara al commit. Solo entre los sin trackear: lo que el repo versiona sigue contando.
// build, out y target solo en la raíz del workspace, donde los dejan las herramientas; más adentro
// pueden ser carpetas de código.
const GENERATED = /(^|\/)(dist|coverage|\.astro|\.next|\.nuxt|\.svelte-kit|\.turbo|\.angular|\.output|\.codex)(\/|$)|^(build|out|target)\//;

// Rutas relativas al workspace. `--relative` en el diff y ls-files corrido desde la carpeta del
// workspace limitan ambos a su subárbol, que es lo que necesita un monorepo con varios paquetes.
// Con el proyecto, se excluye su .tmp/harness/: en un proyecto de un solo repo cae dentro del
// workspace y, si no está ignorado, la propia bandera contaría como archivo tocado. Y siempre lo de
// NEVER, y entre los sin trackear, lo de GENERATED. El manifiesto del propio arnés tampoco es trabajo
// del issue: es configuración, no código; la bandera lleva su huella aparte (gate-flag.js rulesOf), y
// ship lo trata como configuración. Contarlo hacía verificar y nombrar en cada entrega un repo que solo
// tenía su configuración sin commitear. Desde la 0.9.0 (2026-12-14) el arnés ya no lo modifica (lo
// aprobado vive fuera del árbol, lib/ajustes.js): uno cambiado es de la persona o de git, y sigue sin
// ser del issue, pero sí cuenta como trabajo sin commitear al salir de un worktree o al limpiar.
function touched(ws, base = 'HEAD', project = null) {
  const diff = git(ws.dir, ['diff', '--name-only', '--diff-filter=d', '--relative', base, '--']);
  if (diff.status !== 0) return { error: `git diff falló en ${ws.name}: ${firstLine(diff.stderr)}` };
  const untracked = git(ws.dir, ['ls-files', '--others', '--exclude-standard']);
  if (untracked.status !== 0) return { error: `git ls-files falló en ${ws.name}: ${firstLine(untracked.stderr)}` };
  const own = project ? `${posix(path.relative(ws.dir, harnessDir(project)))}/` : null;
  const fresh = lines(untracked.stdout).filter((f) => !GENERATED.test(f));
  const files = [...new Set([...lines(diff.stdout), ...fresh])].filter((f) => (!own || !f.startsWith(own)) && !NEVER.test(f) && f !== OWN);
  return { files: files.sort() };
}

// Los nuevos respecto de <base>: agregados en el diff ∪ sin trackear. Lo que test-select --missing
// llama "código nuevo".
function added(ws, base = 'HEAD', project = null) {
  const t = touched(ws, base, project);
  if (t.error) return t;
  const diff = git(ws.dir, ['diff', '--name-only', '--diff-filter=A', '--relative', base, '--']);
  if (diff.status !== 0) return { error: `git diff falló en ${ws.name}: ${firstLine(diff.stderr)}` };
  const untracked = git(ws.dir, ['ls-files', '--others', '--exclude-standard']);
  const fresh = new Set([...lines(diff.stdout), ...lines(untracked.stdout)]);
  return { files: t.files.filter((f) => fresh.has(f)) };
}

// Los borrados respecto de <base>: no son tocados, pero un commit tiene que llevarlos.
function deleted(ws, base = 'HEAD') {
  const diff = git(ws.dir, ['diff', '--name-only', '--no-renames', '--diff-filter=D', '--relative', base, '--']);
  if (diff.status !== 0) return { error: `git diff falló en ${ws.name}: ${firstLine(diff.stderr)}` };
  return { files: lines(diff.stdout).filter((f) => !NEVER.test(f) && f !== OWN).sort() };
}

function withExt(ws, files, exts) {
  if (!exts) return files;
  return files.filter((f) => exts.includes(path.extname(f).toLowerCase()) && fs.existsSync(path.join(ws.dir, f)));
}

// Lo que la rama ya lleva commiteado y su rama destino no tiene (lib/branches.js targetBranch, en
// origin o en local): los archivos del diff destino...HEAD, sin lo de NEVER ni el manifiesto propio.
// Las zonas de riesgo se miden también sobre ellos. Antes se medían solo sobre los tocados contra HEAD,
// y un cambio que llegó ya commiteado (el avance directo a otra rama, un commit a mano) pasaba como
// «ninguna zona tocada»: en academico, el guard del token y la ACL (sesión del 2026-11-25).
// Con heads (el HEAD de cada workspace en la última entrega del worktree, lib/timeline.js deliveredHeads), solo
// lo que cambió desde ese commit: el carril corto mide el plan nuevo, no lo que el pedido anterior, entregado
// sin fusionar, dejó en la rama (2026-12-14, H15: en 316146f7 un plan corto de tres specs salía del carril por
// esa zona de riesgo). Por el commit y no por la hora: un commit con la fecha atrasada o una rama vieja dejaban
// fuera una zona de riesgo nueva. Sin ese commit, o si ya no es un ancestro de HEAD, todo: ante la duda, de más.
// → [rutas relativas al workspace]
function ahead(ws, project = null, heads = null) {
  const def = targetBranch(project, ws) || mergeTargets(ws.gitRoot).branch;
  const ref = [`origin/${def}`, def].find((r) => refExists(ws.gitRoot, r));
  if (!ref) return [];
  const d = git(ws.dir, ['diff', '--name-only', '--diff-filter=d', '--relative', `${ref}...HEAD`, '--']);
  const all = d.status === 0 ? lines(d.stdout).filter((f) => !NEVER.test(f) && f !== OWN).sort() : [];
  const base = heads && heads[ws.name];
  if (!base || !all.length || git(ws.gitRoot, ['merge-base', '--is-ancestor', base, 'HEAD']).status !== 0) return all;
  const after = git(ws.dir, ['diff', '--name-only', '--diff-filter=d', '--relative', base, 'HEAD', '--']);
  if (after.status !== 0) return all;
  const changed = new Set(lines(after.stdout));
  return all.filter((f) => changed.has(f));
}

module.exports = { NEVER, GENERATED, touched, added, deleted, withExt, ahead };

function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        ws: { type: 'string', multiple: true },
        base: { type: 'string', default: 'HEAD' },
        ext: { type: 'string' },
        relative: { type: 'boolean' },
        workspaces: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    die(`touched-files: ${e.message}`);
  }
  const o = args.values;
  if (o.help) help(__filename);
  if (!o.base || o.base.startsWith('-')) die('touched-files: --base necesita un ref');
  if (o.relative && (o.ws || []).length !== 1) die('touched-files: --relative necesita exactamente un --ws; si no, las rutas quedan ambiguas');
  const exts = o.ext ? o.ext.split(',').map((e) => `.${e.trim().replace(/^\./, '')}`.toLowerCase()) : null;

  const project = requireProject();
  const out = [];
  for (const ws of selectWorkspaces(project, o.ws)) {
    const r = touched(ws, o.base, project);
    if (r.error) die(`touched-files: ${r.error}`);
    const files = withExt(ws, r.files, exts);
    if (o.workspaces) {
      if (files.length) out.push(`${ws.name}\t${files.length}\t${ws.adoptable ? 'adoptable' : 'no adoptable'}`);
      continue;
    }
    for (const f of files) out.push(o.relative || !ws.rel ? f : `${ws.rel}/${f}`);
  }
  process.stdout.write(out.length ? out.join('\n') + '\n' : '');
}

if (require.main === module) main();
