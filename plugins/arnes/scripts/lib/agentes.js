#!/usr/bin/env node
'use strict';
// El modelo de cada agente del arnés lo fija su definición (docs/PLAN.md §6.4 y §6.5): agents/<nombre>.md
// trae model y effort, y la herramienta Agent respeta un model o un effort pasado por el orquestador
// por encima de los de la definición. Lo usa arnes-mod antes de lanzar un agente arnes:*.
// Desde la 0.9.2 (2026-12-14, etapa 6) cada persona elige los suyos en su carpeta de configuración de
// Claude Code, fuera de los proyectos: <carpeta de configuración>/arnes/agentes.json (lib/compat.js
// configDir). Lo pidió así:
// «un archivo de configuración donde tenga los agentes que se usan, el modelo y el esfuerzo; con eso cada
// quien lo coloca a su gusto». Es un equipo, cada quien con su suscripción, y la definición vive en la
// copia instalada del plugin, que se pierde al actualizar. Lo edita ella a mano; el arnés solo lo crea
// cuando se pide (preferencias --crear) y le fija lo que ella nombró en su último mensaje (preferencias
// --fijar). No es configuración del proyecto y no entra en lib/configuracion.js, pero el modelo no lo
// escribe (prefsAt, en plan-guard y guard): si pudiera, se daría el modelo que check le negó (2026-12-14).
//   preferences([file]) { file, exists, entries, warnings }: entries tiene, por agente (dev, test-writer,
//                      reviewer y reviewer-acotada, la ronda acotada de review), su model y su effort
//                      válidos. Un valor que no es un texto de MODELS o EFFORTS, una entrada que no es de
//                      un agente del arnés, o un archivo que no parsea, no se puede leer o pasa de 64 KB se
//                      ignoran, y cada uno deja su aviso ({ agent, text }; agent null si es del archivo
//                      entero). Nunca lanza.
//   effective(key, prefs)
//                      { model, effort, from } con que va a correr el agente y de dónde sale cada uno:
//                      archivo, definicion o fabrica (la ronda acotada sin entrada propia: sonnet, como
//                      hasta la 0.9.1, y el effort del reviewer). Precedencia: el mensaje de la persona
//                      (eso lo juzga check), su archivo, la definición.
//   launchFor(key, prefs)
//                      lo que dice un script al mandar lanzar un agente: { fields, text, avisos }, con los
//                      campos que difieren de la definición del agente (vacío si es la misma: el
//                      lanzamiento va sin model ni effort), su texto ("con model "opus" y effort "high"")
//                      y una línea "aviso:" por cada valor ignorado de ese agente o del archivo.
//   definition(type)   { model, effort } del frontmatter de agents/<nombre>.md, o null si no es del arnés
//   check(root, { type, model, effort })
//                      null si el lanzamiento vale; si no, el motivo, que dice de dónde sale el valor que
//                      vale y nombra el archivo de la persona. Vale sin model ni effort, con los de la
//                      definición, con los de su archivo, con lo que la persona pidió en su último mensaje
//                      (la nota "respuesta" de prompt-context trae los modelos y el effort que nombró), y
//                      el reviewer con los de reviewer-acotada durante una ronda acotada de review (el
//                      start de review abierto dice "acotada", review.js round). Un tipo que no es arnes:*
//                      siempre vale. El model cuenta por su familia (alias) y el effort sin mayúsculas.
//   prefsAt(abs)       true si la ruta es un archivo de preferencias (…/arnes/agentes.json), y PREFS_WHY,
//                      el motivo de la negativa. Lo usan plan-guard y guard: solo mira la ruta.
// Uso: node agentes.js lanzamiento --type <arnes:x> [--model <m>] [--effort <e>]
//      node agentes.js preferencias [--crear | --fijar <agente> [--model <m>] [--effort <e>]]
//        imprime la ruta del archivo y, por agente, el modelo y el effort que van a correr y de dónde
//        salen; con --crear, si no existe, lo crea con los valores de fábrica (los de la definición, y
//        los de la ronda acotada), por un temporal que enlaza: nunca pisa uno que existe ni deja uno a
//        medias. Con --fijar escribe esa entrada (en un temporal que renombra, con las demás tal cual, y
//        lo crea si falta) solo si cada valor lo nombró la persona en su último mensaje, escrito por ella
//        en el chat (lo mismo que exige ajuste.js aprueba), e imprime en una línea cómo quedó.
// Exit: 0 vale, o preferencias mostradas, creadas, que ya existían o fijadas · 1 no vale, con el motivo
//       en stdout; --crear o --fijar no pudo escribir; o --fijar con un valor que la persona no pidió · 2 uso
//       inválido

