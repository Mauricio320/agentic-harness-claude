#!/usr/bin/env node
// UserPromptSubmit (docs/PLAN.md §6.2). Adjunta una línea de estado por workspace con código o
// riskPaths tocados: cuántos archivos tocados y de código, si la bandera de verificación está
// vigente, y qué riskPaths se tocaron. Si solo hay archivos que no son código, o no hay manifiesto,
// no dice nada. Esas líneas se dicen una vez por estado y por sesión (unsaid): las mismas no se
// repiten en cada mensaje. En una sesión que no es dueña del plan en curso (lib/sesiones.js) no adjunta esas líneas,
// que son de la otra: solo el aviso de planificar en su worktree. Nunca bloquea. Con un mensaje de la persona, y no con el aviso de un agente en
// segundo plano, deja la foto del turno (gate-flag writeTurn) que stop-gate compara para decidir
// si el turno cambió algo, y anota en la timeline que la persona respondió, con el sha256 del texto,
// de dónde se supo y si el texto trae marcas de tareas o de agentes (plan-state.js approve no acepta
// una respuesta con marcas). De dónde vino el prompt lo dice arnes-mod cuando está: deja en turn.json
// el origen de cada prompt con el hash de su texto antes de que corra este hook (verificado en
// 2.1.309, docs/PLAN.md §6.5), y es persona si el origen es composer, bridge o sdk. Sin un origen
// para ese texto, decide la expresión, que falla cerrado: una marca en cualquier parte del texto, y
// no solo al principio, basta para que no sea la persona;
// si escribió /arnes:plan --trivial, la nota lo dice, y es lo único que habilita el plan trivial;
// si escribió /arnes:ship --revisado <nombre>, la nota lleva ese nombre: es la revisión humana de una
// zona de riesgo que ship exige cuando la entrega va sin MR;
// si nombró un modelo (opus, sonnet, haiku) o un effort, la nota los lleva: es lo único que deja
// lanzar un agente del arnés con otro modelo o effort que los de su definición (lib/agentes.js).
// Sin plan en curso y sin código tocado, agrega una línea: un pedido de código empieza por el plan.
// No la agrega mientras init o setup están en curso (timeline prepOpen), ni al mensaje que los
// invoca: las respuestas a sus preguntas no son pedidos de código.
// Salida: JSON con hookSpecificOutput.additionalContext, o nada. Siempre exit 0.

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { run, context } = require('../lib/hook.js');
const { loadProject, harnessDir } = require('../lib/manifest.js');
const { matchAny } = require('../lib/glob.js');
const { touched, ahead } = require('../touched-files.js');
const { checkFlag, writeTurn, takeOrigin } = require('../gate-flag.js');
const { append, read, planState, prepOpen } = require('../lib/timeline.js');
const { planOwner, claudePid, remember, recall } = require('../lib/sesiones.js');
const { AJUSTE } = require('../lib/configuracion.js');
const { FIJAR } = require('../lib/agentes.js');

