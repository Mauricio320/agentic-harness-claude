'use strict';
// Repos de juguete para los tests: todo vive en el directorio temporal del sistema, nunca en un
// repo real.

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPTS = path.resolve(__dirname, '..', 'scripts');

// Cada archivo de test corre en su propio proceso: al salir se borran sus repos de juguete.
const created = [];
process.on('exit', () => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
});

// realpath nativo: en Windows os.tmpdir() puede venir en formato 8.3 (MAURIC~1) y git devuelve
// rutas largas; con rutas mezcladas, las comparaciones de carpetas fallarían por la forma.
function tmp(prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `arnes-${prefix}-`)));
  created.push(dir);
  return dir;
}

function write(root, rel, content) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  return f;
}

// La carpeta de configuración de Claude Code de los tests (2026-12-14, etapa 6): una de juguete y vacía,
// en este proceso y en cada script que corre, porque lo heredan de process.env. Con la de la persona, su
// arnes/agentes.json cambiaría las líneas de lanzamiento que afirman los tests, y un test escribiría en
// ella. El test que quiere una carpeta con algo pasa la suya en opts.env (prefs, abajo).
process.env.CLAUDE_CONFIG_DIR = tmp('config');

// Una carpeta de configuración de juguete con arnes/agentes.json (lib/agentes.js): data es el objeto, o
// el texto tal cual. → { CLAUDE_CONFIG_DIR } para opts.env.
function prefs(data) {
  const dir = tmp('config');
  write(dir, path.join('arnes', 'agentes.json'), typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  return { CLAUDE_CONFIG_DIR: dir };
}

function git(cwd, ...args) {
  const r = spawnSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// Repo con un commit inicial que contiene `files`; devuelve el hash de HEAD.
function repo(dir, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'base');
  return git(dir, 'rev-parse', 'HEAD');
}

// Un worktree nativo de Claude Code, como lo crea claude --worktree <nombre>: en
// <repo>/.claude/worktrees/<nombre>, en la rama worktree-<nombre>, desde HEAD. Devuelve su carpeta.
function nativeWorktree(dir, name, branch = `worktree-${name}`) {
  const wt = path.join(dir, '.claude', 'worktrees', name);
  git(dir, 'worktree', 'add', '-q', '-b', branch, wt);
  return fs.realpathSync.native(wt);
}

// El worktree que Claude Code le da a un subagente con isolation: worktree (verificado en 2.1.309):
// <principal>/.claude/worktrees/agent-<id>, en worktree-agent-<id>, desde el HEAD de quien lo lanza,
// y el SubagentStart que corre en él. launcher es el checkout de la sesión: el principal o un worktree.
function isolatedDev(launcher, id, { session = 's1', type = 'arnes:dev' } = {}) {
  const main = path.dirname(git(launcher, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const wt = path.join(main, '.claude', 'worktrees', `agent-${id}`);
  git(launcher, 'worktree', 'add', '-q', '-b', `worktree-agent-${id}`, wt, 'HEAD');
  hook('agents', { hook_event_name: 'SubagentStart', agent_id: id, agent_type: type, session_id: session, cwd: wt });
  return fs.realpathSync.native(wt);
}

function commitAll(dir, msg = 'cambio') {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
  return git(dir, 'rev-parse', 'HEAD');
}

function manifestJson(data) {
  return JSON.stringify(data, null, 2);
}

function workspace(over = {}) {
  return { name: 'api', path: '.', git: '.', commands: { typecheck: ['tsc --noEmit'] }, ...over };
}

function repoManifest(name, ...wss) {
  return manifestJson({ version: 1, name, workspaces: wss.length ? wss : [workspace({ name })] });
}

function run(script, args = [], opts = {}) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
    cwd: opts.cwd,
    encoding: 'utf8',
    input: opts.input,
    // La versión de Claude Code que ve el hook (lib/compat.js) no es la de quien corre los tests: sin
    // estas dos, SessionStart no suma su aviso, y un test que las quiera las pasa en opts.env.
    env: { ...process.env, AI_AGENT: '', CLAUDE_CODE_EXECPATH: '', ...(opts.env || {}) },
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Corre un hook con el JSON del evento por stdin, desde un cwd distinto del del evento para que
// el test pruebe que el hook usa input.cwd. Devuelve { status, out (JSON o null), stderr }.
function hook(name, event, opts = {}) {
  const r = run(`hooks/${name}.js`, [], { cwd: opts.cwd || SCRIPTS, env: opts.env, input: JSON.stringify(event) });
  let out = null;
  if (r.stdout.trim()) out = JSON.parse(r.stdout);
  return { status: r.status, out, stderr: r.stderr };
}

function lines(text) {
  return text.split(/\r?\n/).filter(Boolean);
}

// La nota "respuesta" que prompt-context deja para un mensaje de la persona, para los tests que arman
// la timeline a mano.
function answer(text = 'sí') {
  return { event: 'note', stage: 'turno', result: 'respuesta', origen: 'texto', hash: crypto.createHash('sha256').update(text).digest('hex') };
}

// Herramienta falsa en el PATH: <name>.cmd para cmd.exe y <name> con shebang de node para sh.
function fakeBin(dir, name, source) {
  const js = write(dir, `${name}.js`, source);
  write(dir, `${name}.cmd`, `@node "%~dp0${name}.js" %*\r\n`);
  fs.chmodSync(write(dir, name, `#!/usr/bin/env node\nrequire(${JSON.stringify(js)});\n`), 0o755);
  return dir;
}

function withPath(dir, extra = {}) {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { [key]: `${dir}${path.delimiter}${process.env[key]}`, ...extra };
}

// tsc falso: imprime tsc-out.txt del cwd; sale con el número de tsc-exit.txt, o 2 si hay errores.
// Con TSC_LOG, anota cada corrida en ese archivo.
const FAKE_TSC = `const fs = require('fs');
if (process.env.TSC_LOG) fs.appendFileSync(process.env.TSC_LOG, process.cwd() + '\\n');
const out = fs.existsSync('tsc-out.txt') ? fs.readFileSync('tsc-out.txt', 'utf8') : '';
process.stdout.write(out);
process.exit(fs.existsSync('tsc-exit.txt') ? Number(fs.readFileSync('tsc-exit.txt', 'utf8')) : /error TS/.test(out) ? 2 : 0);
`;

// jest falso con la salida de jest 30 (íconos de Windows en win32, como el real); sirve también de
// vitest, que da el mismo JSON. Cada spec es una línea por test: estado|describe|nombre, con estado
// pass, fail o skip; una línea "crash" hace que la suite no llegue a correr. Con --json o
// --reporter=json arma el JSON de jest --json y lo escribe en --outputFile (o --outputFile.json), o
// por stdout si no hay archivo; con --verbose, el árbol; sin nada, solo cabeceras y fallas.
const FAKE_JEST = `const fs = require('fs');
const path = require('path');
const win = process.platform === 'win32';
const I = { pass: win ? '\\u221a' : '\\u2713', fail: win ? '\\u00d7' : '\\u2715', skip: '\\u25cb' };
const verbose = process.argv.includes('--verbose');
const asJson = process.argv.includes('--json') || process.argv.includes('--reporter=json');
const outArg = process.argv.find((a) => /^--outputFile(\\.json)?=/.test(a));
const outFile = outArg && outArg.slice(outArg.indexOf('=') + 1);
const toStdout = asJson && !outFile;
const specs = process.argv.slice(2).filter((a) => !a.startsWith('--') && a !== 'run');
const c = { pass: 0, fail: 0, skip: 0 };
let broken = false;
const testResults = [];
for (const s of specs) {
  const rows = fs.readFileSync(s, 'utf8').split(/\\r?\\n/).filter(Boolean).map((l) => l.split('|'));
  if (rows.some((r) => r[0] === 'crash')) {
    broken = true;
    testResults.push({ name: path.resolve(s), status: 'failed', message: 'Test suite failed to run\\n\\n  boom', assertionResults: [] });
    if (!toStdout) console.log('FAIL ' + s + '\\n  \\u25cf Test suite failed to run\\n\\n    boom\\n');
    continue;
  }
  const suiteFail = rows.some((r) => r[0] === 'fail');
  const assertions = [];
  for (const r of rows) {
    c[r[0]]++;
    const ancestors = r[1] ? r[1].split(' \\u203a ') : [];
    const status = r[0] === 'pass' ? 'passed' : r[0] === 'fail' ? 'failed' : 'pending';
    assertions.push({
      ancestorTitles: ancestors,
      title: r[2],
      fullName: [...ancestors, r[2]].join(' '),
      status,
      failureMessages: r[0] === 'fail' ? ['Error: expect(1).toBe(2)'] : [],
    });
  }
  testResults.push({ name: path.resolve(s), status: suiteFail ? 'failed' : 'passed', message: '', assertionResults: assertions });
  if (toStdout) continue;
  console.log((suiteFail ? 'FAIL ' : 'PASS ') + s + ' (1.2 s)');
  const groups = new Map();
  for (const r of rows) groups.set(r[1], [...(groups.get(r[1]) || []), r]);
  if (verbose) for (const [d, rs] of groups) {
    if (d) console.log('  ' + d);
    for (const r of rs) console.log((d ? '    ' : '  ') + I[r[0]] + ' ' + (r[0] === 'skip' ? 'skipped ' + r[2] : r[2] + ' (3 ms)'));
  }
  console.log('');
  for (const r of rows) {
    if (r[0] === 'fail') console.log('  \\u25cf ' + (r[1] ? r[1] + ' \\u203a ' : '') + r[2] + '\\n\\n    expect(1).toBe(2)\\n');
  }
}
const report = JSON.stringify({
  success: !broken && !c.fail,
  numTotalTestSuites: specs.length,
  numPassedTestSuites: testResults.filter((t) => t.status === 'passed').length,
  numFailedTestSuites: testResults.filter((t) => t.status === 'failed').length,
  numPendingTestSuites: 0,
  numTotalTests: c.pass + c.fail + c.skip,
  numPassedTests: c.pass,
  numFailedTests: c.fail,
  numPendingTests: c.skip,
  numTodoTests: 0,
  testResults,
});
if (asJson && outFile) fs.writeFileSync(outFile, report);
if (toStdout) console.log(report);
else {
  const parts = [c.fail && c.fail + ' failed', c.skip && c.skip + ' skipped', c.pass + ' passed', c.pass + c.fail + c.skip + ' total'];
  console.log('Tests:       ' + parts.filter(Boolean).join(', '));
}
process.exit(broken || c.fail ? 1 : 0);
`;

module.exports = {
  SCRIPTS,
  FAKE_JEST,
  tmp,
  write,
  prefs,
  git,
  repo,
  commitAll,
  nativeWorktree,
  isolatedDev,
  manifestJson,
  workspace,
  repoManifest,
  run,
  hook,
  lines,
  answer,
  fakeBin,
  withPath,
  FAKE_TSC,
};