const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { loadProject, posix } = require('./manifest.js');
const { read } = require('./timeline.js');
const { configDir } = require('./compat.js');

const AGENTS = path.resolve(__dirname, '..', '..', 'agents');
const alias = (m) => (String(m).match(/opus|sonnet|haiku|fable/i) || [String(m)])[0].toLowerCase();

// Los que acepta el parámetro model y effort de la herramienta Agent.
const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const KEYS = ['dev', 'test-writer', 'reviewer', 'reviewer-acotada'];
const BOUNDED = 'reviewer-acotada';
const prefsFile = () => path.join(configDir(), 'arnes', 'agentes.json');
// Unas preferencias caben en unas líneas: uno más grande no es esto, y leerlo en cada lanzamiento tarda.
const MAX_BYTES = 64 * 1024;

// El archivo de preferencias, en cualquier carpeta de configuración: el guard lo reconoce por la ruta, sin
// leer nada, y el shell lo nombra también por una variable que el guard no expande ($CLAUDE_CONFIG_DIR/…,
// $env:CLAUDE_CONFIG_DIR\…). Cerrarlo así cierra también un <proyecto>/…/arnes/agentes.json, que no existe
// en ningún proyecto del arnés (2026-12-14).
const PREFS = /(^|[\\/])arnes[\\/]agentes\.json$/i;
const prefsAt = (abs) => PREFS.test(String(abs));
const AGENTES_JS = path.resolve(__filename).split(path.sep).join('/');
// El comando que deja fija una preferencia que la persona pidió en su mensaje. Lo nombran el motivo del
// guard y el aviso de prompt-context (2026-12-14).
const FIJAR = `node "${AGENTES_JS}" preferencias --fijar <agente> [--model <m>] [--effort <e>]`;
const PREFS_WHY = `son las preferencias de la persona: el modelo y el esfuerzo de sus agentes los decide ella. Ella edita el archivo a mano, o te lo pide en un mensaje y corres ${FIJAR}. Leerlo sí puedes.`;

function definition(type) {
  const m = String(type || '').match(/^arnes:([\w-]+)$/);
  const file = m && path.join(AGENTS, `${m[1]}.md`);
  if (!file || !fs.existsSync(file)) return null;
  const fm = (fs.readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/) || [, ''])[1];
  const field = (k) => ((fm.match(new RegExp(`^${k}:\\s*(\\S+)`, 'm')) || [])[1]);
  return { model: field('model'), effort: field('effort') };
}

// La definición contra la que se compara cada entrada: la ronda acotada es el reviewer.
const agentOf = (key) => (key === BOUNDED ? 'reviewer' : key);
// Lo de fábrica: la definición, y la ronda acotada en sonnet, que es como corría hasta la 0.9.1.
function factory(key) {
  const def = definition(`arnes:${agentOf(key)}`) || {};
  return key === BOUNDED ? { model: 'sonnet', effort: def.effort } : def;
}

// Un valor del archivo como lo escribió la persona ("gpt-5", 5, null, ["opus"]), corto: va en una línea.
function shown(v) {
  const s = JSON.stringify(v) || String(v);
  return s.length > 40 ? `${s.slice(0, 39)}…` : s;
}