// El aviso con que un agente en segundo plano reabre el turno del hilo principal también pasa por
// UserPromptSubmit (verificado en la primera corrida real), como el mensaje de otra sesión y la
// entrega de un subagente: no son mensajes de la persona.
const MARKS = /<task-notification>|<agent-message\b|Another Claude session sent a message|\[Subagent hand-back\]/;
// Las procedencias de arnes-mod que son la persona: su Enter, Remote Control y el host de claude -p.
const PERSON = new Set(['composer', 'bridge', 'sdk']);
// /arnes:plan --trivial como lo escribió la persona, o como lo expande el CLI.
const TRIVIAL = /^\s*\/arnes:plan\s+--trivial\b|<command-name>\/arnes:plan<\/command-name>[\s\S]*?<command-args>[^<]*--trivial/;
// /arnes:init o /arnes:setup como los escribió la persona, o como los expande el CLI.
const PREP = /^\s*\/arnes:(init|setup)\b|<command-name>\/arnes:(init|setup)<\/command-name>/;
// /arnes:ship --revisado <nombre> como lo escribió la persona, o como lo expande el CLI.
const REVISADO = /^\s*\/arnes:ship\b[^\n]*?--revisado\s+([^\s<]+)|<command-name>\/arnes:ship<\/command-name>[\s\S]*?<command-args>[^<]*?--revisado\s+([^\s<]+)/;
// Un slash command, escrito o expandido por el CLI: es de la persona, pero no es una respuesta a lo que
// se le preguntó. Un «/arnes:ship» después del plan no lo aprueba.
const COMMAND = /^\s*\/[a-z][\w:-]*(\s|$)|<command-name>/i;
const PLAN_FIRST = 'arnes: si este mensaje pide cambiar código, la primera acción es cargar arnes:plan.';
// El plan en curso es de otra sesión viva (lib/sesiones.js): esta no escribe bajo él.
const OTHER_PLAN = 'arnes: el plan en curso en este checkout es de otra sesión de Claude que sigue abierta. Si este mensaje pide cambiar código, carga arnes:plan, que lo planifica en tu propio worktree; no escribas código bajo el plan de la otra.';
const MODELS = /\b(opus|sonnet|haiku|fable)\b/gi;
const EFFORT = /\b(?:effort|esfuerzo)\b\D{0,20}?\b(low|medium|high|xhigh|max|bajo|medio|alto|m[aá]ximo)\b/i;
const EFFORTS = { bajo: 'low', medio: 'medium', alto: 'high', maximo: 'max', máximo: 'max' };
// Cuántas sesiones recuerda avisos.json (el mismo tope del Stop, con dos claves por sesión).
const AVISOS_MAX = 40;
// La persona nombró un modelo o un esfuerzo en su mensaje (2026-12-14). El modelo no sabe que puede
// dejarlo fijo en el archivo de ella salvo que alguien se lo diga, y este es el único mensaje en que hace
// falta. Se dice una vez por sesión, como el resto del estado (unsaid).
const NAMED = `arnes: la persona nombró un modelo o un esfuerzo. Si es para un agente del arnés, pásalo al lanzarlo esta vez; si pide dejarlo fijo, corre ${FIJAR}.`;

// → { text, code }: la línea de estado del workspace, o null, y cuántos archivos de código tocó.
function state(project, ws) {
  const t = touched(ws, 'HEAD', project);
  if (t.error || !t.files.length) return { text: null, code: 0 };
  const code = t.files.filter((f) => matchAny(ws.codeGlobs, f) && fs.existsSync(path.join(ws.dir, f)));
  // También lo que la rama ya trae commiteado y no llegó a su destino (touched-files.js ahead).
  const risk = [...new Set([...t.files, ...ahead(ws, project)])].filter((f) => matchAny(ws.riskPaths, f));
  if (!code.length && !risk.length) return { text: null, code: 0 };
  const parts = [`${t.files.length} tocado(s), ${code.length} de código`];
  if (code.length) {
    const flag = checkFlag(project, ws);
    parts.push(flag.ok ? 'bandera vigente' : `bandera no vigente (${flag.reason || flag.error})`);
  }
  if (risk.length) parts.push(`riskPaths tocadas: ${risk.slice(0, 3).join(', ')}${risk.length > 3 ? ` y ${risk.length - 3} más` : ''} → REVISIÓN HUMANA OBLIGATORIA`);
  return { text: `arnes · ${ws.name}: ${parts.join(' · ')}`, code: code.length };
}

// → { person, origin, hash, marks }: si el texto es de la persona, según el origen que dejó arnes-mod
// para ese texto (todos tienen que ser de la persona) o, sin él, según la expresión.
function who(project, text) {
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  const marks = MARKS.test(text);
  const hits = takeOrigin(project, hash);
  if (hits) return { person: hits.every((o) => PERSON.has(o.kind)), origin: [...new Set(hits.map((o) => o.kind))].join('+'), hash, marks };
  return { person: !marks, origin: 'texto', hash, marks };
}

// Con el manifiesto inválido ninguna etapa corre. Desde la 0.9.0 (2026-12-14) eso es solo cuando no hay
// ninguna versión que sirva: uno que no parsea (marcas de un conflicto de git) se lee del último commit
// (lib/manifest.js read), el proyecto no queda inválido y aquí no se dice nada; SessionStart lo dice en
// una línea. Lo único que sigue en pie es arreglarlo: la respuesta
// de la persona se anota igual, para que su «sí» pueda aprobar la propuesta (ajuste.js), y el modelo
// se entera antes de chocar con cada script.
function invalid(project, input) {
  const text = String(input.prompt || '');
  const { person, origin, hash, marks } = who(project, text);
  if (person) {
    append(project.root, { event: 'note', stage: 'turno', result: 'respuesta', origen: origin, hash, marcas: marks || undefined, comando: COMMAND.test(text) || undefined, session: input.session_id || undefined });
  }
  const out = unsaid(project, input.session_id, [`arnes: la configuración del proyecto no es válida, y ninguna etapa corre hasta arreglarla:\n${project.errors.map((e) => `- ${e}`).join('\n')}\n${AJUSTE}`]);
  return out.length ? out.join('\n') : null;
}

