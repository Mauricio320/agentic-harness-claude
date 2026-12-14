'use strict';
// La configuración de un proyecto del arnés (docs/PLAN.md §6.2): bajo un .claude/, el harness.json
// (riskPaths, forbidden, codeGlobs), settings.json y settings.local.json (permisos y hooks de Claude
// Code), rules/ (las reglas duras que cita el reviewer) y hooks/. Son las reglas que el arnés le aplica
// al modelo: fuera de init, setup o un ajuste aprobado por la persona en curso (AJUSTE dice cómo
// proponerlo, ajuste.js), el modelo no las cambia, ni con Edit o Write
// (plan-guard), ni por el shell ni en un commit (guard). Fuera de un proyecto del arnés no se juzga.

const fs = require('fs');
const path = require('path');
const { git } = require('./exec.js');
const { loadProject, MANIFEST } = require('./manifest.js');
const { read, prepOpen } = require('./timeline.js');
const { projectFor } = require('../worktree-ledger.js');

const CONFIG = /(^|[\\/])\.claude[\\/](harness\.json|settings(\.local)?\.json|rules|hooks)([\\/]|$)/i;
// Lo mismo como pathspecs de git, relativas a la raíz del repo.
const AJUSTE_JS = path.resolve(__dirname, '..', 'ajuste.js').split(path.sep).join('/');
// Desde la 0.9.0 (2026-12-14) un harness.json no se edita: se propone sobre un borrador, y lo aprobado se
// guarda fuera del árbol (ajuste.js). Reescribir el archivo dejaba a la persona corriendo git (57995e1b,
// 9ad32965, c97beca0).
// Desde el 2026-12-14 el arnés no copia la configuración entre el checkout principal y los worktrees
// (se fue lib/config-propia.js): lo aprobado de un harness.json vale en todos sin copiar nada.
// 2026-12-14: el texto había crecido a unos 900 caracteres y cada negativa de configuración rondaba los
// 1.300, que el modelo lee entero en cada una. Ahora la ruta de ajuste.js va una vez, los subcomandos se
// nombran solos, y lo que cada uno hace después lo dice su propia salida (propone dice el cambio en
// palabras; aprueba, qué abre). Tope en tests/textos-configuracion.test.js.
const SHOW_JS = path.resolve(__dirname, 'manifest.js').split(path.sep).join('/');
const AJUSTE = `Léela con Read o con node "${SHOW_JS}" show <archivo>. Para cambiarla usa node "${AJUSTE_JS}": propone --archivo <ruta> --detalle "<qué y por qué>", con --local si es solo de esta máquina. Con un harness.json da un borrador: edítalo y corre lo mismo otra vez. Dile el cambio a la persona en una o dos frases y termina el turno. Con su sí, aprueba lo guarda sin tocar el archivo. Si está en conflicto de git, resuelve lo junta. Ella también puede escribir /arnes:init --ajustar.`;
// Los dos comandos que los hooks le dan al modelo cuando un harness.json cambió o no se lee (2026-12-14):
// juntarlo si está en conflicto de git, y proponer el cambio. Viven aquí para que los textos de los hooks
// no nombren scripts (tests/skills-agents.test.js).
const RESUELVE = `node "${AJUSTE_JS}" resuelve`;
const PROPONE = `node "${AJUSTE_JS}" propone --archivo <ruta> --detalle "<qué cambia y por qué>"`;
const CONFIG_SPEC = ['.claude/harness.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/rules', '.claude/hooks'];

// La carpeta que tiene el .claude/ de esa configuración, o null si la ruta no es configuración.
function configRoot(abs) {
  const m = CONFIG.exec(abs);
  return m ? abs.slice(0, m.index) || '.' : null;
}

// El almacén de lo que aprobó la persona (lib/ajustes.js): <.git común>/arnes/, con ajustes.json y las
// copias de antes/, o <raíz>/.tmp/harness/ajustes.json en una raíz sin git. Desde la 0.9.0 ahí viven las
// reglas aprobadas, y nada lo cuidaba: el modelo, negado en el harness.json, podía escribir lo mismo ahí
// sin el sí de la persona (2026-12-14). Solo lo escriben los scripts del arnés; a mano no, ni con init
// en curso. → la carpeta del checkout que tiene ese .git (o esa .tmp), o null
const STORE = /^(.*?)[\\/]\.git[\\/]arnes(?:[\\/]|$)|^(.*?)[\\/]\.tmp[\\/]harness[\\/]ajustes\.json$/i;
function storeRoot(abs) {
  const m = STORE.exec(abs);
  return m ? m[1] || m[2] || '.' : null;
}

// El proyecto del arnés al que pertenece esa carpeta (el de la carpeta, si el repo está en una),
// aunque su manifiesto tenga errores; null si no hay ninguno.
function configProject(root) {
  return projectFor(root) || loadProject(root);
}

// true si init o setup están en curso en la timeline de esa raíz de proyecto. Con abs, si ese archivo
// está abierto: init y setup abren todo, y un ajuste aprobado (ajuste.js aprueba) solo los archivos de su
// propuesta. Hasta el 2026-12-14 aprobar un settings.json abría toda la configuración ese turno, también
// el harness.json, cuyo cambio a mano ya no se aprueba por ahí y quedaba en el árbol sin el sí de nadie.
function prepAt(root, abs = null) {
  const entries = read(root);
  const stage = prepOpen(entries);
  if (!stage || !abs || stage !== 'ajuste') return Boolean(stage);
  const last = entries.filter((e) => e.stage === 'ajuste' && e.result === 'aprobado').pop();
  // Por la ruta real de lo que existe (un nombre corto de Windows, un enlace), y el resto tal cual: un
  // archivo nuevo todavía no existe.
  const real = (p) => {
    const d = existing(p);
    return path.join(fs.realpathSync.native(d), path.relative(d, path.resolve(p)));
  };
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = norm(path.relative(real(root), real(abs)).split(path.sep).join('/'));
  return ((last && last.archivos) || []).some((f) => rel === norm(f) || rel.startsWith(`${norm(f)}/`));
}

// La raíz cuya timeline decide sobre esa configuración: la del proyecto, o la del repo cuyo manifiesto
// falta del árbol (si no, recrearlo distinto pasaría); null si no es de ningún proyecto del arnés.
function configHome(root) {
  const project = configProject(root);
  return project ? project.root : missingManifest(root);
}

// El primer directorio que existe subiendo desde dir.
function existing(dir) {
  let d = path.resolve(dir);
  while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
  return d;
}

// La raíz del repo cuyo HEAD trae un .claude/harness.json que ya no está en el árbol, o null. Sin el
// archivo, loadProject no encuentra el proyecto y los guards se apagan: esto lo nota igual. Si la
// persona lo quita a propósito, commitea el borrado y deja de contar.
function missingManifest(dir) {
  const top = git(existing(dir), ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return null;
  const root = path.resolve(top.stdout.trim());
  if (fs.existsSync(path.join(root, MANIFEST))) return null;
  return git(root, ['cat-file', '-e', `HEAD:${MANIFEST.split(path.sep).join('/')}`]).status === 0 ? root : null;
}

module.exports = { AJUSTE, AJUSTE_JS, RESUELVE, PROPONE, CONFIG_SPEC, configRoot, storeRoot, configProject, configHome, prepAt, missingManifest };
