'use strict';
// Los ajustes de la configuración del arnés que aprueba la persona, guardados fuera del árbol
// (docs/CAMBIOS-AUDITORIA-0.8.11.md, etapa 1). Hasta la 0.8.11 un ajuste aprobado reescribía el
// .claude/harness.json versionado: quedaba «M .claude/harness.json» en el worktree y en el checkout
// principal, git se negaba a cambiar de rama, traer o mezclar, y la persona terminaba corriendo git a
// mano (57995e1b, 9ad32965, c97beca0); en 57995e1b ship subió además la copia vieja entera y le quitaba
// a develop unas 250 líneas. Desde la 0.9.0 lo aprobado es una lista de operaciones sobre el manifiesto
// que se aplica encima del archivo de la rama al leerlo (lib/manifest.js read), y el archivo no se toca.
//
// Dónde: <carpeta .git común del repo>/arnes/ajustes.json, una vez por repo, así que vale en el checkout
// principal y en todos sus worktrees y sobrevive a que se borre uno. Se calcula sin lanzar git (el guard
// carga el proyecto en cada llamada de herramienta): .git como carpeta, o el archivo «gitdir: …» de un
// worktree más el commondir de esa carpeta. Si la raíz no es un repo, <raíz>/.tmp/harness/ajustes.json.
// Un almacén es de un solo manifiesto: el <raíz>/.claude/harness.json de esa raíz.
//
// En disco:
//   { "version": 1,
//     "meta": { … },                        libre para quien lo necesite (la migración marca ahí que corrió)
//     "ajustes": [
//       { "id": "3f9a1c0b7e2d",              lo nombra al guardarlo; uno guardado sin id recibe uno fijo al leerlo
//         "fecha": "2026-12-14T15:04:05.000Z",
//         "detalle": "api · defaultBranch: main → develop",   lo que aprobó la persona, en sus palabras
//         "local": false,                    true: solo de esta máquina (un puerto, una ruta); no se publica
//         "ops": [ { "op": "set", "path": ["workspaces", { "name": "api" }, "defaultBranch"], "value": "develop" } ],
//         "publicado": { "rama": "feature/cobros", "sha": "<commit que lo llevó>", "fecha": "…" } } ] }
//                                            solo si ya salió en un push de ship (lib/ajustes-git.js)
//
// Un ajuste se publica una vez (2026-12-14). Sin marca, cada entrega escribía en el archivo todo ajuste no
// local que a esa rama le faltara: si el equipo quitaba en develop lo que un ajuste publicado había
// agregado, la entrega siguiente desde esta máquina lo volvía a meter, porque la poda espera a que también
// lo traiga el checkout principal. publicado lo pone ship cuando el push que llevó ese commit sale bien, y
// desde ahí el ajuste ya no viaja; sigue valiendo en esta máquina hasta que la poda lo quite. La marca no
// se hereda: lo que la persona aprueba después sobre lo mismo es un ajuste nuevo, sin marca.
//
// Una operación es { op, path, value }. path va de la raíz del manifiesto hacia adentro: cada paso es una
// clave, o un selector { name } dentro de workspaces y { path } dentro de repos, que emparejan el elemento
// por su clave y no por su posición.
//   set     pone value en path, entero (un workspace nuevo es un set sobre su selector)
//   unset   quita path
//   add     suma a la lista de textos de path los miembros de value que no tiene, al final; si la lista
//           no existe, la crea
//   remove  quita de esa lista los miembros de value
// Una lista de textos (riskPaths, forbidden, codeGlobs, los comandos…) es un conjunto: si el cambio se
// puede decir con miembros, se dice así, y un ajuste no pisa las rutas que el equipo agregue después.
// Lo que no se puede decir con miembros (reordenar, repetir) y cualquier otro valor se reemplaza entero.
//
// Exporta:
//   storePath(root)             ruta del almacén de esa raíz de repo o de worktree
//   load(root)                  { file, version, meta, ajustes, error? }; sin almacén, vacío; ilegible,
//                               vacío con error (nunca lanza)
//   save(root, store)           lo escribe tal cual (version, meta, ajustes)
//   update(root, fn)            load, fn y save con el almacén tomado (<almacén>.lock): dos sesiones que
//                               guardan a la vez no se pisan. fn → el almacén a guardar, o null. Si el
//                               almacén no se pudo leer, antes de escribir encima guarda una copia del
//                               archivo ilegible en antes/ (origen «ajustes-ilegible»)
//   marcar(root, ids, marca)    pone publicado: marca ({ rama, sha, fecha }) en esos ajustes
//   desmarcar(root, ids)        les quita publicado: vuelven a estar pendientes de publicar
//   record(root, ajuste, base)  guarda un ajuste nuevo { fecha?, detalle, local?, ops }: lo nuevo tapa lo
//                               que había en esas rutas (agregar y luego quitar el mismo miembro se
//                               anulan), y de lo nuevo se descarta lo que no cambia nada respecto de base
//                               (el manifiesto de la rama) más los ajustes que quedaron. Los ya guardados
//                               no se podan contra base: otra rama del repo puede necesitarlos todavía.
//                               → el almacén guardado
//   prune(root, bases)          quita lo que ya no cambia nada respecto de ninguna de las bases (una, o una
//                               lista: origin/<rama por defecto> y el HEAD del checkout principal, que arma
//                               lib/ajustes-git.js podar). → { store, dropped, changed }
//   diff(antes, despues)        → operaciones
//   apply(data, ops)            → { data, skipped }: no toca data; idempotente. Una operación sobre algo que
//                               la base ya no tiene (un workspace que se quitó) se salta, y skipped lo dice
//                               en una línea; nunca es un error
//   get(data, path)             el valor en path, o undefined
//   pending(base, ops)          las operaciones que todavía cambian algo sobre base, con solo los miembros
//                               que faltan: lo que a esa rama le falta
//   compose(ajustes, nuevo, base)  la lista que guardaría record, sin escribir. Lo nuevo nunca trae
//                               publicado, y no se anula contra un ajuste ya publicado (ver compose)
//   effective(base, ajustes, validate)  → { data, applied, skipped }: aplica cada ajuste entero o nada; uno
//                               con el que validate(data) deja de dar [] se salta y se dice
//   merge3(base, nuestro, suyo) → { data, conflicts, skipped }: diff(base, suyo) sobre nuestro. Las listas
//                               de textos quedan con la unión; si los dos lados cambiaron el mismo valor,
//                               gana el que llega (suyo) y conflicts lo dice
//   describe(ajuste)            el ajuste en una línea: fecha, detalle (o sus operaciones) y si es local
//   opText(op)                  una operación en palabras
//   changeText(base, ops)       el cambio en palabras contra la base sobre la que se propuso, una línea
//                               por operación: «api · defaultBranch: main → develop», «api · riskPaths:
//                               3 más (…)»
//   fingerprint(x)              sha256 de x con las claves ordenadas
//
// Copias antes de descartar (2026-12-14). Desde la 0.9.0 una edición sin commitear de un harness.json
// solo puede ser de la persona, y devolverlo a git (el guard lo deja, la migración lo hace con las copias
// viejas que dejó carry) la perdería. Antes se guarda el archivo tal cual en <.git común>/arnes/antes/,
// junto al almacén: no se pregunta y no se pierde nada.
//   antesDir(root)              la carpeta de las copias del repo de esa raíz
//   origenOf(root)              de dónde sale una copia, para su nombre: «principal», o «worktree-<nombre>»
//                               si root está bajo .claude/worktrees/ (en una carpeta multi-repo,
//                               «worktree-<nombre>-<repo>»)
//   keepCopy(root, contenido, origen?, now?)  escribe <antesDir>/<origen>-<AAAA-MM-DD-HHMMSS>.json con el
//                               contenido tal cual (texto o Buffer). No pisa otra copia (suma -2, -3…), y si
//                               ya hay una del mismo origen con el mismo contenido no escribe otra: correr
//                               la migración dos veces, o devolver dos veces la misma edición, deja una.
//                               → { file, nueva }

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VERSION = 1;
const OPS = ['set', 'unset', 'add', 'remove'];
// Las listas cuyos elementos se emparejan por una clave y no por su posición, y cómo se nombran.
const KEYED = { workspaces: 'name', repos: 'path' };
const KIND = { name: 'el workspace', path: 'el repo' };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const unique = (list) => [...new Set(list)];
const isSel = (seg) => isObj(seg);
const selKey = (seg) => Object.keys(seg)[0];

