'use strict';
// Los ajustes guardados (lib/ajustes.js) frente a git: publicarlos en el commit de una entrega (paso 1.6
// de docs/CAMBIOS-AUDITORIA-0.8.11.md) y podarlos cuando ya llegaron (paso 1.7). lib/ajustes.js no lanza
// git, porque el guard lo carga en cada llamada; esto sí, y solo cuando el almacén tiene ajustes.
//
// Publicar (2026-12-14). Hasta la 0.8.11, después de un ajuste aprobado ship subía el .claude/harness.json
// entero tal como estaba en el árbol; en 57995e1b era una copia vieja y le quitaba a develop unas 250
// líneas. Desde la 0.9.0 el archivo no cambia al aprobar, y lo que viaja es lo que a esa rama le falta:
// las operaciones de los ajustes no locales que todavía cambian algo sobre el archivo de HEAD, aplicadas
// sobre él.
// Un ajuste se publica una vez (2026-12-14). Antes no había marca y pendiente era todo lo que a la rama le
// faltaba: un ajuste «agrega X» que ya había llegado a develop, y que el equipo después quitó ahí, volvía
// en cada entrega siguiente desde esta máquina, porque la poda espera también al checkout principal. Ahora
// ship marca en el almacén (lib/ajustes.js marcar) los que viajaron en un commit cuando su push sale bien,
// y solo publica los no locales sin marca válida. Una marca vale mientras su commit siga al alcance de
// algún ref remoto (git for-each-ref --contains <sha> refs/remotes); si no (la rama remota se borró sin
// fusionarse, o el commit ya no existe), plan la quita y el ajuste vuelve a viajar. Esa comprobación lanza
// git solo si hay ajustes marcados.
//   plan(file, { comprobar })
//                  → { file, name, state, detalles, ids, text, notes }
//                    state: nada      no hay nada que publicar (sin ajustes no locales pendientes, o la rama
//                                     ya los trae)
//                           escribe   el archivo es el de HEAD y text es lo que hay que escribir
//                           escrito   el archivo ya es exactamente HEAD más lo pendiente (lo escribió ship)
//                           no        no se publica en esta entrega; notes dice por qué, en una línea
//                    detalles: lo que la persona aprobó, uno por ajuste que viaja; ids: los de esos ajustes
//                    text: JSON de dos espacios, con el fin de línea y el salto final del archivo
//                    comprobar: false no mira si las marcas siguen valiendo ni escribe el almacén (el Stop,
//                    gate-flag.js, que solo reconoce lo que ship escribió); las toma como están
//   publish(file)  plan, y con escribe lo escribe; con escribe o escrito, git add del manifiesto. → el plan
//                  Lo llama ship justo antes del commit de ese repo (deliver --commit), no al preparar: una
//                  entrega preparada y nunca commiteada no deja el archivo modificado (2026-12-14)
//   devolver(file, text)  si el archivo es exactamente text (lo que escribió publish), lo vuelve a HEAD, en
//                  el árbol y en el stage: el commit falló y el arnés no deja el archivo modificado. → true
//                  si lo devolvió
// No se publica, y se dice: un manifiesto que el repo no versiona (sin seguimiento, o leído del checkout
// principal), uno que no parsea (se está leyendo de HEAD), un ajuste que read saltó, y un archivo con
// cambios a mano sin commitear: esos son de la persona, no se pisan ni se mezclan, y lo aprobado viaja
// en la entrega siguiente.
//
// Podar (2026-12-14).
//   podar(file, rama, { origin })  quita del almacén de ese repo las operaciones que ya no cambian nada en
//                    origin/<rama>:.claude/harness.json NI en el HEAD del checkout principal. Tienen que ser
//                    los dos: en renova365 los PR entran a develop y el checkout principal vive en main; si
//                    bastara con origin, el ajuste «rama base develop» se borraría en cuanto llega a develop,
//                    main volvería a mandar en el principal y se repetiría H7. Sin origin, o sin esa rama en
//                    origin, vale solo el principal; con origin: false (el manifiesto de composición de una
//                    carpeta), también. Un principal que no versiona el manifiesto aporta el de su árbol.
//                    rama null: la de mergeTargets. Con el almacén vacío no lanza git. Nunca escribe en el
//                    árbol ni toca refs, y no trae origin: usa los refs que haya.
//                    → { dropped, quitados: [detalle], changed }

