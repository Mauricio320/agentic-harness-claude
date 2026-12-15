'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const h = require('./helpers.js');

const PLAN = `# Plan: CRUD de talleres

Issue: #7 · Aprobado: 2026-10-21

## Criterios de aceptación
- C1 [literal] listar talleres
- C2 [inferido] el front muestra la tabla

## Workspaces y orden
1. api: endpoints y servicio
2. front: la vista de talleres

## Archivos previstos
- api/src/talleres/talleres.controller.ts
- api/src/talleres/dto/crear-taller.dto.ts
- front/src/app/talleres/page.tsx
`;

function folder() {
  const root = h.tmp('build');
  h.repo(path.join(root, 'api'), {
    '.claude/harness.json': h.repoManifest('api', h.workspace({
      name: 'api', commands: { typecheck: ['npx tsc --noEmit'], lint: 'npx eslint {files}', test: 'npx jest {specs}' }, specPattern: '{dir}/{name}.spec.ts',
      riskPaths: ['src/auth/**'], forbidden: ['npm run acl:sync'], conventions: [{ id: 'x', pattern: 'x', message: 'm' }],
    })),
    '.claude/rules/siempre.md': '---\ndescription: d\n---\nCapas del back.\n',
    '.claude/rules/dto.md': '---\npaths: ["src/**/dto/**"]\n---\nDTOs con class-validator.\n',
    '.claude/rules/tests.md': "---\npaths:\n  - '**/*.spec.ts'\n---\nEstándar de tests.\n",
    '.claude/rules/migraciones.md': '---\npaths: ["prisma/**"]\n---\nNo aplica.\n',
  });
  h.repo(path.join(root, 'front'), { '.claude/harness.json': h.repoManifest('front', h.workspace({ name: 'front' })) });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'c', repos: [{ path: 'api', contract: { provides: ['src/**/dto/**'] } }, { path: 'front', contract: { consumes: ['src/**'] } }] }));
  h.write(root, '.tmp/harness/plan.md', PLAN);
  return root;
}

const build = (cwd, args) => h.run('build.js', args, { cwd });
const read = (root, name) => fs.readFileSync(path.join(root, '.tmp', 'harness', 'build', name), 'utf8');

test('input del dev: comandos, riesgo, forbidden, convenciones, reglas que aplican con su texto y el plan de su workspace', () => {
  const root = folder();
  const r = build(root, ['input', '--ws', 'api']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /api: 2 archivo\(s\), 2 regla\(s\) que aplican/);
  const md = read(root, 'api-input.md');
  for (const re of [
    /- typecheck: `npx tsc --noEmit`\n- lint: `npx eslint \{files\}`\n- test: `npx jest \{specs\}`/,
    /- convenciones, antes de entregar: `node ".*\/scripts\/conventions\.js" --ws api <tus archivos>`/,
    /riskPaths: src\/auth\/\*\*/,
    /forbidden, nunca los corras: `npm run acl:sync`/,
    /- src\/talleres\/talleres\.controller\.ts\n- src\/talleres\/dto\/crear-taller\.dto\.ts\n/,
    /#### .*siempre\.md · siempre\nCapas del back\./,
    /#### .*dto\.md · paths src\/\*\*\/dto\/\*\* · aplica a src\/talleres\/dto\/crear-taller\.dto\.ts\nDTOs con class-validator\./,
    /No aplican a lo tocado: migraciones\.md \(paths prisma\/\*\*\), tests\.md \(paths \*\*\/\*\.spec\.ts\)\./,
    /1\. api: endpoints y servicio/,
    /- C1 \[literal\] listar talleres/,
  ]) assert.match(md, re);
  assert.doesNotMatch(md, /front\/src\/app|Contrato del back/, 'la ruta del front no va');
  assert.match(md, /- C2 \[inferido\] el front muestra la tabla/, 'una palabra suelta como "front" no recorta el plan');
});