// JSON con las claves ordenadas: el mismo objeto con las claves en otro orden es el mismo valor.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (isObj(v)) {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return v === undefined ? 'undefined' : JSON.stringify(v);
}
const same = (a, b) => canon(a) === canon(b);
const samePath = (a, b) => a.length === b.length && same(a, b);
const startsWith = (p, prefix) => p.length >= prefix.length && same(p.slice(0, prefix.length), prefix);

function fingerprint(x) {
  return crypto.createHash('sha256').update(canon(x)).digest('hex');
}

// ---------- operaciones ----------

// La clave de emparejamiento de la lista en at, si es una de KEYED (solo en la raíz).
const keyOf = (at) => (at.length === 1 && typeof at[0] === 'string' && Object.prototype.hasOwnProperty.call(KEYED, at[0]) ? KEYED[at[0]] : null);

function keyedList(v, key) {
  if (!Array.isArray(v) || !v.every((x) => isObj(x) && typeof x[key] === 'string')) return false;
  return new Set(v.map((x) => x[key])).size === v.length;
}

const withMembers = (base, add, remove) => [...base.filter((x) => !remove.includes(x)), ...add];

function walk(a, b, at, out) {
  if (same(a, b)) return;
  if (b === undefined) {
    out.push({ op: 'unset', path: at });
    return;
  }
  if (isObj(a) && isObj(b)) {
    for (const k of unique([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], [...at, k], out);
    return;
  }
  const key = keyOf(at);
  if (key && keyedList(a, key) && keyedList(b, key)) {
    for (const eb of b) walk(a.find((ea) => ea[key] === eb[key]), eb, [...at, { [key]: eb[key] }], out);
    for (const ea of a) if (!b.some((eb) => eb[key] === ea[key])) out.push({ op: 'unset', path: [...at, { [key]: ea[key] }] });
    return;
  }
  if (isStrList(b) && (a === undefined || isStrList(a))) {
    const base = a || [];
    const add = unique(b.filter((x) => !base.includes(x)));
    const remove = unique(base.filter((x) => !b.includes(x)));
    if (same(withMembers(base, add, remove), b)) {
      if (remove.length) out.push({ op: 'remove', path: at, value: remove });
      if (add.length || a === undefined) out.push({ op: 'add', path: at, value: add });
      return;
    }
  }
  out.push({ op: 'set', path: at, value: clone(b) });
}

function diff(antes, despues) {
  const out = [];
  walk(antes, despues, [], out);
  return out;
}

// La ruta en palabras: «api · riskPaths», sin el nombre de la lista antes de un selector.
function where(p) {
  const parts = [];
  p.forEach((seg, i) => {
    if (isSel(seg)) parts.push(String(seg[selKey(seg)]));
    else if (!(typeof seg === 'string' && isSel(p[i + 1]) && KEYED[seg])) parts.push(seg);
  });
  return parts.join(' · ') || '(raíz)';
}

const short = (v) => {
  const s = JSON.stringify(v);
  return s && s.length > 60 ? `${s.slice(0, 57)}…` : s;
};
const members = (list) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} y ${list.length - 3} más` : list.join(', '));

function opText(o) {
  const w = where(o.path);
  if (o.op === 'set') return isSel(o.path[o.path.length - 1]) ? `${w}: agregado` : `${w} = ${short(o.value)}`;
  if (o.op === 'unset') return `${w}: quitado`;
  if (o.op === 'add') return `${w}: + ${members(o.value)}`;
  return `${w}: − ${members(o.value)}`;
}

// El cambio en palabras, una línea por operación, contra la configuración sobre la que se propuso:
// «api · defaultBranch: main → develop», «api · riskPaths: 3 más (…)». Es lo que ajuste.js propone le
// muestra al modelo para que se lo diga a la persona (2026-12-14).
const NEW = { name: 'workspace nuevo', path: 'repo nuevo' };
const plain = (v) => (v === undefined ? 'sin valor' : typeof v === 'string' ? v : short(v));
const few = (list) => (list.length > 3 ? `${list.slice(0, 3).join(', ')}, …` : list.join(', '));

function changeText(base, ops) {
  return ops.map((o) => {
    const w = where(o.path);
    const old = get(base, o.path);
    const last = o.path[o.path.length - 1];
    if (isSel(last)) return o.op === 'unset' ? `${w}: quitado` : old === undefined ? `${w}: ${NEW[selKey(last)] || 'nuevo'}` : `${w}: reemplazado`;
    if (o.op === 'set' || o.op === 'unset') return `${w}: ${plain(old)} → ${plain(o.value)}`;
    return `${w}: ${o.value.length} ${o.op === 'add' ? 'más' : 'menos'} (${few(o.value)})`;
  });
}

// El hijo de cur en seg: { value } o { missing } o { bad } si cur no es lo que el paso espera.
function child(cur, seg, at) {
  if (isSel(seg)) {
    if (!Array.isArray(cur)) return { bad: `${where(at) || '(raíz)'} ya no es una lista` };
    const k = selKey(seg);
    const value = cur.find((x) => isObj(x) && x[k] === seg[k]);
    return value === undefined ? { missing: `ya no está ${KIND[k] || k} ${seg[k]}` } : { value };
  }
  if (!isObj(cur)) return { bad: `${where(at)} ya no es un objeto` };
  return cur[seg] === undefined ? { missing: true } : { value: cur[seg] };
}

// Aplica una operación sobre root, que se modifica. → { skip } con el motivo si no se pudo.
function applyOne(root, o) {
  const creates = o.op === 'set' || o.op === 'add';
  let cur = root;
  for (let i = 0; i < o.path.length - 1; i++) {
    const seg = o.path[i];
    const c = child(cur, seg, o.path.slice(0, i));
    if (c.bad) return { skip: c.bad };
    if (c.missing) {
      if (isSel(seg)) return { skip: c.missing };
      if (!creates) return {};
      cur[seg] = isSel(o.path[i + 1]) ? [] : {};
      cur = cur[seg];
      continue;
    }
    cur = c.value;
  }
  const last = o.path[o.path.length - 1];
  const parentAt = o.path.slice(0, -1);
  if (isSel(last)) {
    if (!Array.isArray(cur)) return { skip: `${where(parentAt)} ya no es una lista` };
    const k = selKey(last);
    const i = cur.findIndex((x) => isObj(x) && x[k] === last[k]);
    if (o.op === 'set') {
      if (i >= 0) cur[i] = clone(o.value);
      else cur.push(clone(o.value));
    } else if (o.op === 'unset') {
      if (i >= 0) cur.splice(i, 1);
    } else return { skip: 'operación de lista sobre un elemento' };
    return {};
  }
  if (!isObj(cur)) return { skip: `${where(parentAt)} ya no es un objeto` };
  if (o.op === 'set') cur[last] = clone(o.value);
  else if (o.op === 'unset') delete cur[last];
  else {
    if (cur[last] === undefined) {
      if (o.op === 'remove') return {};
      cur[last] = [];
    }
    if (!isStrList(cur[last])) return { skip: `${where(o.path)} ya no es una lista de textos` };
    if (o.op === 'add') cur[last].push(...o.value.filter((x) => !cur[last].includes(x)));
    else cur[last] = cur[last].filter((x) => !o.value.includes(x));
  }
  return {};
}

function applyTo(data, o) {
  if (!o.path.length) return o.op === 'set' ? { data: clone(o.value) } : { data, skip: 'operación sin ruta' };
  const copy = clone(data);
  const r = applyOne(copy, o);
  return r.skip ? { data, skip: r.skip } : { data: copy };
}

function apply(data, ops) {
  let cur = clone(data);
  const skipped = [];
  for (const o of ops) {
    const r = applyTo(cur, o);
    if (r.skip) skipped.push(`${opText(o)}: ${r.skip}`);
    cur = r.data;
  }
  return { data: cur, skipped };
}

function get(data, p) {
  let cur = data;
  for (const seg of p) {
    if (cur === undefined) return undefined;
    if (isSel(seg)) cur = Array.isArray(cur) ? cur.find((x) => isObj(x) && x[selKey(seg)] === seg[selKey(seg)]) : undefined;
    else cur = isObj(cur) ? cur[seg] : undefined;
  }
  return cur;
}

// Solo los miembros que todavía cambian algo, en una operación de lista.
function trimmed(cur, o) {
  if (o.op !== 'add' && o.op !== 'remove') return o;
  const list = get(cur, o.path);
  if (!isStrList(list)) return o;
  return { ...o, value: o.value.filter((x) => (o.op === 'add' ? !list.includes(x) : list.includes(x))) };
}

// → { ops, data }: las que cambian algo, una tras otra desde base, y cómo queda.
function pendingFrom(base, ops) {
  let cur = clone(base);
  const out = [];
  for (const o of ops) {
    const t = trimmed(cur, o);
    if ((t.op === 'add' || t.op === 'remove') && !t.value.length && get(cur, t.path) !== undefined) continue;
    const r = applyTo(cur, t);
    if (r.skip || same(r.data, cur)) continue;
    out.push(t);
    cur = r.data;
  }
  return { ops: out, data: cur };
}

const pending = (base, ops) => pendingFrom(base, ops).ops;

// ---------- ajustes ----------

// Lo que una operación nueva deja de las anteriores: un set o unset tapa lo que había en esa ruta y
// debajo; una de lista se lleva sus miembros de las de lista anteriores en la misma ruta (agregar y
// luego quitar el mismo miembro se anulan).
function supersede(older, newer) {
  const out = [];
  for (let o of older) {
    let gone = false;
    for (const n of newer) {
      if (n.op === 'set' || n.op === 'unset') {
        if (startsWith(o.path, n.path)) gone = true;
      } else if ((o.op === 'add' || o.op === 'remove') && samePath(o.path, n.path)) {
        const left = o.value.filter((x) => !n.value.includes(x));
        if (!left.length) gone = true;
        else o = { ...o, value: left };
      }
      if (gone) break;
    }
    if (!gone) out.push(o);
  }
  return out;
}

// Una tras otra desde cada base a la vez: una operación se queda si todavía cambia algo en alguna de
// ellas, con los miembros que le faltan a alguna; un ajuste vacío se va. Son varias porque la poda mira
// origin/<rama por defecto> y el HEAD del checkout principal (paso 1.7, 2026-12-14): en renova365 los PR
// entran a develop y el principal vive en main, y un ajuste que ya llegó a develop le sigue faltando a main.
// Lo que se quita no cambiaba nada en ninguna, así que cada base avanza igual con lo que queda.
function pruned(ajustes, bases) {
  let curs = bases.map(clone);
  const out = [];
  for (const a of ajustes) {
    const ops = [];
    for (const o of a.ops) {
      const live = curs.map((c) => pendingFrom(c, [o]).ops[0]).filter(Boolean);
      if (!live.length) continue;
      ops.push(o.op === 'add' || o.op === 'remove' ? { ...o, value: o.value.filter((x) => live.some((t) => t.value.includes(x))) } : o);
    }
    if (!ops.length) continue;
    out.push({ ...a, ops });
    curs = curs.map((c) => apply(c, ops).data);
  }
  return out;
}

// Un ajuste nuevo lleva su id y nunca la marca de publicado (2026-12-14): lo que se aprueba hoy no salió
// en ningún push, aunque tape a uno que sí.
const newId = () => crypto.randomBytes(6).toString('hex');
function normalized(nuevo) {
  const { publicado, ...rest } = nuevo;
  return { ...rest, id: newId(), fecha: nuevo.fecha || new Date().toISOString(), detalle: String(nuevo.detalle || ''), local: Boolean(nuevo.local), ops: nuevo.ops || [] };
}

// Lo nuevo tapa lo viejo (supersede), y de lo nuevo se descarta lo que no cambia nada respecto de base
// más los ajustes viejos que quedaron. Lo que ya estaba guardado no se poda contra base: el almacén es
// uno por repo y lo comparten el checkout principal y todos los worktrees, cada uno en su rama, y un
// ajuste que ya trae la rama de un pedido sin fusionar le sigue faltando a main (2026-12-14). Eso lo
// quita solo prune, contra origin y el checkout principal a la vez.
// Va en dos vueltas: primero lo nuevo se recorta contra base más todo lo guardado (si no, un miembro
// que lo nuevo repite taparía al viejo y después se recortaría contra la rama, y se perdería para las
// demás); después tapa lo viejo, y lo que quedó de lo nuevo se mira otra vez contra base más lo que
// sobrevivió, para que agregar y luego quitar el mismo miembro se anulen.
// Con uno ya publicado no se anulan (2026-12-14): su cambio ya está en una rama de origin, y lo nuevo que
// lo deshace («quita X» después de «agrega X», o volver al valor de antes) tiene que viajar para
// deshacerlo allá. En la segunda vuelta el publicado cuenta entero, como estaba antes de taparlo. Lo que
// queda de él después de supersede conserva su marca; lo nuevo va sin marca.
function compose(ajustes, nuevo, base) {
  const n = normalized(nuevo);
  const over = (list) => list.reduce((d, a) => apply(d, a.ops).data, clone(base));
  const fresh = pendingFrom(over(ajustes), n.ops).ops;
  const covered = ajustes.map((a) => ({ ...a, ops: supersede(a.ops, fresh) }));
  const older = covered.filter((a) => a.ops.length);
  const ops = pendingFrom(over(covered.map((a, i) => (a.publicado ? ajustes[i] : a))), fresh).ops;
  return ops.length ? [...older, { ...n, ops }] : older;
}

function describe(a) {
  const what = a.detalle || (a.ops || []).map(opText).join('; ');
  return `${String(a.fecha || '').slice(0, 10)} · ${what}${a.local ? ' · solo esta máquina' : ''}`;
}

function effective(base, ajustes, validate) {
  let data = clone(base);
  let broken = ajustes.length ? validate(data).length > 0 : false;
  const applied = [];
  const skipped = [];
  for (const a of ajustes) {
    const r = apply(data, a.ops);
    const errs = validate(r.data);
    // Un ajuste con el que la configuración deja de validar no entra entero. Si ya no validaba sin él,
    // entra: puede ser justo el que la arregla.
    if (errs.length && !broken) {
      skipped.push(`${describe(a)}: se salta, con él la configuración no valida (${errs[0]})`);
      continue;
    }
    skipped.push(...r.skipped.map((s) => `${describe(a)}: ${s}`));
    if (r.skipped.length === a.ops.length) continue;
    data = r.data;
    broken = errs.length > 0;
    applied.push(a);
  }
  return { data, applied, skipped };
}

function merge3(base, nuestro, suyo) {
  const theirs = diff(base, suyo);
  const ours = diff(base, nuestro);
  const conflicts = [];
  for (const t of theirs) {
    if (t.op !== 'set' && t.op !== 'unset') continue;
    const o = ours.find((x) => (x.op === 'set' || x.op === 'unset') && samePath(x.path, t.path));
    if (o && !same(o.value, t.value)) {
      const shown = (x) => (x.op === 'unset' ? 'sin valor' : short(x.value));
      conflicts.push(`${where(t.path)}: los dos lados lo cambiaron; queda ${shown(t)}, el que llega, y no ${shown(o)}`);
    }
  }
  const r = apply(nuestro, theirs);
  return { data: r.data, conflicts, skipped: r.skipped };
}

// ---------- almacén ----------

// La carpeta .git común de esa raíz, o null si la raíz no es un repo. Sin lanzar git.
function commonDir(root) {
  const dotgit = path.join(root, '.git');
  let st;
  try {
    st = fs.statSync(dotgit);
  } catch {
    return null;
  }
  let dir = dotgit;
  if (st.isFile()) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    if (!m) return null;
    dir = path.resolve(root, m[1]);
  }
  try {
    return path.resolve(dir, fs.readFileSync(path.join(dir, 'commondir'), 'utf8').trim());
  } catch {
    return dir;
  }
}

function storePath(root) {
  const common = commonDir(root);
  return common ? path.join(common, 'arnes', 'ajustes.json') : path.join(root, '.tmp', 'harness', 'ajustes.json');
}

const validOp = (o) => isObj(o) && OPS.includes(o.op) && Array.isArray(o.path) && ((o.op !== 'add' && o.op !== 'remove') || isStrList(o.value));

function load(root) {
  const file = storePath(root);
  const empty = { file, version: VERSION, meta: {}, ajustes: [] };
  let text;
  for (let i = 0; text === undefined; i++) {
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      // Mientras otro proceso lo renombra (save), Windows puede negar la lectura un instante: sin esto, esa
      // llamada leía la configuración sin los ajustes.
      if (i >= 20 || !BUSY.has(e.code)) return empty;
      sleep(10);
    }
  }
  let d;
  try {
    d = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    return { ...empty, error: `${file}: ilegible (${e.message})` };
  }
  if (!isObj(d)) return { ...empty, error: `${file}: ilegible (no es un objeto)` };
  const ajustes = (Array.isArray(d.ajustes) ? d.ajustes : [])
    .filter((a) => isObj(a) && Array.isArray(a.ops))
    .map((a) => withMark({ ...a, id: typeof a.id === 'string' && a.id ? a.id : fixedId(a), ops: a.ops.filter(validOp) }))
    .filter((a) => a.ops.length);
  return { file, version: d.version || VERSION, meta: isObj(d.meta) ? d.meta : {}, ajustes };
}

// Uno guardado antes de que hubiera id (o escrito a mano) recibe uno fijo, el mismo en cada lectura: así
// ship lo puede nombrar entre el commit y el push aunque el almacén no se haya vuelto a escribir.
const fixedId = (a) => fingerprint([a.fecha, a.detalle, Boolean(a.local)]).slice(0, 12);

// Una marca que no trae el commit no vale: el ajuste vuelve a estar pendiente.
function withMark(a) {
  if (a.publicado === undefined) return a;
  const { publicado, ...rest } = a;
  return isObj(publicado) && typeof publicado.sha === 'string' && publicado.sha ? a : rest;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Se escribe en un temporal y se renombra: el guard puede estar leyéndolo en ese momento. En Windows el
// renombre falla con EPERM mientras otro proceso tiene abierto el destino (un hook que lo lee, otro save,
// el antivirus): se reintenta un rato corto antes de rendirse (2026-12-14; aprueba se caía con la traza).
function save(root, store) {
  const file = storePath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: store.version || VERSION, meta: store.meta || {}, ajustes: store.ajustes || [] }, null, 2)}\n`);
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      break;
    } catch (e) {
      if (i >= 80 || !BUSY.has(e.code)) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      sleep(25);
    }
  }
  return { ...store, file };
}