const fs = require('fs');
const path = require('path');
const exec = require('./exec.js');
const ajustes = require('./ajustes.js');
const { read, validate, MANIFEST, posix } = require('./manifest.js');

const OWN = posix(MANIFEST);
const rootOf = (file) => path.dirname(path.dirname(file));
const parse = (text) => JSON.parse(String(text).replace(/^﻿/, ''));
const lf = (text) => text.replace(/\r\n/g, '\n');

function tryParse(text) {
  try {
    return { data: parse(text) };
  } catch (e) {
    return { error: e.message };
  }
}

// ---------- publicar ----------

// ¿El commit sigue al alcance de algún ref remoto? Uno que no existe tampoco.
function reachable(root, sha) {
  const r = exec.git(root, ['for-each-ref', '--contains', sha, '--count=1', '--format=%(refname)', 'refs/remotes']);
  return r.status === 0 && Boolean(r.stdout.trim());
}

// Los ajustes que ya viajaron y cuya marca dejó de valer pierden la marca, en el almacén y en la lista que
// se recibe (los mismos objetos, para que effective los reconozca). Una git por commit marcado.
function checkMarks(root, list) {
  const seen = new Map();
  const gone = list.filter((a) => {
    if (!a.publicado) return false;
    if (!seen.has(a.publicado.sha)) seen.set(a.publicado.sha, reachable(root, a.publicado.sha));
    return !seen.get(a.publicado.sha);
  });
  if (!gone.length) return;
  try {
    ajustes.desmarcar(root, gone.map((a) => a.id));
  } catch {
    /* sin poder escribir, vuelve a mirarse en la entrega siguiente */
  }
  for (const a of gone) delete a.publicado;
}

function plan(file, opts = {}) {
  const root = rootOf(file);
  const out = { file, name: path.basename(root), state: 'nada', detalles: [], ids: [], notes: [] };
  const store = ajustes.load(root);
  const mine = store.ajustes.filter((a) => !a.local);
  if (opts.comprobar !== false) checkMarks(root, mine);
  const own = mine.filter((a) => !a.publicado);
  if (!own.length) return out;
  const m = read(file);
  if (m.data && m.data.name) out.name = m.data.name;
  const no = (why) => ({ ...out, state: 'no', notes: [`${out.name}: la configuración aprobada no viaja en este commit: ${why}`] });
  const tracked = m.source === file && exec.git(root, ['ls-files', '--error-unmatch', '--', OWN]).status === 0;
  if (!tracked) return no(`${OWN} no está versionado en este repo; sigue valiendo en esta máquina`);
  if (m.fromHead) return no(`${OWN} no se puede usar (${m.fromHead}); viaja cuando se resuelva`);
  const shown = exec.git(root, ['show', `HEAD:./${OWN}`]);
  const head = shown.status === 0 ? tryParse(shown.stdout) : { error: 'no está en HEAD' };
  if (head.error) return no(`el ${OWN} de HEAD no se puede leer (${head.error})`);
  const eff = ajustes.effective(head.data, store.ajustes, validate);
  const skipped = own.filter((a) => !eff.applied.includes(a));
  out.notes.push(...skipped.map((a) => `${out.name}: no viaja «${a.detalle || ajustes.describe(a)}»: se salta al leer la configuración (${(eff.skipped.find((s) => s.startsWith(ajustes.describe(a))) || 'no se puede aplicar').replace(`${ajustes.describe(a)}: `, '')})`));
  let cur = head.data;
  for (const a of eff.applied.filter((x) => own.includes(x))) {
    const p = ajustes.pending(cur, a.ops);
    if (!p.length) continue;
    out.detalles.push(a.detalle || p.map(ajustes.opText).join('; '));
    out.ids.push(a.id);
    cur = ajustes.apply(cur, p).data;
  }
  if (!out.detalles.length) return out;
  let tree = '';
  try {
    tree = fs.readFileSync(file, 'utf8');
  } catch {
    /* borrado del árbol: se escribe con LF y salto final */
  }
  const eol = /\r\n/.test(tree) ? '\r\n' : '\n';
  const canonical = JSON.stringify(cur, null, 2);
  const text = `${canonical.replace(/\n/g, eol)}${!tree || /\n$/.test(tree) ? eol : ''}`;
  const dirty = exec.git(root, ['status', '--porcelain', '--', OWN]);
  if (dirty.status === 0 && !dirty.stdout.trim()) return { ...out, state: 'escribe', text };
  if (lf(tree).replace(/\n$/, '') === canonical) return { ...out, state: 'escrito', text };
  // 2026-12-14: un cambio a mano sin commitear es de la persona. No se pisa ni se mezcla en silencio: esta
  // entrega va sin lo aprobado, que sigue guardado y viaja en la siguiente.
  return { ...no(`${OWN} tiene cambios sin commitear que no son del arnés, y no los toco; lo aprobado (${out.detalles.join('; ')}) sigue guardado y viaja en la entrega siguiente`), detalles: [], ids: [] };
}

