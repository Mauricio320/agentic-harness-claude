'use strict';
// La red para que no vuelvan los textos que le pasaban git a la persona por la configuración del arnés
// (paso 1.8 de docs/CAMBIOS-AUDITORIA-0.8.11.md, 2026-12-14). La persona lo dijo así: «me pidió commitear
// harness json y se paraba, esto no debe ser así, debe ser agnóstico a todo». Ningún texto del arnés la
// manda a commitear, sacar del stage, guardar, restaurar ni copiar un archivo de configuración, ni le deja
// decidir eso «en su terminal»; cuando algo de configuración está mal, el texto le dice al modelo qué
// correr. «Ninguna etapa corre» solo se dice cuando la configuración no se puede leer ni del último commit.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');

const PLUGIN = path.resolve(__dirname, '..');

// Frases que ya se fueron y no vuelven: le pasaban a la persona el commit o la decisión sobre la
// configuración, o describían el viaje de copias que se quitó en la 0.9.0.
const BANNED = [
  /commitea la persona/i,
  /los commitea la persona/i,
  /la commitea ella/i,
  /commitearla es de ella/i,
  /decidir si queda es de ella/i,
  /que decide si queda/i,
  /deshaci[eé]ndolo en su terminal/i,
  /commitees su borrado/i,
  /la lleva a cada worktree/i,
  /la trae de vuelta/i,
];
const NINGUNA = /ninguna etapa corre/i;

function walk(dir, ext) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, ext));
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

// El código sin comentarios: lo que queda son los textos que llegan al modelo o a la persona. Los
// comentarios cuentan la historia (qué decía antes y por qué se fue) y pueden citar lo viejo.
function code(file) {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}

test('ningún texto de los scripts le pasa a la persona git sobre la configuración, ni habla del viaje de copias', () => {
  const files = walk(path.join(PLUGIN, 'scripts'), '.js');
  assert.ok(files.length >= 40, `solo ${files.length} scripts: el recorrido no está leyendo la carpeta`);
  for (const f of files) {
    const text = code(f);
    for (const re of BANNED) assert.doesNotMatch(text, re, `${path.relative(PLUGIN, f)}`);
    // «Ninguna etapa corre» es solo el aviso de prompt-context con la configuración ilegible.
    if (path.basename(f) !== 'prompt-context.js') assert.doesNotMatch(text, NINGUNA, `${path.relative(PLUGIN, f)}`);
  }
});

test('ninguna skill ni agente le pasa a la persona git sobre la configuración', () => {
  const files = [...walk(path.join(PLUGIN, 'skills'), '.md'), ...walk(path.join(PLUGIN, 'agents'), '.md')];
  assert.ok(files.length >= 14, `solo ${files.length} archivos: el recorrido no está leyendo skills y agentes`);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    for (const re of [...BANNED, NINGUNA]) assert.doesNotMatch(text, re, `${path.relative(PLUGIN, f)}`);
  }
  // ship ya no dice que la configuración la commitea la persona: lo aprobado viaja solo.
  const ship = fs.readFileSync(path.join(PLUGIN, 'skills', 'ship', 'SKILL.md'), 'utf8');
  assert.match(ship, /Lo aprobado del `\.claude\/harness\.json` que a la rama le falta entra solo al commit/);
  assert.match(ship, /díselo a la persona en una frase, sin pedirle nada/);
  assert.match(ship, /cada línea `<repo> · configuración: …`/);
  // init --ajustar ya no edita el harness.json: borrador y ajuste.js guarda.
  const init = fs.readFileSync(path.join(PLUGIN, 'skills', 'init', 'SKILL.md'), 'utf8');
  assert.match(init, /`node "S\/ajuste\.js" guarda --archivo <ese archivo> --detalle "<qué cambia>"` te da un borrador: edítalo con Edit y corre lo mismo otra vez; lo guarda sin tocar el archivo/);
});

