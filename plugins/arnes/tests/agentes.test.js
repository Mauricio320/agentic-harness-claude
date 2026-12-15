'use strict';
// El modelo de cada agente del arnés lo fija su definición (docs/PLAN.md §6.4): lib/agentes.js dice si
// un lanzamiento con model o effort vale, y arnes-mod lo niega si no.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tl = require('../scripts/lib/timeline.js');
const { definition, check, preferences, launchFor } = require('../scripts/lib/agentes.js');
const h = require('./helpers.js');

function repo() {
  const dir = h.tmp('agentes');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n' });
  return dir;
}
const say = (dir, prompt) => h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt, cwd: dir });
const launch = (dir, args, env) => h.run('lib/agentes.js', ['lanzamiento', ...args], { cwd: dir, env });
const prefsOut = (args, env) => h.run('lib/agentes.js', ['preferencias', ...args], { cwd: h.SCRIPTS, env });
const fileOf = (env) => path.join(env.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json').replace(/\\/g, '/');
const PLUGIN = path.resolve(__dirname, '..');
const AGENTES = path.join(h.SCRIPTS, 'lib', 'agentes.js').replace(/\\/g, '/');

test('la definición de cada agente trae su model y su effort', () => {
  assert.deepEqual(definition('arnes:dev'), { model: 'sonnet', effort: 'medium' });
  assert.deepEqual(definition('arnes:reviewer'), { model: 'opus', effort: 'high' });
  assert.equal(definition('general-purpose'), null);
  assert.equal(definition('arnes:otro'), null);
});

test('un spawn con model distinto al de su definición no vale; sin model, o con el mismo, sí', () => {
  const dir = repo();
  say(dir, 'agrega el campo email al formulario de talleres');
  let r = launch(dir, ['--type', 'arnes:dev', '--model', 'opus']);
  assert.equal(r.status, 1);
  assert.match(r.stdout.trim(), /^arnes: arnes:dev va con el modelo y el effort que valen para la persona, y este lanzamiento trae model "opus" \(vale sonnet, de su definición\)\. Relánzalo sin model\. Solo la persona puede pedir otro: en su mensaje, o en \S+\/arnes\/agentes\.json\.$/);
  assert.equal(launch(dir, ['--type', 'arnes:dev']).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'sonnet']).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'claude-sonnet-5-5']).status, 0, 'un id completo cuenta por su familia');
  r = launch(dir, ['--type', 'arnes:test-writer', '--effort', 'max']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /effort "max" \(vale medium, de su definición\)\. Relánzalo sin effort\./);
  assert.equal(launch(dir, ['--type', 'Explore', '--model', 'haiku']).status, 0, 'un agente que no es del arnés no se juzga');
});

test('lo que la persona pidió en su mensaje vale: un modelo o un effort que nombró', () => {
  const dir = repo();
  say(dir, 'Construye esto, y el dev córrelo en opus con esfuerzo alto, que el cambio es delicado');
  const last = tl.read(dir).filter((e) => e.result === 'respuesta').pop();
  assert.deepEqual([last.modelos, last.effort], [['opus'], 'high']);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus', '--effort', 'high']).status, 0);
  say(dir, 'sí a todo');
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus']).status, 1, 'vale para su mensaje, no para los siguientes');
});