// Leer, cambiar y guardar con el almacén tomado. Es uno por repo y lo usan a la vez varias sesiones
// (aprueba en una, la poda o la migración al arrancar otra): sin candado, cada una leía, le sumaba lo suyo
// y la última en escribir borraba lo de las demás (2026-12-14). El candado es <almacén>.lock, creado con
// wx; uno de más de 10 s es de un proceso que murió y se quita. Si no se consigue en 5 s se sigue sin él:
// guardar no se frena por esto. fn(store) → el almacén a guardar, o null para no escribir.
// → { store, saved }
function update(root, fn) {
  const lock = `${storePath(root)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const until = Date.now() + 5000;
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lock, 'wx');
    } catch (e) {
      if (e.code !== 'EEXIST' && !BUSY.has(e.code)) break;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmSync(lock, { force: true });
      } catch {
        /* ya no está: se reintenta */
      }
      if (Date.now() > until) break;
      sleep(15);
    }
  }
  try {
    const store = load(root);
    const next = fn(store);
    if (!next) return { store, saved: false };
    // Un almacén que no se pudo leer se trata como vacío, y guardar encima lo pisaba con lo que se
    // perdía (2026-12-14): antes, una copia del archivo tal cual en antes/. Si la copia falla, no se pisa.
    if (store.error) keepCopy(root, fs.readFileSync(storePath(root)), 'ajustes-ilegible');
    return { store: save(root, next), saved: true };
  } finally {
    if (fd !== null) {
      fs.closeSync(fd);
      fs.rmSync(lock, { force: true });
    }
  }
}

function record(root, nuevo, base) {
  return update(root, (store) => ({ ...store, ajustes: compose(store.ajustes, nuevo, base) })).store;
}

function prune(root, base) {
  let before = [];
  let after = [];
  const r = update(root, (store) => {
    before = store.ajustes;
    after = pruned(store.ajustes, Array.isArray(base) ? base : [base]);
    return same(after, before) ? null : { ...store, ajustes: after };
  });
  return { store: r.store, dropped: before.length - after.length, changed: r.saved };
}

// La marca de publicado, por id (2026-12-14). Un id que ya no está (la poda lo quitó, o un ajuste nuevo lo
// tapó entero) no se marca: no hay nada que marcar. → true si escribió
function marcar(root, ids, marca) {
  const want = new Set(ids);
  return update(root, (store) => {
    if (store.error || !store.ajustes.some((a) => want.has(a.id))) return null;
    return { ...store, ajustes: store.ajustes.map((a) => (want.has(a.id) ? { ...a, publicado: { rama: marca.rama, sha: marca.sha, fecha: marca.fecha || new Date().toISOString() } } : a)) };
  }).saved;
}

function desmarcar(root, ids) {
  const want = new Set(ids);
  return update(root, (store) => {
    if (store.error || !store.ajustes.some((a) => want.has(a.id) && a.publicado)) return null;
    return { ...store, ajustes: store.ajustes.map((a) => (want.has(a.id) ? (({ publicado, ...rest }) => rest)(a) : a)) };
  }).saved;
}

// ---------- copias antes de descartar ----------

const antesDir = (root) => path.join(path.dirname(storePath(root)), 'antes');

function origenOf(root) {
  const m = /[\\/]\.claude[\\/]worktrees[\\/](.+?)[\\/]*$/i.exec(path.resolve(root));
  return m ? `worktree-${m[1]}` : 'principal';
}

const slug = (s) => String(s).replace(/[\\/]+/g, '-').replace(/[^\w.-]+/g, '_') || 'copia';

function keepCopy(root, contenido, origen = origenOf(root), now = new Date()) {
  const dir = antesDir(root);
  const body = Buffer.isBuffer(contenido) ? contenido : Buffer.from(String(contenido), 'utf8');
  const name = slug(origen);
  fs.mkdirSync(dir, { recursive: true });
  const prefix = `${name}-`;
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(prefix) || !f.endsWith('.json') || !/^\d{4}-/.test(f.slice(prefix.length))) continue;
    try {
      if (fs.readFileSync(path.join(dir, f)).equals(body)) return { file: path.join(dir, f), nueva: false };
    } catch {
      /* una copia que no se puede leer no cuenta */
    }
  }
  const stamp = now.toISOString().replace(/\.\d+Z$/, '').replace('T', '-').replace(/:/g, '');
  for (let n = 1; ; n++) {
    const file = path.join(dir, `${prefix}${stamp}${n > 1 ? `-${n}` : ''}.json`);
    try {
      fs.writeFileSync(file, body, { flag: 'wx' });
      return { file, nueva: true };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
}

module.exports = { VERSION, storePath, load, save, update, record, prune, marcar, desmarcar, diff, apply, pending, compose, effective, merge3, describe, opText, changeText, fingerprint, get, antesDir, origenOf, keepCopy };
