'use strict';
// Lo que deja usable un worktree nativo (docs/PLAN.md §7) y comparten worktree-carpeta.js (equipNative
// y materialize), build.js (la app con los puertos del worktree) e issues.js: qué .env* se copian, cómo
// se corren sus puertos para que la app del worktree corra al lado de la del checkout principal, y
// dónde queda anotado (<worktree>/.tmp/harness/puertos.json).

const fs = require('fs');
const path = require('path');
const { DB_VAR } = require('./database.js');
const { list, key } = require('./worktree-nativo.js');

const NATIVE_PORTS = 'puertos.json';

const present = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

// Los .env* de la raíz de un workspace que se copian al worktree: todos menos .env.example.
function envFiles(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && /^\.env(\..+)?$/.test(d.name) && d.name !== '.env.example').map((d) => d.name);
  } catch {
    /* sin carpeta */
  }
  return names.sort();
}

const PORT_LINE = /^(\s*(?:export\s+)?([A-Za-z0-9_]*PORT)\s*=\s*)(["']?)(\d+)\3(\s*(?:#.*)?)$/i;
const LOCAL_PORT = /\b(localhost|127\.0\.0\.1):(\d+)\b/g;
// El puerto de la app, no el de su base: DB_PORT o MYSQL_PORT apuntan a la base que el worktree
// comparte con el principal, y desplazarlos lo dejaría sin base.
const appPort = (l) => {
  const m = l.match(PORT_LINE);
  return m && !DB_VAR.test(m[2]) ? { head: m[1], quote: m[3], port: Number(m[4]), tail: m[5] } : null;
};

// En las copias de .env, [{ ws, file }]: cada variable que termina en PORT con valor numérico suma el
// desplazamiento, salvo la de una base (DB_PORT, MYSQL_PORT…), y cada localhost:<puerto> o
// 127.0.0.1:<puerto> que apunta al puerto original de otro workspace pasa al nuevo, para que el front
// del worktree hable con su back. Con 0 no se toca nada. extra son puertos propios que no están en un
// .env, [{ ws, port }]: el de ng serve, para que dos clients no choquen y el CORS de la api del worktree
// apunte al suyo. known es el mapa de lo que ya se corrió en este worktree, [{ ws, from, to }]: una copia
// nueva que apunta a uno de esos puertos también pasa al nuevo. → el mapa [{ ws, from, to }]
function shiftPorts(files, offset, extra = [], known = []) {
  const own = new Map();
  const add = (ws, port) => own.set(ws, [...new Set([...(own.get(ws) || []), port])]);
  for (const f of files) {
    for (const l of fs.readFileSync(f.file, 'utf8').split(/\r?\n/)) {
      const m = appPort(l);
      if (m) add(f.ws, m.port);
    }
  }
  for (const e of extra) add(e.ws, e.port);
  const map = [...own].flatMap(([ws, ports]) => ports.map((from) => ({ ws, from, to: from + offset })));
  if (!offset) return map;
  for (const f of files) rewrite(f, [...known, ...map], (p) => p + offset);
  return map;
}

// Reescribe un .env copiado: con own, sus puertos propios pasan por own; cada localhost:<puerto> de otro
// workspace del mapa pasa a su puerto nuevo.
function rewrite(f, map, own = null) {
  const others = new Map(map.filter((m) => m.ws !== f.ws).map((m) => [m.from, m.to]));
  const text = fs.readFileSync(f.file, 'utf8');
  const next = text
    .split(/(\r?\n)/)
    .map((l) => {
      const m = appPort(l);
      if (m) return own ? `${m.head}${m.quote}${own(m.port)}${m.quote}${m.tail}` : l;
      return l.replace(LOCAL_PORT, (all, host, p) => (others.has(Number(p)) ? `${host}:${others.get(Number(p))}` : all));
    })
    .join('');
  if (next !== text) fs.writeFileSync(f.file, next);
}

// Las copias que ya se corrieron, cuando llegan puertos nuevos al mapa del worktree: cada localhost:<puerto>
// de uno de ellos pasa al nuevo; sus puertos propios no se tocan otra vez. En una carpeta, un repo traído
// después que otro (un plan que nombraba solo uno, recover, materialize --repo) dejaba la URL del back en
// el .env del front apuntando al puerto del checkout principal (H23, academico, 2026-12-14).
// known es el mapa de antes: un puerto que ya es el nuevo de uno de ellos no se mueve otra vez, aunque
// coincida con el original del que llega. No se sabe a cuál apuntaba, y moverlo lo mandaría al
// equivocado: con api 3000 → 3010, la URL de la api en el .env del front ya dice 3010, y un pagos que
// llega con 3010 se la llevaba a 3020 (revisión de la etapa 4, 2026-12-15).
function followPorts(files, map, known = []) {
  const moved = new Set(known.map((m) => m.to));
  const fresh = map.filter((m) => !moved.has(m.from));
  for (const f of files) rewrite(f, fresh);
}

// Los desplazamientos que ya usan los otros worktrees del repo de w, nativos o no, para que la app de
// cada uno corra al lado de las demás.
function usedOffsets(w) {
  const used = new Set();
  for (const o of list(w.main).slice(1)) {
    if (key(o.path) === key(w.path)) continue;
    try {
      used.add(JSON.parse(fs.readFileSync(path.join(o.path, '.tmp', 'harness', NATIVE_PORTS), 'utf8')).offset);
    } catch {
      /* sin puertos propios */
    }
  }
  return used;
}

// La línea de los puertos de un worktree nativo: la app se levanta pidiéndola, y build la arranca
// desde aquí con ellos en el entorno del proceso.
const portsLine = (ports) => `puertos de este worktree: ${ports.map.map((m) => `${m.ws} ${m.from} → ${m.to}`).join(', ')}; la app se levanta desde aquí con ellos: pide que la levanten y quedan en su entorno, por encima de cualquier .env`;

// El puerto de ng serve de una carpeta: el "port" de su angular.json, o 4200; null si no es Angular. ng
// serve no lee PORT del .env, así que su puerto se corre aparte.
function ngPort(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'angular.json'), 'utf8');
  } catch {
    return null;
  }
  const m = text.match(/"port"\s*:\s*(\d+)/);
  return m ? Number(m[1]) : 4200;
}

module.exports = { NATIVE_PORTS, present, envFiles, shiftPorts, followPorts, usedOffsets, portsLine, ngPort };