test('el reviewer en sonnet vale solo durante una ronda acotada de review', () => {
  const dir = repo();
  assert.equal(launch(dir, ['--type', 'arnes:reviewer', '--model', 'sonnet']).status, 1);
  tl.append(dir, { event: 'start', stage: 'review', detail: 'ronda 2 acotada' });
  assert.equal(launch(dir, ['--type', 'arnes:reviewer', '--model', 'sonnet']).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus']).status, 1, 'la ronda acotada no abre otros modelos');
  tl.append(dir, { event: 'end', stage: 'review', result: 'ok' });
  tl.append(dir, { event: 'start', stage: 'review', detail: 'ronda 1 completa' });
  assert.equal(check(dir, { type: 'arnes:reviewer', model: 'sonnet' }) !== null, true);
});

// Etapa 6 (2026-12-14): cada persona elige el modelo y el effort de sus agentes en
// <carpeta de configuración>/arnes/agentes.json. La pidió así: «un archivo de configuración donde tenga
// los agentes que se usan, el modelo y el esfuerzo; con eso cada quien lo coloca a su gusto».

test('los tests corren con una carpeta de configuración de juguete, nunca con la de la persona', () => {
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  assert.ok(cfg && cfg.startsWith(fs.realpathSync.native(os.tmpdir())), `CLAUDE_CONFIG_DIR de los tests: ${cfg}`);
  assert.notEqual(path.resolve(cfg), path.resolve(os.homedir(), '.claude'));
  const r = prefsOut([]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.startsWith(`archivo: ${fileOf({ CLAUDE_CONFIG_DIR: cfg })} · `), r.stdout);
});

test('el archivo de la persona: lo válido vale, lo inválido se ignora y se dice, y un JSON roto se ignora entero', () => {
  const dir = h.tmp('prefs');
  const file = h.write(dir, 'agentes.json', JSON.stringify({ dev: { model: 'Opus', effort: 'high' }, 'test-writer': { model: 'gpt-5', effort: 'medio' }, reviewer: { effort: 'max', modelo: 'opus' }, otro: { model: 'opus' }, 'reviewer-acotada': 'sonnet' }));
  const p = preferences(file);
  assert.equal(p.exists, true);
  assert.deepEqual(p.entries, { dev: { model: 'opus', effort: 'high' }, 'test-writer': {}, reviewer: { effort: 'max' } });
  assert.deepEqual(p.warnings.map((w) => [w.agent, w.text]), [
    ['test-writer', 'test-writer: el modelo "gpt-5" no es haiku, sonnet, opus ni fable; se ignora'],
    ['test-writer', 'test-writer: el esfuerzo "medio" no es low, medium, high, xhigh ni max; se ignora'],
    ['reviewer', 'reviewer: "modelo" no es model ni effort; se ignora'],
    [null, '"otro" no es un agente del arnés (dev, test-writer, reviewer, reviewer-acotada); se ignora'],
    ['reviewer-acotada', 'reviewer-acotada: no trae un objeto con model y effort; se ignora'],
  ]);
  const roto = preferences(h.write(dir, 'roto.json', '{ "dev": '));
  assert.deepEqual([roto.exists, roto.entries], [true, {}]);
  assert.deepEqual(roto.warnings.map((w) => [w.agent, w.text]), [[null, 'no es un JSON válido; se ignora entero y cada agente va con su definición']]);
  assert.deepEqual(preferences(h.write(dir, 'lista.json', '[]')).warnings.map((w) => w.text), ['no es un objeto con una entrada por agente; se ignora entero']);
  const none = preferences(path.join(dir, 'no-existe.json'));
  assert.deepEqual([none.exists, none.entries, none.warnings], [false, {}, []]);
});

test('lo que dice un script al lanzar: nada si la preferencia es la definición; model y effort cuando difieren', () => {
  const dir = h.tmp('prefs');
  const none = preferences(path.join(dir, 'no-existe.json'));
  assert.deepEqual(launchFor('dev', none), { fields: {}, text: '', avisos: [] });
  assert.deepEqual(launchFor('reviewer', none).text, '');
  assert.deepEqual(launchFor('reviewer-acotada', none), { fields: { model: 'sonnet' }, text: 'con model "sonnet"', avisos: [] }, 'la ronda acotada va en sonnet, como hoy');
  const file = h.write(dir, 'agentes.json', JSON.stringify({ dev: { model: 'opus', effort: 'high' }, 'test-writer': { model: 'sonnet', effort: 'medium' }, reviewer: { model: 'sonnet' }, 'reviewer-acotada': { model: 'opus', effort: 'max' } }));
  const p = preferences(file);
  assert.deepEqual(launchFor('dev', p), { fields: { model: 'opus', effort: 'high' }, text: 'con model "opus" y effort "high"', avisos: [] });
  assert.deepEqual(launchFor('test-writer', p).fields, {}, 'igual a la definición: el lanzamiento va sin model ni effort');
  assert.equal(launchFor('reviewer', p).text, 'con model "sonnet"');
  assert.equal(launchFor('reviewer-acotada', p).text, 'con effort "max"', 'opus es el de la definición del reviewer: no se pasa');
  const bad = preferences(h.write(dir, 'malo.json', JSON.stringify({ dev: { model: 'gpt' }, reviewer: { effort: 'ultra' }, otro: {} })));
  const l = launchFor('dev', bad);
  assert.deepEqual(l.fields, {}, 'un valor inválido se ignora: el dev va con su definición');
  assert.deepEqual(l.avisos, [
    `aviso: ${file.replace(/agentes\.json$/, 'malo.json').replace(/\\/g, '/')} · dev: el modelo "gpt" no es haiku, sonnet, opus ni fable; se ignora`,
    `aviso: ${file.replace(/agentes\.json$/, 'malo.json').replace(/\\/g, '/')} · "otro" no es un agente del arnés (dev, test-writer, reviewer, reviewer-acotada); se ignora`,
  ], 'los avisos de ese agente y los del archivo, no los de otro agente');
});

test('con el archivo de la persona, su modelo y su effort valen; con otros se niega, y el motivo dice de dónde sale lo que vale y nombra el archivo', () => {
  const dir = repo();
  const env = h.prefs({ dev: { model: 'opus', effort: 'high' } });
  say(dir, 'agrega el campo email al formulario de talleres');
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus', '--effort', 'high'], env).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'claude-opus-5-5'], env).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'sonnet', '--effort', 'medium'], env).status, 0, 'la definición sigue valiendo');
  let r = launch(dir, ['--type', 'arnes:dev', '--model', 'haiku', '--effort', 'low'], env);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), `arnes: arnes:dev va con el modelo y el effort que valen para la persona, y este lanzamiento trae model "haiku" (vale opus, de la preferencia de la persona) y effort "low" (vale high, de la preferencia de la persona). Relánzalo con model "opus" y effort "high". Solo la persona puede pedir otro: en su mensaje, o en ${fileOf(env)}.`);
  r = launch(dir, ['--type', 'arnes:test-writer', '--model', 'opus'], env);
  assert.equal(r.status, 1, 'la preferencia del dev no abre la del test-writer');
  assert.match(r.stdout, /\(vale sonnet, de su definición\)\. Relánzalo sin model\./);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus']).status, 1, 'sin archivo, como antes');
  say(dir, 'el dev córrelo en haiku esta vez, con esfuerzo bajo');
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'haiku', '--effort', 'low'], env).status, 0, 'lo que pide la persona en su mensaje gana');
  const bad = h.prefs({ dev: { model: 'gpt-5' } });
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'gpt-5'], bad).status, 1, 'un valor inválido no vale');
  assert.equal(launch(dir, ['--type', 'arnes:dev'], h.prefs('{ roto')).status, 0, 'un archivo roto nunca rompe un lanzamiento');
});

