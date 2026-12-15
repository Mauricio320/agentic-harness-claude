#!/usr/bin/env node
// PreToolUse sobre Bash y PowerShell (docs/PLAN.md §6.2). Parte el comando en segmentos con
// lib/shell.js, con las comillas y los escapes del shell de la herramienta (bash para Bash,
// PowerShell para PowerShell; el de un bash -c o un powershell -Command anidado, el suyo), y juzga
// cada uno por el ejecutable con que empieza: nunca mira el cuerpo de un heredoc. El directorio de
// cada segmento sigue los cd anteriores y el -C de git, a partir del cwd del JSON de entrada (nunca
// CLAUDE_PROJECT_DIR).
//
// Deniega siempre, haya o no manifiesto:
//   git reset --hard · git push forzado (--force, -f, --force-with-lease, refspec +) ·
//   git push que borra ramas del remoto (--delete, -d, refspec :rama, --prune, --mirror) ·
//   git restore, git checkout de rutas y git checkout o switch forzados, si botan cambios sin
//   commitear de archivos trackeados · git stash drop o clear con algo en la pila ·
//   fuera de init o setup en curso, en un proyecto del arnés: cualquier comando que escriba, borre o
//   mueva su configuración (lib/configuracion.js; por el shell solo se lee, también con sed sin -i o
//   awk sin escribir), o la carpeta que la tiene, y el git commit que la lleva (también sin el
//   manifiesto en el árbol; con un merge, rebase o cherry-pick en curso pasa si cada harness.json que
//   entra es JSON y valida, y lo mismo su --continue). Devolver un harness.json a git (restore,
//   checkout HEAD --, reset) pasa, salvo con --ours, --theirs u otra fuente, o en conflicto; si descarta
//   una edición del árbol, antes deja una copia en <.git común>/arnes/antes/ (keepBeforeBack). Sacar del
//   stage cualquier archivo de configuración pasa. El almacén de lo aprobado (<.git común>/arnes/) solo se
//   lee, también con init en curso ·
//   cualquier comando que escriba, borre o mueva las preferencias de modelo y esfuerzo de la persona
//   (<carpeta de configuración>/arnes/agentes.json, lib/agentes.js), o la carpeta que las tiene, con o sin
//   proyecto y también con init en curso; leerlas pasa, y agentes.js preferencias --crear o --fijar también ·
//   git clean -f · git branch -D de una rama con commits fuera de su destino ·
//   git worktree remove de un worktree cuya rama tiene commits fuera de su destino ·
//   cualquier comando cuyos argumentos nombren la ruta de un archivo de secretos (los de
//   read-guard.js: .env y variantes salvo .env.example, ~/.ssh, ~/.aws, credenciales, llaves,
//   tokens; con manifiesto, además secretPaths), también dentro de un argumento, como el código de
//   un node -e o el --env-file=.env de una opción. No depende de una lista de lectores: tail, more,
//   sed, grep o Select-String caen igual que cat. Solo pasan ls, dir, rm, stat, test, find sin -exec
//   (y Get-ChildItem, Test-Path y Remove-Item), que no muestran el contenido, el texto de echo y printf,
//   y el patrón de un buscador y el valor de su --exclude, salvo que su salida vaya a otro comando por
//   una tubería o el argumento lleve una sustitución ($(...), <(...) o un backtick). Con una variable en
//   la línea, solo si nada en ella abre un archivo (blindLine). El destino de una redirección de salida
//   (> .env) no cuenta: escribir no lo muestra. Cada sustitución de comando ($(…), `…`, <(…)) se juzga
//   como un comando más, esté donde esté, y en una línea que nombra un .env no pasa un comando que abre
//   una ruta que no se ve: una variable, o la entrada de xargs (judgeBlind). Un glob que puede tomar un
//   .env (.e* en bash; también * en PowerShell) cuenta como el .env.
//   La negativa trae el .env enmascarado, como la de read-guard.js (lib/env-mask.js)
// El destino de una rama es el registrado en .tmp/harness/worktrees.json si es de un worktree
// abierto del registro; si no, la rama por defecto del workspace.
// Deniega solo con manifiesto:
//   los comandos de `forbidden` del workspace (o de todos, si no se sabe cuál), salvo uno de su
//   afterBuild con la condición onlyIfLocalDb cumplida (lib/database.js localDb); los que tocan una
//   base (lib/database.js) con su propio motivo: los corre la persona desde su terminal ·
//   git commit sin bandera vigente (gate-flag.js) para ese workspace, o sin workspace claro ·
//   git add masivo (., -A, --all, :/, *) con .env o *.log sin trackear en su alcance
// Salida: JSON con permissionDecision "deny" y el motivo; nada si permite. Siempre exit 0.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, deny } = require('../lib/hook.js');
const { pieces, substitutions, command, nestedCommand, tokenize, exeName } = require('../lib/shell.js');
const { loadProject, resolveWorkspace, validate } = require('../lib/manifest.js');
const { git, lines } = require('../lib/exec.js');
const { mergeTargets, unmerged, refExists } = require('../lib/branches.js');
const { checkFlag } = require('../gate-flag.js');
const { targetOf, liveLinks } = require('../worktree-ledger.js');
const { targetsOf } = require('./worktree-remove.js');
const { secretPath, secretName, maskedFile, deniedText } = require('./read-guard.js');
const { touchesDatabase, localDb } = require('../lib/database.js');
const { nativeWorktree } = require('../lib/worktree-nativo.js');
const { CONFIG_SPEC, configRoot, storeRoot, configHome, prepAt, AJUSTE, AJUSTE_JS } = require('../lib/configuracion.js');
const ajustesLib = require('../lib/ajustes.js');
const { prefsAt, PREFS_WHY } = require('../lib/agentes.js');

