'use strict';
// El resultado del paso en rojo (test-red.js) para quien lo lee después: verify, build, review y ship.
// Lo escribe test-red.js en .tmp/harness/gate/<ws>-rojo.json con la huella del contenido que midió
// (lib/huella.js stateOf); aquí se lee, se decide si es del contenido de ahora, y se dice en palabras.
// 2026-12-15, sesión fc8c2e3f («el arnés cumple pero no garantiza en pruebas»): el revisor, el cuerpo del
// MR y la pregunta del push no sabían si una prueba nueva fallaba sin el cambio.
//   - vigente: la huella del json es la del contenido de ahora, con el mismo base (lo que verify, review
//     y build muestran). Un HEAD que se movió solo por otro workspace del repo no la vence (movedElsewhere).
//   - deLaBandera: la huella del json es la de la bandera de verificación. Después del commit de ship el
//     contenido de ahora ya es otro (HEAD se movió y no quedan tocados), pero la bandera es la de lo que
//     se commiteó (ship committed lo comprueba): con ella se sabe si el resultado es de lo que se entrega.
//     Uno medido contra el base de un merge, no (2026-12-15).
//   - lineas: las mismas líneas que imprime test-red.js, armadas desde el json; con el porqué que dio el
//     test-writer («sin caso nuevo: …», que verify agrega a cada fila como porque).
//   - paraLaPersona: la línea «pruebas: …» de ship, sin nombres de scripts ni de estados internos, solo
//     cuando hubo medición.

const fs = require('fs');
const path = require('path');
const { harnessDir } = require('./manifest.js');
const { stateOf, movedElsewhere } = require('./huella.js');

const ESTADOS = {
  DEMOSTRADO: 'demostrado',
  NO_CORRIO: 'no corrió en el base',
  PASA: 'pasa sin el cambio',
  SIN_MEDIR: 'no se pudo medir',
  SIN_PRUEBA: 'sin prueba nueva',
  SIN_SPEC: 'sin spec',
};

const rojoPath = (project, ws) => path.join(harnessDir(project), 'gate', `${ws.name}-rojo.json`);

function leer(project, ws) {
  try {
    return JSON.parse(fs.readFileSync(rojoPath(project, ws), 'utf8'));
  } catch {
    return null;
  }
}

function guardar(project, ws, data) {
  fs.writeFileSync(rojoPath(project, ws), JSON.stringify(data, null, 2) + '\n');
}

// → el json si es del contenido de ahora, o null.
function vigente(project, ws) {
  const data = leer(project, ws);
  if (!data || !data.head || !data.base) return null;
  const s = stateOf(project, ws, data.base);
  if (s.error) return null;
  const head = s.head === data.head || movedElsewhere(project, ws, data.head, s.head);
  return head && s.touchedHash === data.touchedHash && s.contentHash === data.contentHash ? data : null;
}

// → data si su huella es la de la bandera (flag, el json de gate-flag.js) y se midió contra el HEAD de
// esa verificación, o null. La bandera guarda base "HEAD" (que entonces era su head) o el commit resuelto;
// el paso en rojo, siempre el commit. Con el base de un merge (verify --base tras /arnes:sync o al integrar
// un worktree) lo medido es lo que trajo el merge, trabajo de otros: no va a la entrega (2026-12-15). Lo
// que se compara: el base de la medición tiene que ser el head de la bandera, y la bandera, de HEAD.
function deLaBandera(data, flag) {
  if (!data || !flag || !data.head || flag.result !== 'pass') return null;
  const deHead = !flag.base || flag.base === 'HEAD' || flag.base === flag.head;
  return deHead && data.head === flag.head && data.base === flag.head && data.touchedHash === flag.touchedHash && data.contentHash === flag.contentHash ? data : null;
}

// El predicado en palabras de un spec medido.
function said(x) {
  if (!x) return '';
  if (x.state === ESTADOS.DEMOSTRADO) return `falla sin el cambio (${x.failed[0]}${x.failed.length > 1 ? ` y ${x.failed.length - 1} más` : ''})`;
  if (x.state === ESTADOS.PASA) return 'pasa también en el base';
  if (x.state === ESTADOS.NO_CORRIO) return 'no llegó a correr ahí (usa algo que el base no tiene); no se sabe';
  return x.detail;
}