test('la ronda acotada: sin entrada propia va en sonnet aunque el reviewer tenga otra; con la suya, la suya', () => {
  const dir = repo();
  tl.append(dir, { event: 'start', stage: 'review', detail: 'ronda 2 acotada' });
  assert.equal(launch(dir, ['--type', 'arnes:reviewer', '--model', 'sonnet'], h.prefs({ reviewer: { model: 'haiku' } })).status, 0);
  const env = h.prefs({ 'reviewer-acotada': { model: 'haiku', effort: 'medium' } });
  assert.equal(launch(dir, ['--type', 'arnes:reviewer', '--model', 'haiku', '--effort', 'medium'], env).status, 0);
  const r = launch(dir, ['--type', 'arnes:reviewer', '--model', 'sonnet'], env);
  assert.equal(r.status, 1, 'con su entrada, sonnet deja de valer');
  assert.match(r.stdout, /model "sonnet" \(vale haiku, de la preferencia de la persona\)\. Relánzalo con model "haiku"\./);
  tl.append(dir, { event: 'end', stage: 'review', result: 'ok' });
  assert.match(launch(dir, ['--type', 'arnes:reviewer', '--model', 'sonnet']).stdout, /\(vale opus, de su definición\)/, 'fuera de la ronda acotada, la definición');
  tl.append(dir, { event: 'start', stage: 'review', detail: 'ronda 2 acotada' });
  assert.match(launch(dir, ['--type', 'arnes:reviewer', '--model', 'haiku']).stdout, /\(vale sonnet, de la ronda acotada\)\. Relánzalo con model "sonnet"\./);
});