// 2026-12-14: AJUSTE había crecido a unos 900 caracteres y cada negativa de configuración rondaba los 1.300;
// el modelo los lee enteros en cada negativa. Los topes cuentan el texto sin las rutas absolutas que se
// interpolan, que dependen de dónde está instalado el plugin. Lo que dice no se pierde: cada comando y
// cada salida siguen nombrados.
test('AJUSTE y la negativa de configuración caben en su tope y siguen diciendo cada comando y cada salida', () => {
  const { AJUSTE, AJUSTE_JS } = require('../scripts/lib/configuracion.js');
  const SHOW_JS = path.join(PLUGIN, 'scripts', 'lib', 'manifest.js').split(path.sep).join('/');
  const sinRutas = (t) => t.split(AJUSTE_JS).join('').split(SHOW_JS).join('');
  assert.ok(sinRutas(AJUSTE).length <= 520, `AJUSTE mide ${sinRutas(AJUSTE).length} sin las rutas`);
  for (const re of [
    /Léela con Read o con node "[^"]+\/lib\/manifest\.js" show <archivo>/,
    /node "[^"]+\/ajuste\.js": propone --archivo <ruta> --detalle "<qué y por qué>", con --local si es solo de esta máquina/,
    /Con un harness\.json da un borrador: edítalo y corre lo mismo otra vez/,
    /Dile el cambio a la persona en una o dos frases y termina el turno/,
    /Con su sí, aprueba lo guarda sin tocar el archivo/,
    /resuelve lo junta/,
    /\/arnes:init --ajustar/,
  ]) {
    assert.match(AJUSTE, re);
  }
  assert.doesNotMatch(AJUSTE, /—/, 'sin rayas');

  const dir = h.tmp('textos-negativa');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'a.ts': 'a\n' });
  const r = h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cp otro.json .claude/harness.json' }, cwd: dir });
  const why = r.out.hookSpecificOutput.permissionDecisionReason;
  assert.match(why, /es configuración del proyecto/);
  assert.ok(sinRutas(why).length <= 800, `la negativa mide ${sinRutas(why).length} sin las rutas`);
  assert.doesNotMatch(why, /—/, 'sin rayas');
});

test('con la configuración en conflicto el arnés no anuncia que ninguna etapa corre; ilegible del todo, sí, y dice qué correr', () => {
  const prompt = (cwd, text) => h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: text, cwd, session_id: 'red' });
  const ctx = (r) => (r.out ? r.out.hookSpecificOutput.additionalContext : '');
  const start = (cwd) => h.hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', session_id: 'red', cwd });

  // Marcas de conflicto con un último commit válido: se lee de ahí, y nada de alarma.
  const dir = path.join(h.tmp('red-conflicto'), 'api');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'a.ts': 'a\n' });
  start(dir);
  const file = path.join(dir, '.claude', 'harness.json');
  fs.writeFileSync(file, `<<<<<<< HEAD\n${fs.readFileSync(file, 'utf8')}=======\n{}\n>>>>>>> otra\n`);
  const s = ctx(start(dir));
  const p = ctx(prompt(dir, '¿qué hace esto?'));
  for (const t of [s, p]) {
    assert.doesNotMatch(t, NINGUNA);
    assert.doesNotMatch(t, /no es válida|no verifica nada/);
    for (const re of BANNED) assert.doesNotMatch(t, re);
  }
  assert.match(s, /uso la del último commit y todo corre igual/);

  // Sin último commit que sirva: ahí sí, y le dice al modelo cómo proponer el arreglo.
  const suelto = h.tmp('red-suelto');
  h.write(suelto, '.claude/harness.json', '<<<<<<< HEAD\n{}\n');
  const q = ctx(prompt(suelto, 'sigue'));
  assert.match(q, /^arnes: la configuración del proyecto no es válida, y ninguna etapa corre hasta arreglarla:/);
  assert.match(q, /node "[^"]+\/ajuste\.js": propone --archivo <ruta>/);
  for (const re of BANNED) assert.doesNotMatch(q, re);
});