function fileLine(row, by) {
  const why = row.porque ? ` · sin caso nuevo: ${row.porque}` : '';
  if (row.state === ESTADOS.SIN_SPEC) return `  ${row.file} · sin spec${why}`;
  if (row.state === ESTADOS.SIN_PRUEBA) return `  ${row.file} · sin prueba nueva: su spec ${row.spec} no cambió${why}`;
  return `  ${row.file} · ${row.state}: ${row.spec}${row.state === ESTADOS.SIN_MEDIR ? ' · ' : ' '}${said(by.get(row.spec))}${why}`;
}

// Las líneas del paso en rojo desde su json: una cabecera y una por archivo de código que ya existía (y
// por spec medido que no es de ninguno), o la línea de por qué no corrió.
function lineas(data) {
  if (!data.ran) return [`paso en rojo: ${data.reason}`];
  const specs = data.specs || [];
  const by = new Map(specs.map((s) => [s.spec, s]));
  const own = new Set((data.files || []).map((r) => r.spec));
  const head = specs.length
    ? `paso en rojo · base ${data.base.slice(0, 10)} · ${specs.length} spec(s) corridos en una copia del base en ${(data.ms / 1000).toFixed(1).replace('.', ',')} s`
    : `paso en rojo · base ${data.base.slice(0, 10)} · ningún spec nuevo o modificado: no hay qué correr en el base`;
  return [
    head,
    ...(data.files || []).map((r) => fileLine(r, by)),
    ...specs.filter((x) => !own.has(x.spec)).map((x) => `  spec ${x.spec} · ${x.state}: ${said(x)}`),
    ...(data.warning ? [`  aviso: ${data.warning}`] : []),
  ];
}

// Por qué un archivo cambiado no tiene una prueba que falle sin el cambio, para la persona.
function porqueDe(row) {
  if (row.porque) return row.porque;
  if (row.state === ESTADOS.PASA) return 'su prueba pasa también sin el cambio';
  if (row.state === ESTADOS.NO_CORRIO) return 'su prueba usa algo nuevo y no se pudo correr sin el cambio';
  if (row.state === ESTADOS.SIN_MEDIR) return 'no se pudo medir';
  if (row.state === ESTADOS.SIN_PRUEBA) return 'nadie le agregó una prueba';
  return 'no tiene pruebas';
}

// → { hechos, total, sin: [{ file, porque }] } de los archivos de código que ya existían.
function cuenta(data) {
  const files = (data && data.ran && data.files) || [];
  const sin = files.filter((r) => r.state !== ESTADOS.DEMOSTRADO).map((r) => ({ file: r.file, porque: porqueDe(r) }));
  return { hechos: files.length - sin.length, total: files.length, sin };
}

const cuantos = ({ hechos, total }) => `${hechos} de ${total} ${total === 1 ? 'archivo cambiado tiene' : 'archivos cambiados tienen'} una prueba que falla sin el cambio`;

// La línea de la entrega, o null si no hay nada que decir: sin resultado, uno sin medición, o uno sin
// archivos que medir. Sin medición (karma, sin adaptador, sin specPattern, sin {specs}; o todo nuevo, o
// nada de código) el porqué es del repo y salía igual en cada entrega, que enseñaba a no leer la línea
// (2026-12-15): se queda en la salida y el informe de verify. El tope de tiempo sí es de esta corrida, y
// va en «sin demostrar».
function paraLaPersona(data) {
  if (!data || !data.ran) return null;
  const c = cuenta(data);
  if (!c.total) return null;
  return `pruebas: ${cuantos(c)}${c.sin.length ? `; sin demostrar: ${c.sin.map((x) => `${x.file} · ${x.porque}`).join('; ')}` : ''}`;
}

module.exports = { ESTADOS, rojoPath, leer, guardar, vigente, deLaBandera, said, lineas, porqueDe, cuenta, cuantos, paraLaPersona };