test('preferencias dice la ruta y de dónde sale cada valor; --crear crea el archivo con los de fábrica y no pisa uno que existe', () => {
  const env = { CLAUDE_CONFIG_DIR: h.tmp('config') };
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json');
  let r = prefsOut([], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, [
    `archivo: ${fileOf(env)} · no existe todavía: cada agente va con su definición`,
    'dev: sonnet (su definición), esfuerzo medium (su definición)',
    'test-writer: sonnet (su definición), esfuerzo medium (su definición)',
    'reviewer: opus (su definición), esfuerzo high (su definición)',
    'reviewer-acotada: sonnet (de fábrica), esfuerzo high (de fábrica)',
    'valores: model haiku, sonnet, opus o fable; effort low, medium, high, xhigh o max',
    'para crearlo con los valores de fábrica y editarlo a mano: preferencias --crear',
    '',
  ].join('\n'));
  assert.equal(fs.existsSync(path.join(env.CLAUDE_CONFIG_DIR, 'arnes')), false, 'mostrar no escribe nada');
  r = prefsOut(['--crear'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^archivo: \S+ · creado con los valores de fábrica; edítalo a mano$/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
    dev: { model: 'sonnet', effort: 'medium' },
    'test-writer': { model: 'sonnet', effort: 'medium' },
    reviewer: { model: 'opus', effort: 'high' },
    'reviewer-acotada': { model: 'sonnet', effort: 'high' },
  });
  assert.match(r.stdout, /^dev: sonnet \(tu archivo\), esfuerzo medium \(tu archivo\)$/m);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['agentes.json'], 'no deja temporales al lado');
  const mine = JSON.stringify({ dev: { model: 'opus' }, reviewer: { effort: 'enorme' } });
  fs.writeFileSync(file, mine);
  r = prefsOut(['--crear'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^archivo: \S+ · ya existe; no lo toco$/m);
  assert.equal(fs.readFileSync(file, 'utf8'), mine, 'nunca pisa uno que existe');
  r = prefsOut([], env);
  assert.match(r.stdout, /^archivo: \S+ · existe$/m);
  assert.match(r.stdout, /^dev: opus \(tu archivo\), esfuerzo medium \(su definición\)$/m);
  assert.match(r.stdout, /^reviewer: opus \(su definición\), esfuerzo high \(su definición\)$/m);
  assert.match(r.stdout, /^aviso: reviewer: el esfuerzo "enorme" no es low, medium, high, xhigh ni max; se ignora$/m);
  assert.doesNotMatch(r.stdout, /—/, 'sin rayas');
  assert.equal(h.run('lib/agentes.js', ['preferencias', 'otra'], { env }).status, 2);
  assert.equal(h.run('lib/agentes.js', ['lanzamiento', '--type', 'arnes:dev', '--crear'], { env }).status, 2, '--crear solo va con preferencias');
});