function publish(file) {
  const p = plan(file);
  if (p.state === 'escribe') fs.writeFileSync(file, p.text);
  if (p.state === 'escribe' || p.state === 'escrito') {
    const r = exec.git(rootOf(file), ['add', '--', OWN]);
    if (r.status !== 0) {
      devolver(file, p.text);
      return { ...p, state: 'no', detalles: [], ids: [], notes: [...p.notes, `${p.name}: no pude agregar ${OWN} al stage: ${exec.firstLine(r.stderr)}`] };
    }
  }
  return p;
}

// 2026-12-14: si el commit de ship fallaba después de publicar, el archivo quedaba modificado por el arnés
// y git status lo mostraba, que es justo lo que la 0.9.0 quita. Solo si es exactamente lo que escribió:
// cualquier otra cosa ya no es suya. Lo aprobado sigue en el almacén y viaja en el commit siguiente.
function devolver(file, text) {
  let tree;
  try {
    tree = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  if (!text || tree !== text) return false;
  return exec.git(rootOf(file), ['checkout', 'HEAD', '--', OWN]).status === 0;
}

// ---------- podar ----------

// El checkout principal del repo de root, sin lanzar git: la carpeta que contiene su .git común. null si
// root no es un repo (el almacén vive entonces en .tmp/harness) o su git común no es una carpeta .git.
function mainOf(root) {
  const common = path.dirname(path.dirname(ajustes.storePath(root)));
  return path.basename(common) === '.git' ? path.dirname(common) : null;
}

function podar(file, rama, opts = {}) {
  const root = rootOf(file);
  const store = ajustes.load(root);
  const none = { dropped: 0, quitados: [], changed: false };
  if (!store.ajustes.length) return none;
  const main = mainOf(root);
  if (!main) return none;
  const bases = [];
  const head = exec.git(main, ['show', `HEAD:./${OWN}`]);
  if (head.status === 0) {
    const h = tryParse(head.stdout);
    if (h.error) return none;
    bases.push(h.data);
  } else {
    // El principal no lo versiona: el de su árbol es el archivo de su rama.
    let text;
    try {
      text = fs.readFileSync(path.join(main, MANIFEST), 'utf8');
    } catch {
      return none;
    }
    const t = tryParse(text);
    if (t.error) return none;
    bases.push(t.data);
  }
  if (opts.origin !== false) {
    const branch = rama || require('./branches.js').mergeTargets(main).branch;
    const ref = `refs/remotes/origin/${branch}`;
    const o = exec.git(main, ['show', `${ref}:${OWN}`]);
    if (o.status === 0) {
      const d = tryParse(o.stdout);
      if (d.error) return none;
      bases.push(d.data);
    } else if (exec.git(main, ['rev-parse', '--verify', '--quiet', ref]).status === 0) {
      return none; // esa rama de origin existe y no trae el manifiesto: nada de lo guardado llegó
    }
  }
  const r = ajustes.prune(root, bases);
  const kept = r.store.ajustes;
  const quitados = store.ajustes.filter((a) => !kept.some((k) => k.fecha === a.fecha && k.detalle === a.detalle)).map((a) => a.detalle || ajustes.describe(a));
  return { dropped: r.dropped, quitados, changed: r.changed };
}

module.exports = { plan, publish, devolver, podar };