function preferences(file = prefsFile()) {
  const out = { file, exists: false, entries: {}, warnings: [] };
  const warn = (agent, text) => out.warnings.push({ agent, text });
  let raw;
  // Revisión de la etapa 6 (2026-12-14): uno ilegible (permisos, una carpeta con ese nombre) pasaba por
  // inexistente sin aviso, mientras preferencias decía «existe»; uno enorme se leía entero en cada
  // lanzamiento. Ahora los dos se ignoran y se dice.
  try {
    if (fs.statSync(file).size > MAX_BYTES) {
      out.exists = true;
      warn(null, 'pesa más de 64 KB, y unas preferencias caben en unas líneas; se ignora entero');
      return out;
    }
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return out;
    out.exists = true;
    warn(null, `no se puede leer (${e.code || e.message}); se ignora entero y cada agente va con su definición`);
    return out;
  }
  out.exists = true;
  let data;
  try {
    data = JSON.parse(raw.replace(/^﻿/, ''));
  } catch {
    warn(null, 'no es un JSON válido; se ignora entero y cada agente va con su definición');
    return out;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    warn(null, 'no es un objeto con una entrada por agente; se ignora entero');
    return out;
  }
  for (const [key, v] of Object.entries(data)) {
    if (!KEYS.includes(key)) {
      warn(null, `"${key}" no es un agente del arnés (${KEYS.join(', ')}); se ignora`);
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      warn(key, `${key}: no trae un objeto con model y effort; se ignora`);
      continue;
    }
    const e = {};
    // Solo un texto: String(["opus"]) daba "opus" y una lista contaba como el modelo (2026-12-14).
    for (const [k, val] of Object.entries(v)) {
      const s = typeof val === 'string' ? val.trim().toLowerCase() : null;
      if (k === 'model') {
        if (MODELS.includes(s)) e.model = s;
        else warn(key, `${key}: el modelo ${shown(val)} no es haiku, sonnet, opus ni fable; se ignora`);
      } else if (k === 'effort') {
        if (EFFORTS.includes(s)) e.effort = s;
        else warn(key, `${key}: el esfuerzo ${shown(val)} no es low, medium, high, xhigh ni max; se ignora`);
      } else warn(key, `${key}: "${k}" no es model ni effort; se ignora`);
    }
    out.entries[key] = e;
  }
  return out;
}

function effective(key, prefs = preferences()) {
  const mine = prefs.entries[key] || {};
  const base = factory(key);
  const fromBase = key === BOUNDED ? 'fabrica' : 'definicion';
  return {
    model: mine.model || base.model,
    effort: mine.effort || base.effort,
    from: { model: mine.model ? 'archivo' : fromBase, effort: mine.effort ? 'archivo' : fromBase },
  };
}

function launchFor(key, prefs = preferences()) {
  const def = definition(`arnes:${agentOf(key)}`) || {};
  const eff = effective(key, prefs);
  const fields = {};
  if (eff.model && eff.model !== alias(def.model)) fields.model = eff.model;
  if (eff.effort && eff.effort !== def.effort) fields.effort = eff.effort;
  const parts = Object.entries(fields).map(([k, v]) => `${k} "${v}"`);
  const avisos = prefs.warnings.filter((w) => w.agent === null || w.agent === key).map((w) => `aviso: ${posix(prefs.file)} · ${w.text}`);
  return { fields, text: parts.length ? `con ${parts.join(' y ')}` : '', avisos };
}

// La respuesta escrita por la persona en el chat: lo mismo que exige ajuste.js aprueba (el origen composer
// que deja arnes-mod, su sha256, sin marcas de agentes ni un slash command). check no lo pide, como hasta la
// 0.9.1: vale para un lanzamiento de ese turno. --fijar sí, porque lo que escribe queda (2026-12-14).
const written = (e) => e.origen === 'composer' && /^[0-9a-f]{64}$/.test(e.hash || '') && !e.marcas && !e.comando;

function asked(entries) {
  const last = entries.filter((e) => e.stage === 'turno' && e.result === 'respuesta').pop() || {};
  return { models: [].concat(last.modelos || []), effort: last.effort, person: written(last) };
}

function boundedReview(entries) {
  const i = entries.map((e) => e.stage === 'review' && e.event === 'start').lastIndexOf(true);
  return i >= 0 && /acotada/.test(entries[i].detail || '') && !entries.slice(i + 1).some((e) => e.stage === 'review' && e.event === 'end');
}

const SOURCE = { archivo: 'de la preferencia de la persona', definicion: 'de su definición', fabrica: 'de la ronda acotada' };