const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const LISTERS = new Set(['ls', 'dir', 'rm', 'get-childitem', 'gci', 'remove-item', 'test', '[', 'stat', 'test-path', 'get-item', 'gi']);
// Lo que solo da forma a una lista de nombres, y solo si va sin bloques ni expresiones (PLAIN): con un
// bloque o un paréntesis puede abrir el archivo que recibe. Select-String y Where-Object no van: el primero
// busca dentro de los archivos que le llegan por la tubería, y el segundo es un bloque de código.
const NAMERS = new Set(['select-object', 'select', 'format-table', 'ft', 'format-list', 'fl', 'sort-object', 'sort', 'measure-object', 'measure', 'out-string', 'head', 'tail', 'wc', 'grep', 'findstr', 'uniq', 'cut', 'tr']);
const PLAIN = /^[^{}()@$`]*$/;
// Un formateador que toma de su entrada la lista de archivos a abrir (sort --files0-from=-, findstr /f:/).
const FROM_INPUT = /files0-from|\/[fg]:/i;
// Los que no abren ningún archivo: lo que nombran es texto.
const TEXT_ONLY = new Set(['echo', 'printf', 'write-output', 'write-host']);
// Opciones cuyo valor es texto libre, no una ruta: el mensaje de un commit, el título y el cuerpo de un MR.
// Solo en los subcomandos de git que llevan mensaje y en gh y glab: en otros comandos -m o -t son otra cosa
// (sort -m .env lee el archivo).
const GIT_MESSAGE = new Set(['commit', 'tag', 'merge', 'stash', 'notes', 'revert', 'cherry-pick']);
const HOST_TEXT = new Set(['-m', '--message', '--body', '--title', '--description', '-t', '-b']);
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
// Las opciones de un buscador que no se llevan el argumento siguiente. Con cualquier otra delante (-e, -f,
// --include, -Path, -Pattern), el primer argumento suelto puede no ser el patrón, y se cuenta como ruta.
const SEARCH_FLAG = /^-[rRnivlcwxHhsqoEFPIazSU]+$|^--(recursive|line-number|ignore-case|invert-match|files-with-matches|count|color(=\w+)?|no-messages|word-regexp|fixed-strings|extended-regexp)$/;

// ¿El texto puede ejecutar algo adentro? $(…), `…`, <(…), ${…} y, fuera de comillas, cualquier paréntesis
// (en PowerShell un paréntesis es una expresión: (Get-Content .env)).
function expands(text) {
  if (/\$\(|`|<\(|\$\{/.test(text)) return true;
  return /\(/.test(String(text).replace(/'[^']*'|"[^"]*"/g, ''));
}
const RUNNERS = [['npx'], ['bunx'], ['pnpm', 'exec'], ['pnpm', 'dlx'], ['yarn'], ['npm', 'exec']];

// Git Bash escribe C:\x como /c/x; ~ es el home.
function toPath(dir, p) {
  let q = p;
  if (process.platform === 'win32' && /^\/[a-zA-Z](\/|$)/.test(q)) q = `${q[1]}:${q.slice(2) || '/'}`;
  if (q === '~' || q.startsWith('~/')) q = path.join(os.homedir(), q.slice(1));
  return path.resolve(dir, q);
}

const projects = new Map();
function projectAt(dir) {
  if (!projects.has(dir)) {
    const p = loadProject(dir);
    projects.set(dir, p && !p.errors.length ? p : null);
  }
  return projects.get(dir);
}

function workspaceAt(dir) {
  const project = projectAt(dir);
  if (!project) return { project: null, ws: null };
  const hit = resolveWorkspace(project, dir);
  return { project, ws: hit ? hit.ws : null };
}

function targetsFor(dir) {
  const { ws } = workspaceAt(dir);
  const t = mergeTargets(dir, ws && ws.defaultBranch);
  return t.refs.length ? t : { branch: 'HEAD', refs: ['HEAD'] };
}

// ---------- reglas de git ----------

function splitGit(args, dir) {
  let i = 0;
  let d = dir;
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (a === '-C') {
      d = toPath(d, args[i + 1] || '.');
      i += 2;
    } else if (a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') i += 2;
    else i++;
  }
  return { dir: d, sub: args[i], rest: args.slice(i + 1) };
}

const shortHas = (args, letter) => args.some((a) => /^-[A-Za-z]+$/.test(a) && a.includes(letter));

function judgeBranchDelete(dir, rest) {
  const force = shortHas(rest, 'D') || ((rest.includes('--delete') || shortHas(rest, 'd')) && (rest.includes('--force') || shortHas(rest, 'f')));
  if (!force) return null;
  for (const name of rest.filter((a) => !a.startsWith('-'))) {
    const registered = targetOf(dir, { branch: name });
    const own = registered ? [registered, `origin/${registered}`].filter((r) => refExists(dir, r)) : [];
    const { branch, refs } = own.length ? { branch: registered, refs: own } : targetsFor(dir);
    const commits = unmerged(dir, name, refs);
    if (commits && commits.length) {
      return `git branch -D ${name}: tiene ${commits.length} commit(s) que no están en ${branch} (${commits.slice(0, 3).join(', ')}). Intégralos primero o bórrala tú desde tu terminal.`;
    }
  }
  return null;
}

function judgeWorktreeRemove(dir, rest) {
  if (rest[0] !== 'remove') return null;
  const target = rest.slice(1).find((a) => !a.startsWith('-'));
  if (!target) return null;
  const wt = toPath(dir, target);
  if (!fs.existsSync(wt)) return null;
  const links = liveLinks(wt);
  if (links.length && nativeWorktree(wt)) return `git worktree remove ${target}: tiene enlaces del arnés (${links.join(', ')}) que el remove seguiría y borraría lo que hay detrás. Bórralo al salir de la sesión de ese worktree, cuando Claude Code pregunta: quita solo el enlace.`;
  if (links.length) return `git worktree remove ${target}: tiene enlaces del arnés (${links.join(', ')}) que el remove seguiría y borraría lo que hay detrás. Ciérralo con /arnes:worktree integrate o close, que los quita primero.`;
  const head = git(wt, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.status !== 0) return null;
  const t = targetsOf(wt, head.stdout.trim());
  const { branch, refs } = t.refs.length ? t : targetsFor(wt);
  const commits = unmerged(wt, 'HEAD', refs);
  if (!commits || !commits.length) return null;
  return `git worktree remove ${target}: su rama ${head.stdout.trim()} tiene ${commits.length} commit(s) que no están en ${branch}. Intégralos (git merge --no-ff) antes de borrarlo.`;
}

// El repositorio de git de una carpeta, por su ruta real: un worktree, un nombre corto de Windows o un
// enlace llevan al mismo.
function commonDir(d) {
  const r = git(d, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (r.status !== 0 || !r.stdout.trim()) return null;
  try {
    const real = fs.realpathSync.native(r.stdout.trim());
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch {
    return null;
  }
}

function judgeCommit(dir, args = []) {
  const { project, ws } = workspaceAt(dir);
  if (!project) return null;
  // Con --git-dir o --work-tree el commit va al repo que nombran, no al de la carpeta donde está la sesión:
  // desde un repo con su verificación al día se commiteaba en otro sin ella.
  if (args.some((a) => /^--(git-dir|work-tree)\b/.test(a))) return 'git commit con --git-dir o --work-tree: no se sabe a qué workspace va. Usa git -C <repo> commit o cd al repo.';
  if (!ws) {
    // Un commit en el repo de la carpeta (su CLAUDE.md, su .gitignore) no es de ningún workspace y pasa.
    // Si el repositorio es el de un workspace (un worktree suyo fuera de su carpeta), o el comando lo
    // redirige con --git-dir o --work-tree, o no se puede saber, se niega como siempre.
    const mine = commonDir(dir);
    const elsewhere = args.some((a) => /^--(git-dir|work-tree)\b/.test(a));
    const ofWorkspace = !mine || elsewhere || project.workspaces.some((w) => commonDir(w.gitRoot) === mine);
    return ofWorkspace ? `git commit: no se sabe a qué workspace va (${dir} no está dentro de ninguno de ${project.name}). Usa git -C <repo> commit o cd al repo.` : null;
  }
  if (!ws.adoptable) return null;
  const r = checkFlag(project, ws);
  if (r.error || r.ok) return null;
  return (
    `git commit en ${ws.name} sin bandera de verificación vigente: ${r.reason}. ` +
    `Verifica con /arnes:verify, que escribe la bandera solo si el gate pasa; nunca la escribas a mano.`
  );
}

function suspicious(file) {
  const base = path.posix.basename(file);
  if (base === '.env') return true;
  if (base.startsWith('.env.') && !/(example|template|sample)$/i.test(base)) return true;
  return /\.log$/i.test(base);
}

function judgeAdd(dir, rest) {
  const { project } = workspaceAt(dir);
  if (!project) return null;
  const all = rest.some((a) => ['-A', '--all'].includes(a) || a === ':/' || a === ':/*');
  const here = rest.some((a) => a === '.' || a === '*');
  if (!all && !here) return null;
  let scope = dir;
  if (all) {
    const top = git(dir, ['rev-parse', '--show-toplevel']);
    if (top.status !== 0) return null;
    scope = top.stdout.trim();
  }
  const r = git(scope, ['ls-files', '--others', '--exclude-standard']);
  if (r.status !== 0) return null;
  const found = lines(r.stdout).filter(suspicious);
  if (!found.length) return null;
  return `git add masivo con archivos sin trackear que no deberían entrar: ${found.slice(0, 5).join(', ')}. Agrega archivos explícitos o ignóralos primero.`;
}

// ---------- descartar cambios sin commitear ----------
// restore, checkout de rutas y checkout o switch forzados botan lo que no está commiteado, igual que
// reset --hard. Se niegan solo si de verdad hay algo que perder: los archivos trackeados con cambios
// (git diff, contra el índice o contra HEAD) en las rutas que nombran.

const TO_LOSE = 'Si de verdad hace falta, lo corre la persona en su terminal; para guardarlo antes, git stash.';

// Los archivos con cambios que se perderían, o [] si no hay nada o git falla. Un borrado no cuenta:
// devolverlo no pierde nada. Sin vsHead, el árbol contra el índice; con vsHead, también se pierde lo
// staged, así que suma el índice contra HEAD (un cambio staged con el árbol igual a HEAD también).
function changed(dir, paths, vsHead, sides = false) {
  const diff = (extra) => {
    const r = git(dir, ['diff', '--name-only', '--diff-filter=d', ...extra, '--', ...paths]);
    return r.status === 0 ? lines(r.stdout) : [];
  };
  const all = [...new Set(vsHead ? [...diff(['HEAD']), ...diff(['--cached'])] : diff([]))];
  if (!sides || vsHead) return all;
  const conflicted = new Set(lines(git(dir, ['diff', '--name-only', '--diff-filter=U', '--', ...paths]).stdout));
  return all.filter((f) => !conflicted.has(f));
}

// --ours, --theirs, --merge o --conflict sobre rutas: resolver un conflicto, no descartar.
const takesSide = (rest) => rest.some((a) => a === '--ours' || a === '--theirs' || a === '--merge' || a.startsWith('--conflict'));

const lostText = (what, files) => `${what} descarta los cambios sin commitear de ${files.length} archivo(s) (${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}) sin vuelta. ${TO_LOSE}`;

// git restore: solo --staged saca del índice y no pierde nada; el resto pisa el árbol, desde el
// índice o, con --source, desde otro árbol.
function judgeRestore(dir, rest) {
  const staged = rest.some((a) => a === '--staged') || shortHas(rest, 'S');
  const worktree = rest.some((a) => a === '--worktree') || shortHas(rest, 'W');
  if (staged && !worktree) return null;
  const paths = [];
  let source = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') {
      paths.push(...rest.slice(i + 1));
      break;
    }
    if (a === '-s' || a === '--source') {
      source = true;
      i++;
    } else if (a.startsWith('--source=') || /^-s./.test(a)) source = true;
    else if (!a.startsWith('-')) paths.push(a);
  }
  if (!paths.length) return null;
  const files = changed(dir, paths, source || staged, takesSide(rest));
  return files.length ? lostText('git restore', files) : null;
}

const isCommit = (dir, ref) => git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0;

// git checkout: crear una rama no pierde nada; forzar el cambio de rama bota todo lo sin commitear;
// las rutas (después de --, o las que existen y no son una referencia) se pisan desde el índice o
// desde la referencia que va delante.
function judgeCheckout(dir, rest, sub) {
  if (rest.some((a) => ['-b', '-B', '--orphan', '-c', '-C', '--create', '--force-create'].includes(a))) return null;
  if (sub === 'switch') {
    const force = rest.includes('--discard-changes') || rest.includes('--force') || shortHas(rest, 'f');
    const files = force ? changed(dir, [], true) : [];
    return files.length ? lostText('git switch forzado', files) : null;
  }
  if (rest.includes('--force') || shortHas(rest, 'f')) {
    const files = changed(dir, [], true);
    if (files.length) return lostText('git checkout forzado', files);
  }
  const dd = rest.indexOf('--');
  const words = (dd >= 0 ? rest.slice(0, dd) : rest).filter((a) => !a.startsWith('-'));
  const tree = words.length && isCommit(dir, words[0]);
  const paths = dd >= 0 ? rest.slice(dd + 1) : words.slice(tree ? 1 : 0).filter((a) => a === '.' || fs.existsSync(toPath(dir, a)));
  if (!paths.length) return null;
  const files = changed(dir, paths, tree, takesSide(rest));
  return files.length ? lostText('git checkout de rutas', files) : null;
}

// git stash drop o clear: lo que se borra de la pila no se recupera sin buscar en los objetos sueltos.
function judgeStash(dir, rest) {
  const op = rest.find((a) => !a.startsWith('-'));
  if (op !== 'drop' && op !== 'clear') return null;
  const list = git(dir, ['stash', 'list']);
  if (list.status !== 0 || !list.stdout.trim()) return null;
  return `git stash ${op} borra cambios guardados que después no se recuperan. Si de verdad hace falta, lo corre la persona en su terminal.`;
}

function judgeGit(args, dir) {
  const g = splitGit(args, dir);
  const { sub, rest } = g;
  if (sub === 'reset' && rest.includes('--hard')) return 'git reset --hard descarta trabajo sin vuelta. Si de verdad hace falta, lo corre la persona en su terminal.';
  // --merge bota lo staged cuyo árbol es igual al índice; --keep conserva los cambios locales o aborta.
  if (sub === 'reset' && rest.includes('--merge')) {
    const files = changed(g.dir, [], true);
    if (files.length) return lostText('git reset --merge', files);
  }
  if (sub === 'push' && (rest.some((a) => /^--force(-with-lease|-if-includes)?(=|$)/.test(a)) || shortHas(rest, 'f') || rest.some((a) => /^\+/.test(a)))) {
    return 'el push forzado reescribe historia remota. Si de verdad hace falta, lo corre la persona en su terminal.';
  }
  if (sub === 'push' && (['--delete', '--prune', '--mirror'].some((o) => rest.includes(o)) || shortHas(rest, 'd') || rest.some((a) => /^:./.test(a)))) {
    return 'el push que borra ramas del remoto las quita para todos. Si de verdad hace falta, lo corre la persona en su terminal.';
  }
  // Devolver el manifiesto a git no pierde nada que importe: lo aprobado vive fuera del árbol
  // (backToGit, más abajo). judgeConfig ya negó las formas con un lado o con el archivo en conflicto.
  const back = (sub === 'restore' || sub === 'checkout') && backToGit(g);
  if (back && !back.sides && liveConfig(back.files, g.dir)) {
    keepBeforeBack(g, back.files.filter(manifestAt));
    return null;
  }
  if (sub === 'restore') return judgeRestore(g.dir, rest);
  if (sub === 'checkout' || sub === 'switch') return judgeCheckout(g.dir, rest, sub);
  if (sub === 'stash') return judgeStash(g.dir, rest);
  if (sub === 'clean' && (shortHas(rest, 'f') || rest.includes('--force')) && !(shortHas(rest, 'n') || rest.includes('--dry-run'))) {
    return 'git clean -f borra archivos sin trackear sin vuelta. Si de verdad hace falta, lo corre la persona en su terminal.';
  }
  if (sub === 'branch') return judgeBranchDelete(g.dir, rest);
  if (sub === 'worktree') return judgeWorktreeRemove(g.dir, rest);
  if (sub === 'commit') return judgeConfigCommit(g.dir, rest) || judgeCommit(g.dir, args);
  // Cerrar un merge, un rebase o un cherry-pick también commitea lo del stage: el mismo juicio de la
  // configuración que un commit (2026-12-14). Antes no pasaban por ninguno.
  if (['merge', 'rebase', 'cherry-pick'].includes(sub) && rest.includes('--continue')) return judgeConfigCommit(g.dir, [], `git ${sub} --continue`);
  if (sub === 'add') return judgeAdd(g.dir, rest);
  return null;
}

// ---------- lectura de secretos ----------

// Las rutas que nombra un comando: cada pedazo de cada argumento que puede ser una ruta, sin el
// destino de una redirección de salida ni el marcador de heredoc. Un `cat < .env` también la nombra.
// No cuenta el texto libre: el valor de -m, --body o --title, el patrón de un buscador (su primer argumento
// que no es opción) y todo lo que escribe un echo. «git commit -m "valida credentials"» se negaba por nombrar
// un archivo de credenciales, y «grep -rn credentials src/», por lo mismo.
// exe solo llega cuando el comando no puede leer nada por otro lado (judgeSecrets relax): sin él, todo cuenta.
// Lo que sigue a una @ y al último : también cuenta (curl -F f=@.env, git show HEAD:.env, -Path:.env), salvo
// el : de una unidad (C:). 2026-12-14: esas formas mostraban un .env sin que el guard lo viera.
const parts = (a) =>
  a
    .split(/[\s'"`()[\]{},;=|&<>$@]+/)
    .filter(Boolean)
    .flatMap((p) => {
      const k = p.lastIndexOf(':');
      return k >= 0 && k !== 1 && k < p.length - 1 ? [p, p.slice(k + 1)] : [p];
    });

function namedPaths(args, exe = '', gitSub = '') {
  if (TEXT_ONLY.has(exe)) return [];
  if (SEARCHERS.has(exe)) return searched(exe, args);
  const out = [];
  const message = exe === 'git' && GIT_MESSAGE.has(gitSub);
  const text = message ? (a) => a === '-m' || a === '--message' : exe === 'gh' || exe === 'glab' ? (a) => HOST_TEXT.has(a) : () => false;
  const texted = message || exe === 'gh' || exe === 'glab';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^[0-9&]?>>?$/.test(a)) i++;
    else if (text(a)) i++;
    else if (texted && /^--(message|body|title|description)=/.test(a)) continue;
    else if (!/^[0-9&]?>/.test(a) && a !== '<<HEREDOC') out.push(...parts(a.replace(/^</, '')));
  }
  return out;
}

// Lo que abre un buscador: sus rutas, no su patrón (el primer argumento suelto, o el valor de -e, --regexp,
// -Pattern o /c:, que con uno de esos ya no hay patrón suelto), ni el valor de lo que deja archivos fuera
// (--exclude, --exclude-dir, un -g de rg que empieza por !) o es un número o un tipo. --include, -f, -Path y un
// -g sin ! nombran lo que el buscador lee: cuentan. Con -f, --file o /g: los patrones salen de un archivo, y
// todo argumento suelto es una ruta («grep -f pats .env» pasaba, 2026-12-14). Una opción que no está en la
// tabla puede llevarse el argumento siguiente, y entonces ningún argumento suelto es el patrón. 2026-12-14,
// H21: «grep -rn --include='*.ts' 'process\.env\.' src» y «grep --exclude='*.env*'» se negaban como si leyeran un .env.
const SEARCH_OPTS = {
  grep: { pattern: ['-e', '--regexp'], patfile: ['-f', '--file'], read: ['--include', '--exclude-from'], skip:['-A', '-B', '-C', '-m', '-d', '-D', '--max-count', '--context', '--after-context', '--before-context', '--exclude', '--exclude-dir', '--label', '--binary-files', '--directories', '--devices'] },
  rg: { pattern: ['-e', '--regexp'], patfile: ['-f', '--file'], glob: ['-g', '--glob', '--iglob'], skip: ['-A', '-B', '-C', '-m', '-d', '-t', '-T', '-j', '-M', '-E', '-r', '--max-count', '--context', '--after-context', '--before-context', '--max-depth', '--type', '--type-not', '--threads', '--max-columns', '--encoding', '--replace'] },
  'select-string': { pattern: ['-pattern'], read: ['-path', '-literalpath', '-include'], skip: ['-exclude', '-encoding', '-context'], flag: ['-simplematch', '-casesensitive', '-quiet', '-list', '-notmatch', '-allmatches', '-raw', '-noemphasis'] },
};
SEARCH_OPTS.egrep = SEARCH_OPTS.fgrep = SEARCH_OPTS.grep;
SEARCH_OPTS.sls = SEARCH_OPTS['select-string'];

function searched(exe, args) {
  const out = [];
  const loose = [];
  let given = false;
  let unknown = false;
  const opts = SEARCH_OPTS[exe] || {};
  const ps = exe === 'select-string' || exe === 'sls';
  const kindOf = (name) => ['pattern', 'patfile', 'read', 'glob', 'skip', 'flag'].find((k) => (opts[k] || []).includes(ps ? name.toLowerCase() : name));
  const value = (kind, v) => {
    if (kind === 'pattern' || kind === 'patfile') given = true;
    if (kind === 'patfile' || kind === 'read' || (kind === 'glob' && !v.startsWith('!'))) out.push(...parts(v));
  };
  // La posición de la primera letra con valor en un grupo de opciones cortas, si todas las anteriores son banderas.
  const clustered = (a) => {
    let j = 1;
    while (j < a.length && !kindOf(`-${a[j]}`) && SEARCH_FLAG.test(`-${a[j]}`)) j++;
    const k = j < a.length && kindOf(`-${a[j]}`);
    return k && k !== 'flag' ? j : 0;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    // Las redirecciones: la salida no cuenta; la entrada (grep KEY < .env) es lo que lee.
    if (/^[0-9&]?>>?$/.test(a)) i++;
    else if (/^[0-9&]?>/.test(a) || a === '<<HEREDOC') continue;
    else if (a === '<') out.push(...parts(args[++i] || ''));
    else if (a.startsWith('<')) out.push(...parts(a.slice(1)));
    else if (a === '--') {
      loose.push(...args.slice(i + 1));
      break;
    } else if (exe === 'findstr' && /^\/[a-z]+(:.*)?$/i.test(a)) {
      const [, k, v] = /^\/([a-z]+)(?::(.*))?$/i.exec(a);
      if (/^[cg]$/i.test(k)) given = true;
      if (/^[gfd]$/i.test(k)) out.push(...parts(v || ''));
    } else if (!a.startsWith('-') || a === '-') loose.push(a);
    else {
      // -Path:.env en PowerShell; --include=X o -eKEY en grep y rg.
      const eq = (ps ? /^(-[\w-]+):(.*)$/ : /^(--[\w-]+)=(.*)$/).exec(a);
      const short = ps ? null : /^(-[A-Za-z])(.+)$/.exec(a);
      const kind = kindOf(a);
      if (kind === 'flag' || (!ps && !kind && SEARCH_FLAG.test(a))) continue;
      if (kind) value(kind, args[++i] || '');
      else if (eq && kindOf(eq[1])) value(kindOf(eq[1]), eq[2]);
      else if (eq && !ps) out.push(...parts(eq[2]));
      else if (short && clustered(a)) {
        // Letras juntas hasta la primera que lleva valor: -rnf.env, -rnf .env o -eKEY (2026-12-14).
        const j = clustered(a);
        value(kindOf(`-${a[j]}`), a.slice(j + 1) || args[++i] || '');
      } else {
        unknown = unknown || !loose.length;
        out.push(...parts(a));
      }
    }
  }
  return [...out, ...(given || unknown ? loose : loose.slice(1)).flatMap(parts)];
}

// Copiar un .env por el shell se niega como leerlo; el arnés lo copia a un worktree sin mostrarlo.
const COPIERS = new Set(['cp', 'copy', 'xcopy', 'robocopy', 'copy-item', 'cpi', 'install', 'rsync']);
const EQUIPAR = path.join(__dirname, '..', 'worktree-carpeta.js').split(path.sep).join('/');

// find solo lista mientras no abra, ejecute, escriba ni borre lo que encuentra (2026-12-14, H21: «find . -name
// '.env*'» se negaba). Lo mismo que LISTERS, para la regla de secretos. -files0-from lee los nombres de un
// archivo y los repite en sus errores: muestra lo que tiene (2026-12-14).
const FIND_ACTS = /^-(exec|execdir|ok|okdir|fprint0?|fprintf|fls|delete|files0-from)$/;
const lists = (exe, args) => LISTERS.has(exe) || (exe === 'find' && !args.some((a) => FIND_ACTS.test(a)));
// Las palabras del shell que abren un comando (do ls …, if [ -f … ], then echo …): se juzga el comando. Una
// redirección detrás de done, fi o } es del bloque, no un comando: «done <.env» se juzgaba como el comando
// «<.env», sin argumentos, y pasaba (2026-12-14).
const OPENERS = new Set(['do', 'done', 'then', 'else', 'elif', 'fi', '{', '}', 'if', 'while', 'until', '!']);
function bare(cmd) {
  let { exe, raw, args } = cmd;
  while (OPENERS.has(exe) && args.length && !/^[0-9&]?[<>]/.test(args[0])) [exe, raw, args] = [exeName(args[0]), args[0], args.slice(1)];
  return { ...cmd, exe, raw, args };
}

// Un glob que puede abrir un .env: en bash el que empieza con punto (.e*, .en?), porque * no toma los archivos
// con punto; en PowerShell y cmd también *, que sí los toma. git interpreta sus rutas él mismo (judgeAdd).
// 2026-12-14: «cat .e*» y «Get-Content *» mostraban el .env.
const ENV_NAMES = ['.env', '.env.local', '.envrc'];
function globSecret(p, dialect) {
  const base = p.split(/[\\/]/).pop();
  if (!/[*?[]/.test(base) || (dialect === 'bash' && !base.startsWith('.'))) return null;
  const glob = base.replace(/[.+^${}()|\\]/g, (c) => `\\${c}`).replace(/\[!/g, '[^').replace(/\*/g, '.*').replace(/\?/g, '.');
  let re;
  try {
    re = new RegExp(`^${glob}$`, 'i');
  } catch {
    return 'puede abrir un archivo .env';
  }
  return ENV_NAMES.some((n) => re.test(n)) ? 'puede abrir un archivo .env' : null;
}

// El primer .env que nombra la línea, en cualquier parte: una asignación (f=.env), un heredoc, el texto de un
// echo. Es la única regla que parte la línea entera y no sus comandos, también por / y \: solo decide si un
// comando que abre una ruta que no se ve (una variable, o la entrada de xargs) puede estar abriendo un .env.
// Solo .env: «credentials» o «token» son palabras de todos los días. 2026-12-14: «f=.env; cat "$f"» pasaba,
// porque la asignación no es un comando y cat no nombra nada.
const ENV_WHY = 'es un archivo .env';
function namedEnv(text, dialect) {
  const words = [text, ...tokenize(text, dialect)].join(' '); // con las comillas resueltas: f=.e''nv
  for (const p of [...parts(words), ...words.split(/[\s'"`()[\]{},;=|&<>$@\\/:]+/)]) {
    const why = (p && secretName(p) === ENV_WHY && ENV_WHY) || globSecret(p, dialect);
    if (why) return { p, why };
  }
  return null;
}

// ¿El comando abre una ruta que no se ve? xargs y parallel, las de su entrada; los demás, una variable en sus
// argumentos. No cuentan los que no abren nada (listar, comprobar, texto, cd, las palabras del shell y las
// asignaciones) ni el mensaje de un commit o de un MR.
const VAR_QUIET = new Set(['export', 'local', 'declare', 'typeset', 'readonly', 'unset', 'set', 'shift', 'return', 'exit', 'true', 'false', ':', 'read', 'sleep']);
function blindOpen(cmd, piece, dialect, dir) {
  const { exe, args } = cmd;
  if (exe === 'xargs' || exe === 'parallel') return true;
  if (TEXT_ONLY.has(exe) || lists(exe, args) || OPENERS.has(exe) || LOOPS.has(exe) || CD.has(exe) || VAR_QUIET.has(exe)) return false;
  // git commit -F "$f" sí abre: el mensaje sale de ese archivo, y su primera línea se ve.
  const fromFile = args.some((a) => /^(-F|--file\b)/.test(a));
  if (!fromFile && (exe === 'gh' || exe === 'glab' || (exe === 'git' && GIT_MESSAGE.has(splitGit(args, dir).sub)))) return false;
  return liveVar(piece.text, dialect);
}
function judgeBlind(whole, piece, dir, line) {
  const cmd = bare(whole);
  if (!line.env || !blindOpen(cmd, piece, line.dialect, dir)) return null;
  return `${cmd.raw}: abre una ruta que no se ve (una variable o su entrada) en una línea que nombra ${line.env.p}, que ${line.env.why}${deniedText(line.env.why, '')}`;
}

// ¿Una variable viva? Lo de entre comillas simples es literal en bash y en PowerShell, y un $ escapado o que
// no abre un nombre (el $ final de un regex) no expande. 2026-12-14, H21: «grep -n '^\.env\$' .gitignore» se
// negaba por el $ del patrón. En PowerShell $null, $true y $false son constantes: «Test-Path .env; gc a.md
// 2>$null» se negaba (2026-12-14). En cmd todo $ cuenta.
function liveVar(text, dialect) {
  const esc = { bash: '\\', powershell: '`' }[dialect];
  if (!esc) return /\$/.test(text);
  let dq = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === esc) i++;
    else if (ch === "'" && !dq) {
      i = text.indexOf("'", i + 1);
      if (i < 0) return true;
    } else if (ch === '"') dq = !dq;
    else if (ch === '$' && /[\w{(?!#*@$^]/.test(text[i + 1] || '') && !(dialect === 'powershell' && /^(null|true|false)\b/i.test(text.slice(i + 1)))) return true;
  }
  return false;
}

// La línea entera no abre ningún archivo para mostrarlo: cada comando lista o comprueba nombres, es texto
// (echo, printf), es la cabecera de un bucle o una palabra del shell, o recibe por tubería y solo da forma
// a nombres; y nada expande. Ahí una variable no lleva un secreto a ningún lector, así que el $ no importa.
// 2026-12-14, H21: «for f in .env .env.prod; do test -f "$f" && echo "$f existe"; done» se negaba.
function blindLine(all, text, dialect) {
  if (expands(text)) return false;
  const namer = (p) => p && NAMERS.has(bare(command(p.text, dialect) || { args: [] }).exe) && PLAIN.test(p.text) && !FROM_INPUT.test(p.text);
  return all.every((p, n) => {
    const c = command(p.text, dialect);
    if (!c) return true;
    if (p.sep === '|' && !namer(all[n + 1])) return false;
    const { exe, args } = bare(c);
    return OPENERS.has(exe) || LOOPS.has(exe) || TEXT_ONLY.has(exe) || lists(exe, args) || (n > 0 && all[n - 1].sep === '|' && namer(p));
  });
}

function judgeSecrets(whole, piece, dir, namesOnly = false, line = { calm: false, alone: false }) {
  const cmd = bare(whole);
  const { project } = workspaceAt(dir);
  // Lo aflojado (listar, el texto de un echo o de un mensaje, el patrón de un buscador) vale solo si nada
  // puede abrir después lo que el comando nombra: la línea entera no usa variables ni expansiones (cat $_
  // lee el último argumento del comando anterior), o nada en ella abre un archivo (blind); su salida no sigue
  // por tubería más que a formateadores de nombres; y si la manda a un archivo, el comando va solo o nada lo
  // abre. 2>&1 y 2>/dev/null no son archivos: «ls W/.env.prod 2>/dev/null; ls …» se negaba (2026-12-14).
  const toFile = redirectTargets(cmd.args).some((t) => !SINKS.test(t));
  const relax = (line.calm || line.blind) && !expands(piece.text) && (piece.sep !== '|' || namesOnly) && (!toFile || line.alone || line.blind);
  const gitSub = cmd.exe === 'git' ? splitGit(cmd.args, dir).sub : '';
  // El primer token también: «[IO.File]::ReadAllText('.env')», «'.env' | Get-Content» o «<.env cat» no
  // tienen argumentos, y pasaban (2026-12-14). El mensaje de un commit o de un MR no se abre aunque lleve una
  // sustitución, que judge juzga aparte: «git commit -m "$(cat <<'EOF' … .env.prod …)"» se negaba.
  const texted = ['git', 'gh', 'glab'].includes(cmd.exe);
  const named = [...parts(cmd.raw), ...namedPaths(cmd.args, relax || texted ? cmd.exe : '', gitSub)];
  const secret = (p, abs) => secretPath(abs, project) || (cmd.exe !== 'git' && globSecret(p, line.dialect || 'bash'));
  const hit = named.map((p) => ({ p, abs: toPath(dir, p) })).find((x) => secret(x.p, x.abs));
  if (!hit) return null;
  // La cabecera de un bucle solo nombra: lo que lee va en su cuerpo, por una variable, y con una la línea ya
  // no está tranquila salvo que nada en ella abra un archivo.
  if (relax && (lists(cmd.exe, cmd.args) || LOOPS.has(cmd.exe))) return null;
  const shown = maskedFile(hit.abs, project);
  const copy = COPIERS.has(cmd.exe) ? ` Para llevar los .env a un worktree, corre node "${EQUIPAR}" equipar --dir <carpeta del worktree>: los copia del checkout principal sin mostrarlos.` : '';
  const why = secret(hit.p, hit.abs);
  return `${cmd.raw} ${hit.p}: ${why}${deniedText(why, shown)}${copy}`;
}

// ---------- configuración del proyecto ----------
// La de lib/configuracion.js. Fuera de init o setup en curso, un comando que la nombra solo pasa si
// la lee; la redirección de salida hacia ella nunca. Uno que borra o mueve la carpeta que la tiene
// (el repo o su .claude/), tampoco. Un commit no la lleva: ni lo staged, ni lo modificado con -a.

// Comparar la configuración con la del checkout principal (cmp, fc, Compare-Object, un hash) o
// recorrerla en un bucle (for f in r/.claude/rules/*) también es leerla: el guard lo negaba, y el
// modelo lo contaba como un error del arnés (sesiones del 2026-11-25).
const READERS = new Set(['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'rg', 'select-string', 'sls', 'findstr', 'jq', 'wc', 'diff', 'ls', 'dir', 'get-childitem', 'gci', 'stat', 'test-path', 'echo', 'printf', 'write-output', 'nl', 'cut', 'file', 'test', '[', 'get-item', 'gi', 'cmp', 'fc', 'compare-object', 'sha256sum', 'md5sum', 'get-filehash', 'for', 'foreach', 'sed', 'awk']);

// sed y awk leen, salvo cuando escriben ellos mismos: sed con -i o --in-place, o con un script que usa
// w, W o e (escribir a un archivo, ejecutar); awk con >, | o system() en su programa. Un script de
// archivo (-f) no se ve, y una opción que no está aquí tampoco se sabe qué hace: no leen. Los regex del
// script (/.../) no cuentan, y lo dudoso cuenta como escribir: el motivo dice cómo leerla igual. Desde
// el 2026-12-14: el guard negaba un sed -n 1,30p sobre el harness.json (57995e1b).
const SED_FLAG = /^-[nErsuz]+$|^--(quiet|silent|regexp-extended|separate|unbuffered|null-data|posix|debug|sandbox)$/;
const outsideRegex = (script) => script.replace(/\\./g, '').replace(/\/[^/]*\//g, '');
function sedReads(args) {
  const scripts = [];
  let words = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') break;
    if (a === '-e' || a === '--expression' || /^-[nErsuz]*e$/.test(a)) scripts.push(args[++i] || '');
    else if (a.startsWith('--expression=')) scripts.push(a.slice('--expression='.length));
    else if (a.startsWith('-')) {
      if (!SED_FLAG.test(a)) return false;
    } else if (!scripts.length && !words++) scripts.push(a);
  }
  return scripts.every((s) => !/[wWe]/.test(outsideRegex(s)));
}
function awkReads(args) {
  let program = null;
  for (let i = 0; i < args.length && program === null; i++) {
    const a = args[i];
    if (a === '-F' || a === '-v') i++;
    else if (/^-[Fv]./.test(a)) continue;
    else if (a.startsWith('-')) return false;
    else program = a;
  }
  return program !== null && !/[>|]|system/.test(outsideRegex(program.replace(/"(\\.|[^"\\])*"/g, '""')));
}
const ITSELF = { sed: sedReads, awk: awkReads };
const reader = (exe, args) => READERS.has(exe) && (!ITSELF[exe] || ITSELF[exe](args));
const GIT_READS = new Set(['diff', 'log', 'show', 'status', 'blame', 'ls-files', 'cat-file', 'grep']);
// git stash que guarda o devuelve lo que hay (push, pop, apply) o lo muestra: la copia que el arnés
// lleva al worktree no se pierde, y frenaba cambiar de rama para llevar el trabajo a develop. drop y
// clear los juzga judgeStash.
const STASH_KEEPS = new Set(['', 'push', 'save', 'list', 'show', 'pop', 'apply']);
// Un bucle (for f in .claude/rules/*) cuenta como lectura solo si todo lo demás de la línea lee: su
// cuerpo ve la configuración por una variable ($f), así que un rm "$f" adentro no la nombra.
const LOOPS = new Set(['for', 'foreach']);
const KEYWORDS = new Set(['do', 'done', 'then', 'else', 'elif', 'fi', '{', '}']);
const SINKS = /^(\/dev\/null|\$null|nul)$/i;
function readsOnly(all, dir, dialect) {
  return all.every((p) => {
    const c = command(p.text, dialect);
    if (!c) return true;
    let { exe, args } = c;
    while (KEYWORDS.has(exe) && args.length) [exe, args] = [exeName(args[0]), args.slice(1)];
    if (KEYWORDS.has(exe)) return true;
    if (redirectTargets(args).some((t) => !SINKS.test(t))) return false;
    if (exe === 'git') return GIT_READS.has(splitGit(args, dir).sub);
    return reader(exe, args) || CD.has(exe);
  });
}
const MOVERS = new Set(['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri', 'mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni']);

// Los destinos de las redirecciones de salida (> f, >> f, 2>f), sin los de un descriptor (2>&1).
function redirectTargets(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (/^[0-9&]?>>?$/.test(args[i])) {
      if (args[i + 1]) out.push(args[i + 1]);
      i++;
      continue;
    }
    const m = /^[0-9&]?>>?(.+)$/.exec(args[i]);
    if (m && !/^&\d$/.test(m[1])) out.push(m[1]);
  }
  return out;
}

// La carpeta tiene configuración directa: es un repo o carpeta con .claude/harness.json, o su .claude/.
// Un worktree bajo .claude/worktrees/ no cuenta: borrarlo no apaga el arnés del checkout (lo cuidan
// ExitWorktree y git worktree remove).
const holdsConfig = (abs) =>
  !/[\\/]\.claude[\\/]worktrees[\\/]/i.test(abs) &&
  (fs.existsSync(path.join(abs, '.claude', 'harness.json')) || (path.basename(abs) === '.claude' && fs.existsSync(path.join(abs, 'harness.json'))));

// El motivo dice las dos salidas en una frase: leerla (Read, o manifest.js show, cuyo JSON sí se puede
// pasar por un pipe a un intérprete) y cambiarla (ajuste.js propone). En fc8c2e3f y 9ad32965 (2026-12) el
// modelo, negado, probó node -e y python -c sobre el archivo, y terminó pidiéndole git a la persona.
const MANIFEST_JS = path.join(__dirname, '..', 'lib', 'manifest.js');
// 2026-12-14: recortado (la negativa rondaba los 1.300 caracteres). Cómo leerla y cambiarla lo dice AJUSTE;
// aquí queda lo propio del shell: el JSON de show sí pasa por un pipe a un intérprete.
const CONFIG_WHY = `es configuración del proyecto: por el shell solo se lee, y el JSON de show sí pasa por un pipe a jq, node o python. ${AJUSTE}`;
// Quedarse con un lado de un harness.json en conflicto pierde las líneas del otro (57995e1b).
const SIDES = `el .claude/harness.json en conflicto no se resuelve quedándose con un lado, que pierde las líneas del otro: júntalos con node "${AJUSTE_JS}" resuelve, que deja el resultado en el stage.`;

// ¿La ruta es un manifiesto (<raíz>/.claude/harness.json)?
const manifestAt = (abs) => path.basename(abs).toLowerCase() === 'harness.json' && path.basename(path.dirname(abs)).toLowerCase() === '.claude';

// Devolver el manifiesto a como lo trae git: desde la 0.9.0 lo aprobado vive fuera del árbol
// (lib/ajustes.js), así que dejar el archivo como en HEAD no cambia ninguna regla. En 57995e1b,
// 9ad32965 y c97beca0 (2026-12) el guard negó git restore --staged, git checkout -- y git restore
// --source=HEAD sobre el harness.json, y la sesión le pidió git a la persona (2026-12-14). Solo estas
// formas, y solo si todas las rutas que nombra son manifiestos: en settings*.json, rules/ y hooks/ un
// cambio aprobado vive en el archivo hasta el commit, y devolverlo lo desharía.
//   git restore [--staged] [--worktree] [--source=HEAD] [--] <manifiesto>...
//   git checkout [HEAD] -- <manifiesto>...
//   git reset [HEAD] [--] <manifiesto>...
// (las tres admiten -q). → { files } si es una de esas formas; { files, sides } con --ours o --theirs
// sobre un manifiesto; null si no.
// Sacar del stage (git restore --staged sin --worktree ni otra fuente, y git reset [HEAD] -- <rutas>) no
// cambia el árbol, así que tampoco deshace nada aprobado en settings*.json, rules/ o hooks/: pasa con
// cualquier archivo de configuración, solo o junto a otros (2026-12-14). Antes la única forma de sacar esos
// archivos del stage era git reset -q sin rutas, que saca todo. → { files, unstage: true }
const BACK = new Set(['restore', 'checkout', 'reset']);
const QUIET = new Set(['-q', '--quiet']);
function backToGit(g) {
  if (!BACK.has(g.sub)) return null;
  const dd = g.rest.indexOf('--');
  const before = dd >= 0 ? g.rest.slice(0, dd) : g.rest;
  const after = dd >= 0 ? g.rest.slice(dd + 1) : [];
  const words = [];
  let other = false;
  let staged = false;
  let worktree = false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i];
    if (!a.startsWith('-')) words.push(a);
    else if (QUIET.has(a)) continue;
    else if (g.sub !== 'restore') other = true;
    else if (a === '-s' || a === '--source') other = other || before[++i] !== 'HEAD';
    else if (!['--staged', '--worktree', '--source=HEAD', '-sHEAD'].includes(a) && !/^-[SW]+$/.test(a)) other = true;
    else {
      staged = staged || a === '--staged' || /^-[SW]*S/.test(a);
      worktree = worktree || a === '--worktree' || /^-[SW]*W/.test(a);
    }
  }
  // Antes de -- checkout y reset admiten solo HEAD; checkout sin -- no, porque una palabra puede ser
  // una rama. reset sin --: HEAD y las rutas, y una rama cuenta como una ruta que no es el manifiesto.
  const tree = words[0] === 'HEAD' ? 1 : 0;
  let paths;
  if (g.sub === 'restore') paths = [...words, ...after];
  else if (dd >= 0) {
    if (words.length > tree) other = true;
    paths = after;
  } else {
    if (g.sub === 'checkout') other = true;
    paths = words.slice(tree);
  }
  const files = paths.map((p) => toPath(g.dir, p));
  const unstage = !other && (g.sub === 'reset' || (g.sub === 'restore' && staged && !worktree));
  if (!files.length || !(files.every(manifestAt) || (unstage && files.some((f) => configRoot(f))))) return null;
  if (g.sub !== 'reset' && g.rest.some((a) => a === '--ours' || a === '--theirs')) return { files, sides: true };
  return other ? null : { files, unstage };
}

// Antes de devolver a git el contenido del árbol de un manifiesto, una copia en <.git común>/arnes/antes/
// (lib/ajustes.js keepCopy), si el archivo del árbol difiere de lo que quedaría. 2026-12-14: desde la 0.9.0
// una edición sin commitear del harness.json solo puede ser de la persona, y el modelo podría descartarla
// sin querer con un comando que el guard ya deja pasar. No pregunta y no niega por esto: una copia que no
// se pudo hacer no frena el comando. Solo las formas que tocan el árbol: git restore sin --staged (o con
// --worktree) y git checkout [HEAD] --; git restore --staged y git reset solo sacan del stage.
// Lo que quedaría: HEAD con --source=HEAD, con --staged --worktree o con checkout HEAD --; si no, el stage.
function keepBeforeBack(g, files) {
  const rest = g.rest.slice(0, g.rest.includes('--') ? g.rest.indexOf('--') : g.rest.length);
  let fromHead = false;
  if (g.sub === 'restore') {
    const short = rest.filter((a) => /^-[SW]+$/.test(a)).join('');
    const staged = rest.includes('--staged') || short.includes('S');
    const worktree = rest.includes('--worktree') || short.includes('W');
    if (staged && !worktree) return;
    fromHead = staged || rest.some((a, i) => a === '--source=HEAD' || a === '-sHEAD' || ((a === '-s' || a === '--source') && rest[i + 1] === 'HEAD'));
  } else if (g.sub === 'checkout') fromHead = rest.find((a) => !a.startsWith('-')) === 'HEAD';
  else return;
  const lf = (t) => t.replace(/\r\n/g, '\n');
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) continue;
      const root = path.dirname(path.dirname(file));
      const shown = git(root, ['show', `${fromHead ? 'HEAD' : ''}:./.claude/harness.json`]);
      if (shown.status !== 0) continue; // sin versión en git: el comando no tiene qué devolver
      const tree = fs.readFileSync(file);
      if (lf(tree.toString('utf8')) === lf(shown.stdout)) continue;
      ajustesLib.keepCopy(root, tree);
    } catch {
      /* la copia nunca frena el comando */
    }
  }
}

// ¿Alguno de esos archivos está en conflicto en el índice? Solo corre con un comando que devuelve el
// manifiesto a git: devolverlo en medio de un conflicto también se queda con un lado.
const unmergedAt = (dir, files) => lines(git(dir, ['ls-files', '-u', '--', ...files]).stdout).length > 0;

// La primera de esas rutas que es configuración de un proyecto sin init ni setup en curso, o null.
// holder: en vez de la configuración misma, la carpeta que la tiene. El almacén de lo aprobado
// (lib/configuracion.js storeRoot) cuenta siempre, también con init en curso (2026-12-14).
function liveConfig(list, dir, holder = false) {
  for (const p of list) {
    const abs = toPath(dir, p);
    const store = !holder && !configRoot(abs) && storeRoot(abs);
    const root = holder ? (holdsConfig(abs) ? (path.basename(abs) === '.claude' ? path.dirname(abs) : abs) : null) : configRoot(abs) || store;
    const home = root && configHome(root);
    if (home && (store || !prepAt(home, abs))) return p;
  }
  return null;
}

// ajuste.js del propio arnés nombra la configuración para proponer un cambio, y no la escribe: la abre
// solo con la respuesta de la persona (lib/configuracion.js AJUSTE).
const samePath = (a, b) => path.resolve(a).replace(/\\/g, '/').toLowerCase() === path.resolve(b).replace(/\\/g, '/').toLowerCase();
const isAjuste = (cmd, dir) => cmd.exe === 'node' && Boolean(cmd.args[0]) && [AJUSTE_JS, MANIFEST_JS].some((f) => samePath(toPath(dir, cmd.args[0]), f));

// Las preferencias de modelo y esfuerzo de la persona (lib/agentes.js prefsAt, …/arnes/agentes.json): por el
// shell solo se leen, en cualquier carpeta y también con init en curso, y no se borra ni se mueve la carpeta
// que las tiene. Si el modelo las escribiera, se daría el modelo que agentes.js check le negó (2026-12-14).
// La ruta se reconoce sin leer nada; solo un rm o un mv mira si la carpeta que nombra las tiene.
const holdsPrefs = (abs) => fs.existsSync(path.join(abs, 'arnes', 'agentes.json')) || (path.basename(abs).toLowerCase() === 'arnes' && fs.existsSync(path.join(abs, 'agentes.json')));
function judgePrefs(cmd, dir, reads, exe, gitSub) {
  const out = redirectTargets(cmd.args).find((t) => prefsAt(toPath(dir, t)));
  if (out) return `${cmd.raw} > ${out}: ${PREFS_WHY}`;
  const hit = reads ? null : namedPaths(cmd.args, exe, gitSub).find((p) => prefsAt(toPath(dir, p)));
  if (hit) return `${cmd.raw} ${hit}: ${PREFS_WHY}`;
  const holder = MOVERS.has(cmd.exe) ? namedPaths(cmd.args).find((p) => holdsPrefs(toPath(dir, p))) : null;
  return holder ? `${cmd.raw} ${holder}: tiene arnes/agentes.json, que ${PREFS_WHY}` : null;
}

function judgeConfig(cmd, dir, piece = { text: '' }, line = { readsOnly: false }) {
  const out = liveConfig(redirectTargets(cmd.args), dir);
  if (out) return `${cmd.raw} > ${out}: ${CONFIG_WHY}`;
  const g = cmd.exe === 'git' ? splitGit(cmd.args, dir) : null;
  const gitSub = g ? g.sub : '';
  const keeps = gitSub === 'stash' && STASH_KEEPS.has(g.rest.find((a) => !a.startsWith('-')) || '');
  const reads = g ? GIT_READS.has(gitSub) || keeps : (reader(cmd.exe, cmd.args) && (!LOOPS.has(cmd.exe) || line.readsOnly)) || isAjuste(cmd, dir);
  const back = g && !reads ? backToGit(g) : null;
  const ownBack = back ? back.files.filter(manifestAt) : [];
  if (back && liveConfig(back.files, g.dir)) return back.sides || (ownBack.length && unmergedAt(g.dir, ownBack)) ? `git ${gitSub}: ${SIDES}` : null;
  // El mensaje de un commit o el cuerpo de un MR que nombra la configuración no la toca.
  const texted = ['git', 'gh', 'glab'].includes(cmd.exe) && !expands(piece.text);
  const prefs = judgePrefs(cmd, dir, reads, texted ? cmd.exe : '', gitSub);
  if (prefs) return prefs;
  const hit = reads ? null : liveConfig(namedPaths(cmd.args, texted ? cmd.exe : '', gitSub), dir);
  if (hit) return `${cmd.raw} ${hit}: ${CONFIG_WHY}`;
  const holder = MOVERS.has(cmd.exe) ? liveConfig(namedPaths(cmd.args), dir, true) : null;
  return holder ? `${cmd.raw} ${holder}: borra o mueve una carpeta con configuración del proyecto, y sin ella el arnés se apaga. Si de verdad hace falta, lo corre la persona en su terminal.` : null;
}

// El commit que lleva configuración fuera de init o setup, en un repo del arnés (con manifiesto en el
// árbol o en HEAD). Mira git, no el proyecto cargado: así vale aunque el manifiesto ya no esté.
// Con un merge, un rebase o un cherry-pick en curso en ese checkout pasa: lo del stage vino de git o de
// ajuste.js resuelve, porque Edit, Write y el shell no escriben la configuración. En 9ad32965 (2026-12)
// el guard negó el commit que cerraba un merge y la sesión le pidió git a la persona (2026-12-14). Con
// una condición: cada harness.json que entra tiene que ser JSON y validar; uno con marcas de conflicto
// se niega y manda a resuelve.
const MARKS = `el .claude/harness.json que entra no es JSON o no valida (¿marcas de conflicto?): júntalo con node "${AJUSTE_JS}" resuelve, que deja el resultado en el stage, y vuelve a correr esto.`;
function judgeConfigCommit(dir, rest, what = 'git commit') {
  const top = git(dir, ['rev-parse', '--show-toplevel', '--absolute-git-dir']);
  if (top.status !== 0) return null;
  const [rootLine, gitDir] = lines(top.stdout);
  const root = path.resolve(rootLine);
  const home = configHome(root);
  if (!home) return null;
  const list = (extra) => {
    const r = git(root, ['diff', '--name-only', ...extra, '--', ...CONFIG_SPEC]);
    return r.status === 0 ? lines(r.stdout) : [];
  };
  const all = rest.includes('--all') || shortHas(rest, 'a');
  const loose = all ? list([]) : [];
  // Lo abierto no cuenta: todo con init o setup en curso, y lo aprobado con un ajuste (prepAt).
  const staged = [...new Set([...list(['--cached']), ...loose])];
  const files = staged.length && prepAt(home) ? staged.filter((f) => !prepAt(home, path.join(root, f))) : staged;
  if (!files.length) return null;
  // 2026-12-14: el motivo decía «la commitea la persona, que decide si queda», y la sesión se paraba
  // pidiéndole git. Ahora dice cómo seguir solo: sacar del stage esos archivos, que el guard deja pasar con
  // cualquier archivo de configuración (backToGit, unstage), y commitear lo demás; lo aprobado del
  // harness.json lo publica ship (lib/ajustes-git.js publish). Las rutas van en el comando, no aparte.
  const why = `${what} con configuración: git reset -q -- ${files.slice(0, 3).join(' ')} la saca del stage; commitea lo demás sin -a; lo aprobado viaja solo.`;
  if (!inProgress(gitDir)) return why;
  for (const rel of files.filter((f) => manifestAt(path.join(root, f)))) {
    // Con -a entra el del árbol; si no, el del stage (stage 0: uno en conflicto no lo tiene).
    let text = null;
    if (loose.includes(rel)) {
      try {
        text = fs.readFileSync(path.join(root, rel), 'utf8');
      } catch {
        /* borrado del árbol */
      }
    } else {
      const r = git(root, ['show', `:0:${rel}`]);
      if (r.status === 0) text = r.stdout;
      else if (unmergedAt(root, [rel])) return `${what}: ${MARKS}`;
    }
    if (text === null) return why;
    let data;
    try {
      data = JSON.parse(text.replace(/^﻿/, ''));
    } catch {
      return `${what}: ${MARKS}`;
    }
    if (validate(data).length) return `${what}: ${MARKS}`;
  }
  return null;
}

// ¿Hay un merge, un rebase o un cherry-pick en curso? Se mira en la carpeta de git de ese checkout (en un
// worktree, .git/worktrees/<nombre>/), no en la común: el de otro worktree no cuenta.
// Un git merge --squash también (2026-12-14): deja en el stage el harness.json que cambió el equipo, sin
// MERGE_HEAD, solo con SQUASH_MSG. Negarlo mandaba a sacarlo del stage, y ese cambio del equipo se perdía
// del commit. Con la misma condición que los demás: cada harness.json del stage parsea y valida.
const IN_PROGRESS = ['MERGE_HEAD', 'SQUASH_MSG', 'CHERRY_PICK_HEAD', 'REBASE_HEAD', 'rebase-merge', 'rebase-apply'];
function inProgress(gitDir) {
  return Boolean(gitDir) && IN_PROGRESS.some((f) => fs.existsSync(path.join(gitDir, f)));
}

// ---------- forbidden del manifiesto ----------

function variants(cmd) {
  const toks = [cmd.exe, ...cmd.args];
  const out = [toks];
  for (const r of RUNNERS) {
    if (r.every((w, i) => toks[i] === w)) {
      let i = r.length;
      while (toks[i] && toks[i].startsWith('-')) i++;
      out.push(toks.slice(i));
    }
  }
  return out;
}

// Un comando de afterBuild del workspace, tal cual, con su condición de base local cumplida: lo único
// de forbidden que pasa, porque build lo corre solo contra la base local del .env (docs/PLAN.md §8).
function fromAfterBuild(cmd, ws) {
  const ab = ws && ws.afterBuild;
  if (!ab || !ab.onlyIfLocalDb) return false;
  const toks = [cmd.exe, ...cmd.args];
  const same = (c) => {
    const want = tokenize(c);
    return want.length === toks.length && want.every((w, i) => (i === 0 ? toks[i].toLowerCase() === w.toLowerCase() : toks[i] === w));
  };
  return (ab.commands || []).some(same) && localDb(ws).ok;
}

function judgeForbidden(cmd, dir) {
  const { project, ws } = workspaceAt(dir);
  if (!project) return null;
  const list = ws ? ws.forbidden || [] : project.workspaces.flatMap((w) => w.forbidden || []);
  for (const f of list) {
    const want = tokenize(f);
    if (variants(cmd).some((v) => want.every((w, i) => (i === 0 ? v[i] && v[i].toLowerCase() === w.toLowerCase() : v[i] === w)))) {
      if (fromAfterBuild(cmd, ws)) return null;
      const where = `"${f}" está en forbidden de ${ws ? ws.name : project.name}`;
      if (touchesDatabase(f)) return `${where}: toca una base: lo corre la persona desde su terminal, sabiendo contra qué base apunta el .env.`;
      return `${where}: reescribe archivos en masa o es destructivo. Usa el comando equivalente sin efectos (por ejemplo, el lint del manifiesto sobre los archivos tocados).`;
    }
  }
  return null;
}

// ---------- recorrido ----------

// env: el .env que nombra la línea de afuera, para un bash -c o una sustitución, que leen sus variables.
function judge(text, dir, depth = 0, dialect = 'bash', env = null) {
  let cwd = dir;
  const all = [...pieces(text, dialect)];
  const line = { calm: !liveVar(text, dialect) && !expands(text), alone: all.length === 1, readsOnly: readsOnly(all, dir, dialect), blind: blindLine(all, text, dialect), dialect, env: env || namedEnv(text, dialect) };
  // Una sustitución de comando corre aunque esté en una asignación, entre comillas dobles o en un heredoc sin
  // comillas: se juzga como un comando más (2026-12-14: «c=$(cat .env); echo "$c"» pasaba).
  for (const inner of depth < 3 ? substitutions(text, dialect) : []) {
    const why = judge(inner, dir, depth + 1, dialect, line.env);
    if (why) return why;
  }
  for (let n = 0; n < all.length; n++) {
    const piece = all[n];
    const cmd = command(piece.text, dialect);
    if (!cmd) continue;
    // ¿Todo lo que recibe la salida de este comando por tubería solo da forma a nombres?
    let namesOnly = piece.sep === '|';
    for (let j = n; namesOnly && j < all.length && all[j].sep === '|'; j++) {
      const next = all[j + 1] && command(all[j + 1].text, dialect);
      namesOnly = Boolean(next && NAMERS.has(next.exe) && PLAIN.test(all[j + 1].text) && !FROM_INPUT.test(all[j + 1].text));
    }
    if (CD.has(cmd.exe)) {
      const target = cmd.args.find((a) => !a.startsWith('-') && a.toLowerCase() !== '/d');
      if (target && target !== '-') cwd = toPath(cwd, target);
      continue;
    }
    const nested = depth < 3 ? nestedCommand(cmd) : null;
    if (nested) {
      const why = judge(nested.text, cwd, depth + 1, nested.dialect, line.env);
      if (why) return why;
      continue;
    }
    const why = judgeBlind(cmd, piece, cwd, line) || judgeSecrets(cmd, piece, cwd, namesOnly, line) || judgeConfig(cmd, cwd, piece, line) || judgeForbidden(cmd, cwd) || (cmd.exe === 'git' ? judgeGit(cmd.args, cwd) : null);
    if (why) return why;
  }
  return null;
}

module.exports = { judge, suspicious };

if (require.main === module) {
  run('guard', (input) => {
    const text = input.tool_input && input.tool_input.command;
    if (!text) return null;
    const why = judge(text, path.resolve(input.cwd || process.cwd()), 0, input.tool_name === 'PowerShell' ? 'powershell' : 'bash');
    return why ? deny(`arnes guard: ${why}`) : null;
  });
}