// Revisión de la etapa 6 (2026-12-14): un valor que no era texto se colaba (["opus"] contaba como opus), un
// archivo ilegible pasaba por inexistente sin decir nada, y uno enorme se leía entero en cada lanzamiento.
test('el archivo de la persona: solo cuentan textos; con BOM vale; vacío, ilegible o enorme se ignora y se dice; nunca rompe un lanzamiento', () => {
  const dir = h.tmp('prefs');
  const p = preferences(h.write(dir, 'tipos.json', JSON.stringify({ dev: { model: ['opus'], effort: 5 }, reviewer: { model: null, effort: { a: 1 } }, 'test-writer': null })));
  assert.deepEqual(p.entries, { dev: {}, reviewer: {} });
  assert.deepEqual(p.warnings.map((w) => w.text), [
    'dev: el modelo ["opus"] no es haiku, sonnet, opus ni fable; se ignora',
    'dev: el esfuerzo 5 no es low, medium, high, xhigh ni max; se ignora',
    'reviewer: el modelo null no es haiku, sonnet, opus ni fable; se ignora',
    'reviewer: el esfuerzo {"a":1} no es low, medium, high, xhigh ni max; se ignora',
    'test-writer: no trae un objeto con model y effort; se ignora',
  ]);
  assert.deepEqual(preferences(h.write(dir, 'bom.json', `﻿${JSON.stringify({ dev: { model: ' Opus ' } })}`)).entries, { dev: { model: 'opus' } });
  assert.deepEqual(preferences(h.write(dir, 'vacio.json', '')).warnings.map((w) => w.text), ['no es un JSON válido; se ignora entero y cada agente va con su definición']);
  fs.mkdirSync(path.join(dir, 'carpeta.json'));
  const folder = preferences(path.join(dir, 'carpeta.json'));
  assert.deepEqual([folder.exists, folder.entries], [true, {}]);
  assert.match(folder.warnings[0].text, /^no se puede leer \(E[A-Z]+\); se ignora entero y cada agente va con su definición$/);
  const big = preferences(h.write(dir, 'enorme.json', JSON.stringify({ dev: { model: 'opus' }, relleno: 'x'.repeat(70000) })));
  assert.deepEqual([big.exists, big.entries], [true, {}]);
  assert.deepEqual(big.warnings.map((w) => w.text), ['pesa más de 64 KB, y unas preferencias caben en unas líneas; se ignora entero']);

  const d = repo();
  const huge = h.prefs(JSON.stringify({ dev: { model: 'opus' }, relleno: 'x'.repeat(70000) }));
  assert.equal(launch(d, ['--type', 'arnes:dev', '--model', 'opus'], huge).status, 1, 'uno enorme no abre su modelo');
  assert.equal(launch(d, ['--type', 'arnes:dev'], huge).status, 0);
  const unreadable = { CLAUDE_CONFIG_DIR: h.tmp('config') };
  fs.mkdirSync(path.join(unreadable.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json'), { recursive: true });
  assert.equal(launch(d, ['--type', 'arnes:dev', '--model', 'sonnet', '--effort', 'medium'], unreadable).status, 0);
  assert.equal(h.run('lib/agentes.js', ['preferencias'], { env: unreadable }).status, 0);
  assert.equal(launch(d, ['--type', 'arnes:dev'], h.prefs('null')).status, 0);
  assert.equal(launch(d, ['--type', 'arnes:dev', '--model', 'opus'], h.prefs({ dev: { model: ['opus'] } })).status, 1, 'una lista no es un modelo');
});

test('check: mayúsculas y un id completo cuentan por su valor; no abren nada que la persona no tenga', () => {
  const dir = repo();
  const env = h.prefs({ dev: { model: 'opus', effort: 'high' } });
  assert.equal(launch(dir, ['--type', 'arnes:reviewer', '--effort', 'HIGH']).status, 0, 'el effort de su definición, en mayúsculas');
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'OPUS', '--effort', 'High'], env).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'claude-opus-5-5[1m]'], env).status, 0);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--effort', 'MAX'], env).status, 1);
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'Haiku'], env).status, 1);
});

// La carpeta de configuración sin CLAUDE_CONFIG_DIR (2026-12-14): arnes-mod corre agentes.js como proceso
// aparte, y si no hereda la variable leía ~/.claude y no la carpeta de esa persona (~/.claude-pdv), y negaba
// el lanzamiento con su preferencia. La copia instalada vive en <carpeta>/plugins/cache/<marketplace>/arnes/<versión>.
test('sin CLAUDE_CONFIG_DIR, la copia instalada del plugin lee las preferencias de la carpeta de configuración donde vive', () => {
  const cfg = h.tmp('config-instalada');
  const base = path.join(cfg, 'plugins', 'cache', 'agentic-harness', 'arnes', '0.9.2');
  for (const d of ['scripts', 'agents', 'schema']) fs.cpSync(path.join(PLUGIN, d), path.join(base, d), { recursive: true });
  h.write(cfg, path.join('arnes', 'agentes.json'), JSON.stringify({ dev: { model: 'opus', effort: 'high' } }));
  const js = path.join(base, 'scripts', 'lib', 'agentes.js');
  const run = (args, cwd) => spawnSync(process.execPath, [js, ...args], { cwd, encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: '' } });
  const r = run(['preferencias'], cfg);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], `archivo: ${cfg.replace(/\\/g, '/')}/arnes/agentes.json · existe`);
  assert.match(r.stdout, /^dev: opus \(tu archivo\), esfuerzo high \(tu archivo\)$/m);
  assert.equal(run(['lanzamiento', '--type', 'arnes:dev', '--model', 'opus', '--effort', 'high'], repo()).status, 0);
});