function check(root, { type, model, effort }) {
  const def = definition(type);
  if (!def || (!model && !effort)) return null;
  const entries = root ? read(root) : [];
  const person = asked(entries);
  const prefs = preferences();
  const key = type.slice('arnes:'.length);
  // Lo que vale además de la definición: su entrada del archivo y, en una ronda acotada, la de esa ronda.
  const bounded = key === 'reviewer' && boundedReview(entries);
  const valid = [effective(key, prefs), ...(bounded ? [effective(BOUNDED, prefs)] : [])];
  const okModel = !model || alias(model) === alias(def.model) || person.models.includes(alias(model)) || valid.some((v) => v.model === alias(model));
  // El effort sin mayúsculas, como el model por su familia: "HIGH" es el high de la definición (2026-12-14).
  const eff = effort && String(effort).toLowerCase();
  const okEffort = !effort || eff === def.effort || person.effort === eff || valid.some((v) => v.effort === eff);
  // El valor que vale, para el motivo: el de la ronda acotada si está abierta, si no el del agente.
  const want = valid[valid.length - 1];
  const fields = [];
  const without = [];
  const withIt = [];
  const judge = (ok, k, got, vale, from, same) => {
    if (ok) return;
    fields.push(`${k} "${got}" (vale ${vale}, ${SOURCE[from]})`);
    if (same) without.push(k);
    else withIt.push(`${k} "${vale}"`);
  };
  judge(okModel, 'model', model, want.model, want.from.model, want.model === alias(def.model));
  judge(okEffort, 'effort', effort, want.effort, want.from.effort, want.effort === def.effort);
  if (!fields.length) return null;
  const fix = [without.length && `sin ${without.join(' ni ')}`, withIt.length && `con ${withIt.join(' y ')}`].filter(Boolean).join(' y ');
  return `arnes: ${type} va con el modelo y el effort que valen para la persona, y este lanzamiento trae ${fields.join(' y ')}. Relánzalo ${fix}. Solo la persona puede pedir otro: en su mensaje, o en ${posix(prefs.file)}.`;
}

// Lo que imprime preferencias: la ruta, y por agente lo que corre y de dónde sale. Frases cortas: lo lee
// la persona.
const ORIGIN = { archivo: 'tu archivo', definicion: 'su definición', fabrica: 'de fábrica' };
function show(prefs, state) {
  const out = [`archivo: ${posix(prefs.file)} · ${state}`];
  for (const key of KEYS) {
    const e = effective(key, prefs);
    out.push(`${key}: ${e.model} (${ORIGIN[e.from.model]}), esfuerzo ${e.effort} (${ORIGIN[e.from.effort]})`);
  }
  for (const w of prefs.warnings) out.push(`aviso: ${w.text}`);
  out.push(`valores: model ${MODELS.slice(0, -1).join(', ')} o ${MODELS[MODELS.length - 1]}; effort ${EFFORTS.slice(0, -1).join(', ')} o ${EFFORTS[EFFORTS.length - 1]}`);
  if (!prefs.exists) out.push('para crearlo con los valores de fábrica y editarlo a mano: preferencias --crear');
  return out.join('\n');
}

