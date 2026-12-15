'use strict';
// La copia del base de un workspace en un temporal: la arman la foto del typecheck de ci-gate
// (baseTypecheck) y el paso en rojo (test-red.js). Sale de `git archive <base>` (no toca .git, ni crea
// ramas ni worktrees), con node_modules enlazado desde la carpeta del workspace hasta la raíz del repo:
// symlink en CI, junction en Windows, copia si no se puede enlazar (lib/links.js).
// Estaba dentro de baseTypecheck. El 2026-12-15 se sacó aquí para que el paso en rojo corra los specs
// sobre la misma copia, con la misma limpieza (sesión fc8c2e3f: «el arnés cumple pero no garantiza en
// pruebas»; nada corría un spec contra el código anterior al cambio).
// Regla (docs/PLAN.md §7): quien llama a extraer llama a limpiar en un finally, pase lo que pase.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { posix } = require('./manifest.js');
const { sh, quote, firstLine } = require('./exec.js');
const { link, unlink, linksUnder } = require('./links.js');

const PREFIJO = 'arnes-base-';
const VIEJA_MS = 6 * 60 * 60 * 1000;

// Las copias que dejó un proceso al que mataron a mitad (el tope de la herramienta que corre verify, un
// Ctrl+C): su finally no corrió y el enlace al node_modules de verdad quedó vivo en el temporal, donde un
// borrado a mano que siga junctions (Remove-Item -Recurse de PowerShell 5.1) se llevaría lo que hay
// detrás. Se quitan sus enlaces sin seguirlos y, solo si no queda ninguno, se borra la carpeta. Una de
// menos de seis horas puede ser de otra sesión que todavía corre: no se toca (2026-12-15).
function barrer(now = Date.now()) {
  let names = [];
  try {
    names = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(PREFIJO));
  } catch {
    return;
  }
  for (const n of names) {
    const dir = path.join(os.tmpdir(), n);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || now - st.mtimeMs < VIEJA_MS) continue;
      if (linksUnder(dir, 12).map(unlink).some(Boolean)) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* barrer nunca frena la copia nueva */
    }
  }
}

// Quita los enlaces sin seguirlos; solo después se borra el directorio temporal. Si un enlace no
// se pudo quitar, el temporal se deja en disco antes que arriesgar borrar node_modules del workspace.
// → null, o el aviso para decirlo
function limpiar(copia) {
  const safe = copia.links.every((l) => unlink(l) === null);
  if (safe) fs.rmSync(copia.tmp, { recursive: true, force: true });
  return safe ? null : `no se pudo quitar un enlace; queda ${copia.tmp} para borrar a mano`;
}

// → { tmp, dir, links, error? }: tmp es el temporal (lo que limpiar borra), dir la carpeta del
// workspace dentro de la copia, links los enlaces creados. Con error, la copia no sirve, pero igual se
// limpia. Si algo revienta a medio armar, se limpia aquí mismo y la excepción sigue.
function extraer(ws, hash) {
  barrer();
  const copia = { tmp: fs.mkdtempSync(path.join(os.tmpdir(), PREFIJO)), dir: null, links: [] };
  try {
    const relWs = posix(path.relative(ws.gitRoot, ws.dir)) || '.';
    const pipe = `git -C ${quote(ws.gitRoot)} archive --format=tar ${hash} -- ${quote(relWs)} | tar -x -f -`;
    const r = sh(pipe, copia.tmp);
    if (r.status !== 0) return { ...copia, error: `git archive del base falló: ${firstLine(r.out)}` };
    copia.dir = path.join(copia.tmp, relWs);
    for (let dir = ws.dir; ; dir = path.dirname(dir)) {
      const nm = path.join(dir, 'node_modules');
      const dst = path.join(copia.tmp, path.relative(ws.gitRoot, dir), 'node_modules');
      if (fs.existsSync(nm) && !fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (link(nm, dst) === 'link') copia.links.push(dst);
      }
      if (path.relative(ws.gitRoot, dir) === '' || path.dirname(dir) === dir) break;
    }
    return copia;
  } catch (e) {
    const warn = limpiar(copia);
    if (warn) process.stderr.write(`arnes: ${warn}\n`);
    throw e;
  }
}

module.exports = { extraer, limpiar };