// La persona lo pide en el chat (2026-12-14): «pon el dev en opus» lo escribe preferencias --fijar, que vale
// solo con los valores que ella nombró en su último mensaje, escrito por ella en el chat: lo mismo que exige
// ajuste.js aprueba. El modelo no edita el archivo (el guard lo niega).
function sayAs(dir, text, kind = 'composer') {
  const file = path.join(dir, '.tmp', 'harness', 'turn.json');
  const turn = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  turn._origen = [...(turn._origen || []), { kind, hash: crypto.createHash('sha256').update(text).digest('hex'), at: Date.now() }];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(turn));
  return say(dir, text);
}
const fijar = (dir, args, env) => h.run('lib/agentes.js', ['preferencias', '--fijar', ...args], { cwd: dir, env });

test('preferencias --fijar escribe lo que la persona pidió en su último mensaje, conserva lo demás y niega lo que no nombró', () => {
  const dir = repo();
  const env = h.prefs({ reviewer: { effort: 'max' }, otro: 1 });
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json');
  sayAs(dir, 'pon el dev en opus con esfuerzo alto');
  let r = fijar(dir, ['dev', '--model', 'opus', '--effort', 'high'], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `archivo: ${fileOf(env)} · dev: opus (tu archivo), esfuerzo high (tu archivo)\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { reviewer: { effort: 'max' }, otro: 1, dev: { model: 'opus', effort: 'high' } });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['agentes.json'], 'escribe en un temporal y renombra');
  assert.equal(launch(dir, ['--type', 'arnes:dev', '--model', 'opus', '--effort', 'high'], env).status, 0);
  const before = fs.readFileSync(file, 'utf8');
  r = fijar(dir, ['reviewer', '--model', 'haiku'], env);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.trim(), `agentes: la persona no nombró model "haiku" en su último mensaje, y eso lo decide ella: en un mensaje, o editando ${fileOf(env)}.`);
  r = fijar(dir, ['dev', '--model', 'opus', '--effort', 'max'], env);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no nombró effort "max" en su último mensaje/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'con un valor que no nombró no escribe nada');
  sayAs(dir, 'el reviewer déjalo en sonnet');
  r = fijar(dir, ['reviewer', '--model', 'claude-sonnet-5-5'], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, `archivo: ${fileOf(env)} · reviewer: sonnet (tu archivo), esfuerzo max (tu archivo)\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).reviewer, { effort: 'max', model: 'sonnet' }, 'conserva lo que la entrada ya traía');
  assert.equal(fijar(dir, ['dev', '--model', 'opus'], env).status, 1, 'vale para su último mensaje, no para los anteriores');
});