// Crea el archivo con lo de fábrica si no existe. Se escribe entero en un temporal y se enlaza con su
// nombre: el enlace falla si ya existe (nunca pisa uno, ni en una carrera) y no deja uno a medias, que
// después --crear no arreglaría (2026-12-14). Donde no hay enlaces duros, 'wx'.
// → 'creado' · 'existe' · el mensaje del error
function create(file) {
  const text = JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, factory(k)])), null, 2) + '\n';
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text);
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (e.code === 'EEXIST') return 'existe';
      fs.writeFileSync(file, text, { flag: 'wx' });
    }
    return 'creado';
  } catch (e) {
    return e.code === 'EEXIST' ? 'existe' : e.message;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// preferencias --fijar (2026-12-14): la persona lo pide en el chat («pon el dev en opus») y no edita JSON a
// mano. Vale solo si cada valor lo nombró ella en su último mensaje, escrito por ella (asked). Escribe esa
// entrada sobre lo que el archivo traía, en un temporal que renombra; uno que no es un objeto JSON no se
// toca, que perdería lo suyo. want: { model, effort } ya validados. → { code, text }
function fix(root, file, key, want) {
  const where = `en un mensaje, o editando ${posix(file)}`;
  const person = asked(root ? read(root) : []);
  if (!person.person) return { code: 1, text: `agentes: el último mensaje no lo escribió la persona en el chat, y el modelo y el esfuerzo de sus agentes los decide ella: ${where}.` };
  const missing = [want.model && !person.models.includes(want.model) && `model "${want.model}"`, want.effort && person.effort !== want.effort && `effort "${want.effort}"`].filter(Boolean);
  if (missing.length) return { code: 1, text: `agentes: la persona no nombró ${missing.join(' ni ')} en su último mensaje, y eso lo decide ella: ${where}.` };
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    if (e.code !== 'ENOENT') data = null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { code: 1, text: `agentes: ${posix(file)} no es un objeto JSON válido, y no lo toco: que la persona lo arregle a mano.` };
  const prev = data[key] && typeof data[key] === 'object' && !Array.isArray(data[key]) ? data[key] : {};
  data[key] = { ...prev, ...Object.fromEntries(Object.entries(want).filter(([, v]) => v)) };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    return { code: 1, text: `agentes: no pude escribir ${posix(file)}: ${e.message}` };
  }
  const e = effective(key, preferences(file));
  return { code: 0, text: `archivo: ${posix(file)} · ${key}: ${e.model} (${ORIGIN[e.from.model]}), esfuerzo ${e.effort} (${ORIGIN[e.from.effort]})` };
}

module.exports = { definition, check, alias, preferences, effective, launchFor, prefsAt, PREFS_WHY, FIJAR, MODELS, EFFORTS, KEYS };

if (require.main === module) {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { type: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string' }, crear: { type: 'boolean' }, fijar: { type: 'string' } } });
  } catch (e) {
    console.error(`agentes: ${e.message}`);
    process.exit(2);
  }
  const [mode, extra] = args.positionals;
  const usage = 'uso: agentes.js lanzamiento --type <arnes:x> [--model m] [--effort e] | preferencias [--crear | --fijar <agente> [--model m] [--effort e]]';
  if (mode === 'preferencias') {
    const v = args.values;
    const fijar = v.fijar !== undefined;
    if (extra || v.type || (v.crear && fijar) || (!fijar && (v.model || v.effort))) {
      console.error(usage);
      process.exit(2);
    }
    const file = prefsFile();
    if (fijar) {
      const want = { model: v.model && alias(v.model), effort: v.effort && v.effort.toLowerCase() };
      const bad = [
        !KEYS.includes(v.fijar) && `"${v.fijar}" no es un agente del arnés (${KEYS.join(', ')})`,
        !v.model && !v.effort && 'falta --model o --effort',
        v.model && !MODELS.includes(want.model) && `el modelo "${v.model}" no es ${MODELS.join(', ')}`,
        v.effort && !EFFORTS.includes(want.effort) && `el esfuerzo "${v.effort}" no es ${EFFORTS.join(', ')}`,
      ].filter(Boolean);
      if (bad.length) {
        console.error(`agentes: ${bad.join('; ')}\n${usage}`);
        process.exit(2);
      }
      const project = loadProject(process.cwd());
      const r = fix(project ? project.root : null, file, v.fijar, want);
      console.log(r.text);
      process.exit(r.code);
    }
    let state = fs.existsSync(file) ? 'existe' : 'no existe todavía: cada agente va con su definición';
    if (v.crear) {
      const r = create(file);
      if (r !== 'creado' && r !== 'existe') {
        console.log(`archivo: ${posix(file)} · no pude crearlo: ${r}`);
        process.exit(1);
      }
      state = r === 'creado' ? 'creado con los valores de fábrica; edítalo a mano' : 'ya existe; no lo toco';
    }
    console.log(show(preferences(file), state));
    process.exit(0);
  }
  if (mode !== 'lanzamiento' || extra || !args.values.type || args.values.crear || args.values.fijar !== undefined) {
    console.error(usage);
    process.exit(2);
  }
  const project = loadProject(process.cwd());
  const why = check(project && !project.errors.length ? project.root : null, args.values);
  if (why) console.log(why);
  process.exit(why ? 1 : 0);
}