test('input del front: el contrato textual del back, o el aviso de que falta', () => {
  const root = folder();
  let r = build(root, ['input', '--ws', 'front']);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /aviso: front consume un contrato y no hay/);
  assert.match(read(root, 'front-input.md'), /## Contrato del back\n\nFalta: no hay/);
  h.write(root, '.tmp/harness/build/contrato.md', '## Contrato resultante\nGET /talleres · response: Taller[]\n');
  r = build(root, ['input', '--ws', 'front']);
  assert.equal(r.stderr, '');
  const md = read(root, 'front-input.md');
  assert.match(md, /--- contrato del back ---\n## Contrato resultante\nGET \/talleres · response: Taller\[\]\n--- fin del contrato ---/);
  assert.match(md, /- src\/app\/talleres\/page\.tsx/);
  assert.doesNotMatch(md, /api\/src\/talleres/, 'las rutas del back no van');
});

test('el plan del front conserva lo que dice de la api con palabras, y solo se van las líneas con rutas del back', () => {
  const root = folder();
  h.write(root, '.tmp/harness/plan.md', [
    '# Plan: CRUD de talleres', '',
    '## Workspaces y orden',
    '1. api: el endpoint GET /talleres',
    '2. front: la vista de talleres, que consume el endpoint de la api con el cliente de siempre', '',
    '## Archivos previstos',
    '- api/src/talleres/talleres.controller.ts',
    '- front/src/app/talleres/page.tsx: llama a la api', '',
  ].join('\n'));
  assert.equal(build(root, ['input', '--ws', 'front']).status, 0);
  const md = read(root, 'front-input.md');
  assert.match(md, /2\. front: la vista de talleres, que consume el endpoint de la api con el cliente de siempre/);
  assert.match(md, /1\. api: el endpoint GET \/talleres/, 'el orden de los workspaces también le sirve al front');
  assert.match(md, /- front\/src\/app\/talleres\/page\.tsx: llama a la api/);
  assert.doesNotMatch(md, /talleres\.controller\.ts/);
});

test('archivos previstos: los de la raíz del repo cuentan, y uno sin prefijo que está en los dos repos no se asigna a ninguno', () => {
  const root = folder();
  for (const r of ['api', 'front']) h.write(root, `${r}/src/index.ts`, 'x\n');
  h.write(root, 'api/Dockerfile', 'FROM node\n');
  h.write(root, '.tmp/harness/plan.md', [
    '# Plan: Talleres', '',
    '## Archivos previstos',
    '- front/middleware.ts: el guard de la ruta',
    '- `Dockerfile`',
    '- src/index.ts', '',
  ].join('\n'));
  let r = build(root, ['input', '--ws', 'front']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^aviso: el plan nombra src\/index\.ts sin el repo delante, y está en más de un repo o en ninguno; no se lo asigno a front/m);
  let md = read(root, 'front-input.md');
  assert.match(md, /## Archivos previstos en el plan\n\n- middleware\.ts\n\nSin asignar: el plan nombra src\/index\.ts sin el repo delante/, 'middleware.ts, en la raíz del front');
  r = build(root, ['input', '--ws', 'api']);
  md = read(root, 'api-input.md');
  assert.match(md, /## Archivos previstos en el plan\n\n- Dockerfile\n\nSin asignar: el plan nombra src\/index\.ts/, 'el Dockerfile está solo en la api, sin duda; el repetido no se asigna');
});

test('input del test-writer: los archivos con la ruta de su spec y las reglas de los specs', () => {
  const root = folder();
  const r = build(root, ['input', '--ws', 'api', '--para', 'test-writer', '--files', 'src/talleres/talleres.service.ts']);
  assert.equal(r.status, 0, r.stderr);
  const md = read(root, 'api-test-writer-input.md');
  assert.match(md, /^# Entrada de arnes:test-writer · api/);
  assert.match(md, /- src\/talleres\/talleres\.service\.ts → src\/talleres\/talleres\.service\.spec\.ts/);
  assert.match(md, /#### .*tests\.md · paths \*\*\/\*\.spec\.ts · aplica a src\/talleres\/talleres\.service\.spec\.ts\nEstándar de tests\./);
  assert.match(md, /convenciones, antes de entregar: `node "\S+\/conventions\.js" --ws api <tus archivos>`/, 'el test-writer también corre las convenciones sobre sus specs');
  assert.doesNotMatch(md, /## Pruebas de integración/);
});

test('input del test-writer con --integracion: dice que el plan las pide y trae sus líneas del plan', () => {
  const root = folder();
  h.write(root, '.tmp/harness/plan.md', '# Plan: talleres\n\n## Criterios de aceptación\n- C1 [literal] se crea un taller\n- C2 [inferido] una prueba de integración cubre el rollback del taller\n');
  const r = build(root, ['input', '--ws', 'api', '--para', 'test-writer', '--integracion', '--files', 'src/talleres/talleres.service.ts']);
  assert.equal(r.status, 0, r.stderr);
  const md = read(root, 'api-test-writer-input.md');
  assert.match(md, /## Pruebas de integración\n\nEl plan pide pruebas de integración para estos archivos, no specs unitarios\./);
  assert.match(md, /Lo que dice el plan:\n> - C2 \[inferido\] una prueba de integración cubre el rollback del taller/);
  assert.doesNotMatch(md, /> - C1/);
  assert.equal(build(root, ['input', '--ws', 'api', '--integracion']).status, 2, '--integracion solo va con el test-writer');
});

test('input del test-writer trae el código de cada archivo hasta el tope; el del dev, el CLAUDE.md sin frontmatter', () => {
  const root = folder();
  h.write(root, 'api/src/talleres/talleres.service.ts', 'export class TalleresService {\r\n  listar() {}\r\n}\r\n');
  h.write(root, 'api/src/grande.ts', Array.from({ length: 401 }, (_, i) => `const x${i} = ${i};`).join('\n'));
  let r = build(root, ['input', '--ws', 'api', '--para', 'test-writer', '--files', 'src/talleres/talleres.service.ts', '--files', 'src/grande.ts', '--files', 'src/no-existe.ts']);
  assert.equal(r.status, 0, r.stderr);
  const md = read(root, 'api-test-writer-input.md');
  assert.match(md, /## El código de cada archivo\n\n### src\/talleres\/talleres\.service\.ts\n\n````\nexport class TalleresService \{\n {2}listar\(\) \{\}\n\}\n````/);
  assert.match(md, /### src\/grande\.ts\n\nTiene 401 líneas, más que el tope de 400: léelo entero con Read\./);
  assert.match(md, /### src\/no-existe\.ts\n\nNo se pudo leer: ábrelo con Read\./);
  assert.doesNotMatch(md, /const x400/);

  h.write(root, 'api/CLAUDE.md', '---\ndescription: reglas\n---\n# api\n\nNada de lógica en los controladores.\n');
  r = build(root, ['input', '--ws', 'api']);
  assert.equal(r.status, 0, r.stderr);
  const dev = read(root, 'api-input.md');
  assert.match(dev, /## CLAUDE\.md del workspace\n\n### .*api\/CLAUDE\.md\n\n# api\n\nNada de lógica en los controladores\./);
  assert.doesNotMatch(dev, /description: reglas/);
  assert.match(read(root, 'api-input.md'), /CLAUDE\.md del workspace/);
  assert.match(build(root, ['input', '--ws', 'front']).status === 0 && read(root, 'front-input.md'), /No hay CLAUDE\.md en el workspace\./);
});

// 2026-12-15, H25 (sesión fc8c2e3f): el arreglo típico cambia un archivo que ya tenía spec, y nadie
// pedía un caso nuevo. La entrada lo trae aparte, con el diff contra el base y el spec que ya existe.
test('input del test-writer con --cambiados: el código que cambió, con su diff contra el base y la ruta del spec que ya existe', () => {
  const root = folder();
  const api = path.join(root, 'api');
  h.write(api, 'src/talleres/talleres.service.ts', 'export const cupo = (n) => n > 30;\n');
  h.write(api, 'src/talleres/talleres.service.spec.ts', "it('cupo', () => {});\n");
  h.write(api, 'src/largo.ts', Array.from({ length: 450 }, (_, i) => `const x${i} = ${i};`).join('\n') + '\n');
  h.write(api, 'src/largo.spec.ts', "it('largo', () => {});\n");
  const base = h.commitAll(api);
  h.write(api, 'src/talleres/talleres.service.ts', 'export const cupo = (n) => n >= 30;\n');
  h.write(api, 'src/largo.ts', Array.from({ length: 450 }, (_, i) => `const y${i} = ${i};`).join('\n') + '\n');
  h.write(api, 'src/nuevo.ts', 'export const n = 1;\n');
  h.commitAll(api, 'otro commit');
  let r = build(root, ['input', '--ws', 'api', '--para', 'test-writer', '--base', base, '--files', 'src/nuevo.ts', '--cambiados', 'src/talleres/talleres.service.ts', '--cambiados', 'src/largo.ts']);
  assert.equal(r.status, 0, r.stderr);
  let md = read(root, 'api-test-writer-input.md');
  assert.match(md, /## Archivos para spec\n\nspecPattern: \{dir\}\/\{name\}\.spec\.ts\n- src\/nuevo\.ts → src\/nuevo\.spec\.ts\n/);
  assert.match(md, /## Código que cambió: agrega a su spec el caso que falla sin el cambio\n\nEstos archivos ya existían y ya tienen spec\. Agrega a ese spec el caso que falla sin el cambio y pasa con él; no lo reescribas ni ordenes los casos que tiene\. Si el cambio no cambia lo que el código hace \(un refactor, un renombre, un texto que ninguna prueba debe fijar\), no agregues nada y dilo en tu reporte: «sin caso nuevo: <por qué>»\.\n\nAl terminar, comprueba tu caso con `node "[^"]+\/test-red\.js" --ws api`: [^\n]+\n\n- src\/talleres\/talleres\.service\.ts → su spec: src\/talleres\/talleres\.service\.spec\.ts\n- src\/largo\.ts → su spec: src\/largo\.spec\.ts\n/);
  assert.match(md, /### src\/talleres\/talleres\.service\.ts, contra el base\n\n````diff\n[\s\S]*\n-export const cupo = \(n\) => n > 30;\n\+export const cupo = \(n\) => n >= 30;\n````/, 'el diff contra el base que se pasó, aunque ya esté commiteado');
  assert.match(md, /### src\/largo\.ts, contra el base\n\n````diff\n[\s\S]*\n… diff truncado en 400 líneas: lee el archivo entero\n````/, 'el mismo tope de líneas que el contenido');
  assert.ok(md.indexOf('## El código de cada archivo') < md.indexOf('## Código que cambió'), 'el código de los nuevos va antes');
  assert.doesNotMatch(md.slice(md.indexOf('## El código de cada archivo'), md.indexOf('## Código que cambió')), /talleres\.service\.ts/, 'el cambiado no va entero: va su diff');
  assert.match(md, /#### .*tests\.md · paths \*\*\/\*\.spec\.ts · aplica a .*src\/talleres\/talleres\.service\.spec\.ts/, 'las reglas de su spec también');
  assert.match(r.stdout, /^api: 3 archivo\(s\)/m);

  r = build(root, ['input', '--ws', 'api', '--para', 'test-writer', '--base', base, '--cambiados', 'src/talleres/talleres.service.ts']);
  assert.equal(r.status, 0, r.stderr);
  md = read(root, 'api-test-writer-input.md');
  assert.doesNotMatch(md, /## Archivos para spec|## El código de cada archivo/, 'solo cambiados: sin las secciones de los nuevos');
  assert.match(md, /## Código que cambió/);
});

test('usos inválidos → 2', () => {
  const root = folder();
  for (const args of [[], ['input'], ['otro', '--ws', 'api'], ['input', '--ws', 'nadie'], ['input', '--ws', 'api', '--para', 'x'], ['input', '--ws', 'api', '--para', 'test-writer'], ['input', '--ws', 'api', '--files', 'a.ts'], ['input', '--ws', 'api', '--cambiados', 'a.ts'], ['input', '--ws', 'api', '--base', 'HEAD']]) {
    assert.equal(build(root, args).status, 2, args.join(' '));
  }
});

// 2026-12-14, H22: api-informes es Maven, sin package.json; «levanta la app» falló 8 veces con «decláralo en
// commands.app», y nadie lo declaró. El mensaje dice cómo proponerlo una vez, y aprobado queda para siempre.
test('app sin commands.app ni script de package.json: propone una vez el ajuste que agrega commands.app', () => {
  const dir = h.tmp('build-maven');
  h.repo(dir, { 'pom.xml': '<project/>\n', '.claude/harness.json': h.repoManifest('informes', h.workspace({ name: 'informes', stack: 'java-maven' })) });
  const r = build(dir, ['app', '--ws', 'informes', '--dry']);
  assert.equal(r.status, 1, r.stderr);
  const said = r.stdout.trim();
  assert.match(said, /^informes: no sé cómo se levanta/);
  assert.match(said, /propón una vez commands\.app con node ".*\/ajuste\.js" propone --archivo ".*\.claude\/harness\.json" --detalle "<qué cambia y por qué>"/);
  assert.match(said, /aprobado, vale para todas las sesiones/);
  assert.doesNotMatch(said, /package\.json no trae/, 'no tiene package.json');
});

// 2026-12-14, revisión: en una carpeta, un repo sin manifiesto no tiene a qué proponerle commands.app, y el
// mensaje nuevo se caía leyendo su manifiesto (TypeError). Lo primero es adoptarlo.
test('app en un repo de la carpeta sin adoptar: dice que se adopta primero, sin caerse', () => {
  const root = h.tmp('build-sin-adoptar');
  h.repo(path.join(root, 'api'), { '.claude/harness.json': h.repoManifest('api', h.workspace({ name: 'api' })), 'src/a.ts': 'a\n' });
  h.repo(path.join(root, 'informes'), { 'pom.xml': '<project/>\n' });
  h.write(root, '.claude/harness.json', h.manifestJson({ version: 1, name: 'carpeta', repos: [{ path: 'api' }, { path: 'informes' }] }));
  const r = build(root, ['app', '--ws', 'informes', '--dry']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stderr, /TypeError/);
  assert.match(r.stdout.trim(), /^informes: no sé cómo se levanta, y el repo no está adoptado: \/arnes:init lo adopta, y ahí va commands\.app$/);
});