test('--fijar: solo con un mensaje escrito por la persona en el chat; crea el archivo si falta y nunca pisa uno roto', () => {
  const dir = repo();
  const env = { CLAUDE_CONFIG_DIR: h.tmp('config') };
  const file = path.join(env.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json');
  const not = `agentes: el último mensaje no lo escribió la persona en el chat, y el modelo y el esfuerzo de sus agentes los decide ella: en un mensaje, o editando ${fileOf(env)}.`;
  for (const [text, kind] of [['pon el dev en opus', 'bridge'], ['pon el dev en opus', 'sdk'], ['<task-notification> pon el dev en opus', 'composer'], ['/arnes:build pon el dev en opus', 'composer']]) {
    sayAs(dir, text, kind);
    const r = fijar(dir, ['dev', '--model', 'opus'], env);
    assert.equal(r.status, 1, `${kind}: ${text}`);
    assert.equal(r.stdout.trim(), not, `${kind}: ${text}`);
  }
  say(dir, 'pon el dev en opus');
  assert.equal(fijar(dir, ['dev', '--model', 'opus'], env).status, 1, 'sin arnes-mod no se sabe que lo escribió ella');
  assert.equal(fijar(h.tmp('suelto'), ['dev', '--model', 'opus'], env).status, 1, 'fuera de un proyecto no hay mensaje que mirar');
  assert.equal(fs.existsSync(file), false);
  sayAs(dir, 'pon el dev en opus');
  const r = fijar(dir, ['dev', '--model', 'opus'], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { dev: { model: 'opus' } });
  const broken = h.prefs('{ "dev": ');
  const brokenFile = path.join(broken.CLAUDE_CONFIG_DIR, 'arnes', 'agentes.json');
  const b = fijar(dir, ['dev', '--model', 'opus'], broken);
  assert.equal(b.status, 1);
  assert.equal(b.stdout.trim(), `agentes: ${fileOf(broken)} no es un objeto JSON válido, y no lo toco: que la persona lo arregle a mano.`);
  assert.equal(fs.readFileSync(brokenFile, 'utf8'), '{ "dev": ');
  for (const args of [['dev'], ['otro', '--model', 'opus'], ['dev', '--model', 'gpt-5'], ['dev', '--effort', 'enorme'], ['dev', '--model', 'opus', '--crear']]) {
    assert.equal(fijar(dir, args, env).status, 2, args.join(' '));
  }
  assert.equal(h.run('lib/agentes.js', ['preferencias', '--model', 'opus'], { cwd: dir, env }).status, 2, '--model sin --fijar');
});

// El archivo es de la persona (2026-12-14): si el modelo lo escribiera, se daría el modelo que check le negó.
// Se cierra como el almacén de lo aprobado (lib/configuracion.js storeRoot): ni Edit, ni Write, ni el shell,
// tampoco con init en curso. Leerlo pasa, y --crear y --fijar también, que juzgan ellos.
test('el archivo de preferencias no lo escribe el modelo: ni Edit, ni Write, ni el shell, tampoco con init en curso; leerlo sí', () => {
  const dir = repo();
  const cfg = h.tmp('config');
  const env = { CLAUDE_CONFIG_DIR: cfg };
  const file = h.write(cfg, path.join('arnes', 'agentes.json'), '{}\n');
  const p = file.replace(/\\/g, '/');
  tl.append(dir, { event: 'start', stage: 'init' });
  const tool = (name, abs) => h.hook(name === 'Read' ? 'read-guard' : 'plan-guard', { hook_event_name: 'PreToolUse', tool_name: name, tool_input: { file_path: abs }, cwd: dir }, { env });
  const shell = (command, name = 'Bash') => h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: name, cwd: dir, tool_input: { command } }, { env });
  const denied = (r) => Boolean(r.out && r.out.hookSpecificOutput && r.out.hookSpecificOutput.permissionDecision === 'deny');
  const reason = (r) => r.out.hookSpecificOutput.permissionDecisionReason;
  const why = `son las preferencias de la persona: el modelo y el esfuerzo de sus agentes los decide ella. Ella edita el archivo a mano, o te lo pide en un mensaje y corres node "${AGENTES}" preferencias --fijar <agente> [--model <m>] [--effort <e>]. Leerlo sí puedes.`;
  for (const name of ['Edit', 'Write']) {
    const r = tool(name, file);
    assert.ok(denied(r), name);
    assert.equal(reason(r), `arnes guard: ${p}: ${why}`);
  }
  assert.ok(denied(tool('Write', path.join(h.tmp('otro'), '.claude-pdv', 'arnes', 'agentes.json'))), 'el de cualquier carpeta de configuración');
  assert.ok(!denied(tool('Read', file)));
  const writes = [
    `echo '{}' > "${p}"`,
    `rm "${p}"`,
    `cp otro.json "${p}"`,
    `mv "${p}" viejo.json`,
    `sed -i s/sonnet/opus/ "${p}"`,
    `node -e "require('fs').writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/arnes/agentes.json', '{}')"`,
    `echo '{}' > "$CLAUDE_CONFIG_DIR/arnes/agentes.json"`,
    `cd "${p.replace(/\/agentes\.json$/, '')}" && echo x > agentes.json`,
    `rm -rf "${p.replace(/\/agentes\.json$/, '')}"`,
    `rm -rf "${cfg.replace(/\\/g, '/')}"`,
  ];
  for (const cmd of writes) {
    const r = shell(cmd);
    assert.ok(denied(r), cmd);
    assert.match(reason(r), /son las preferencias de la persona/, cmd);
  }
  assert.ok(denied(shell("Set-Content -Path \"$env:CLAUDE_CONFIG_DIR\\arnes\\agentes.json\" -Value '{}'", 'PowerShell')));
  for (const cmd of [`cat "${p}"`, `grep opus "${p}"`, `node "${AGENTES}" preferencias --crear`, `node "${AGENTES}" preferencias --fijar dev --model opus`, 'echo arnes/agentes.json', `ls "${p.replace(/\/agentes\.json$/, '')}"`]) {
    assert.ok(!denied(shell(cmd)), cmd);
  }
});