// El proyecto de la sesión: el del directorio actual, o, si un cd del modelo lo dejó fuera de todo
// proyecto, el de la carpeta donde la sesión trabaja (lib/sesiones.js recall).
function sessionProject(input) {
  const cwd = path.resolve(input.cwd || process.cwd());
  const here = loadProject(cwd);
  if (here) {
    remember(input.session_id, cwd);
    return here;
  }
  const dir = recall(input.session_id);
  return dir ? loadProject(dir) : null;
}

function promptContext(input) {
  const project = sessionProject(input);
  if (!project) return null;
  if (project.errors.length) return invalid(project, input);
  const adoptable = project.workspaces.filter((ws) => ws.adoptable);
  const text = String(input.prompt || '');
  const { person, origin, hash, marks } = who(project, text);
  let named = false;
  // Solo un mensaje de la persona abre turno: la foto del árbol queda de ahí, y lo que escriban
  // después los agentes en segundo plano cuenta como cambio de ese turno cuando el Stop compara.
  if (person) {
    writeTurn(project, adoptable);
    // Cierra la espera que abrió la nota "cerrado" del Stop.
    const revisado = text.match(REVISADO);
    const modelos = [...new Set([...text.matchAll(MODELS)].map((m) => m[1].toLowerCase()))];
    const effort = (text.match(EFFORT) || [])[1];
    named = modelos.length > 0 || Boolean(effort);
    append(project.root, {
      event: 'note',
      stage: 'turno',
      result: 'respuesta',
      origen: origin,
      hash,
      marcas: marks || undefined,
      comando: COMMAND.test(text) || undefined,
      session: input.session_id || undefined,
      trivial: TRIVIAL.test(text) || undefined,
      revisado: revisado ? revisado[1] || revisado[2] : undefined,
      modelos: modelos.length ? modelos : undefined,
      effort: effort ? EFFORTS[effort.toLowerCase()] || effort.toLowerCase() : undefined,
    });
  }
  const other = planOwner(project, { session: input.session_id || null, pid: claudePid() });
  const rows = other ? [] : adoptable.map((ws) => state(project, ws));
  const status = rows.map((r) => r.text).filter(Boolean);
  const entries = read(project.root);
  const plan = planState(entries);
  // Con el plan entregado no se empuja a planificar: un retoque de lo entregado no lo necesita, y un
  // pedido nuevo lo pide el guard al escribir (plan-guard.js).
  if (person && origin === 'texto' && !rows.some((r) => r.code) && !plan.open && !plan.delivered && !prepOpen(entries) && !PREP.test(text)) status.unshift(PLAN_FIRST);
  else if (person && other) status.unshift(OTHER_PLAN);
  if (named) status.push(NAMED);
  const out = unsaid(project, input.session_id, status);
  return out.length ? out.join('\n') : null;
}

// El estado se dice una vez: las mismas líneas, en la misma sesión, callan hasta que cambien, como los
// avisos del Stop (el mismo avisos.json, con otra clave). Repetidas en cada mensaje fueron 272
// inyecciones en 327 mensajes de la persona, casi todas la misma línea de tocados y bandera, y el
// «carga arnes:plan» también en una pregunta suelta. Sin nada que decir se olvida lo último, para que
// el mismo estado vuelva a decirse si reaparece. → las líneas que toca decir
function unsaid(project, session, lines) {
  const file = path.join(harnessDir(project), 'avisos.json');
  const key = `${session || 'sin-sesion'}:contexto`;
  let seen = {};
  try {
    seen = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    /* sin avisos anteriores */
  }
  const hash = lines.length ? crypto.createHash('sha256').update(lines.join('\n')).digest('hex') : null;
  if (hash !== null && seen[key] === hash) return [];
  delete seen[key];
  if (hash) seen[key] = hash;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(seen).slice(-AVISOS_MAX)), null, 2) + '\n');
  } catch {
    /* sin poder anotarlo, se repite: nunca frena el mensaje */
  }
  return [...lines];
}

module.exports = { promptContext };

if (require.main === module) {
  run('prompt-context', (input) => context('UserPromptSubmit', promptContext(input)));
}
