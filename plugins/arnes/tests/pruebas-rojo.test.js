'use strict';
// Lo que dicen la skill verify y los agentes sobre las pruebas que fallan sin el cambio (etapa 5, pasos
// 5.3 y 5.5, 2026-12-15, sesión fc8c2e3f), dentro de sus topes de líneas (docs/PLAN.md §6.3 y §6.4).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const text = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const lines = (t) => t.split('\n').length - (t.endsWith('\n') ? 1 : 0);

test('la skill verify describe el test-writer del código que cambió, el paso en rojo y la única devolución, sin crecer', () => {
  const t = text('skills/verify/SKILL.md');
  assert.ok(lines(t) <= 48, `la skill verify no crece: ${lines(t)} líneas`);
  assert.match(t, /código que cambió con su spec sin tocar/);
  assert.match(t, /paso en rojo \(qué archivos cambiados tienen una prueba que falla sin el cambio; nunca pone rojo\)/);
  assert.match(t, /un spec que pasa también sin el cambio \(vuelve una sola vez\)/);
  assert.match(t, /--sin-caso "<archivo>: <por qué>"/);
});

test('el test-writer agrega el caso al spec que ya existe, sin reescribirlo, o dice «sin caso nuevo»; no pasa de 120 líneas', () => {
  const t = text('agents/test-writer.md');
  assert.ok(lines(t) <= 120, `${lines(t)} líneas`);
  assert.match(t, /# Entrada\n[\s\S]*«Código que cambió», el código que ya existía y cambió: la ruta del spec que ya tiene y su diff contra el base/);
  assert.match(t, /\*\*Código que cambió:\*\* agrega a su spec el caso que falla sin el cambio y pasa con él\. No reescribas ese spec ni ordenes los casos que tiene\./);
  assert.match(t, /responde `sin caso nuevo: <por qué>`/);
  assert.match(t, /### Specs\n[\s\S]*- <archivo que cambió> → sin caso nuevo: <por qué>\n/);
});

test('el revisor lee primero los specs que pasan sin el cambio o no corrieron, y cada ejemplo dice qué test lo afirma; la lista cerrada no crece; no pasa de 120 líneas', () => {
  const t = text('agents/reviewer.md');
  assert.ok(lines(t) <= 120, `${lines(t)} líneas`);
  assert.match(t, /Empieza por los specs que el paso en rojo dejó en `pasa sin el cambio` o `no corrió en el base`: por cada uno, un posible defecto de lógica con la línea que afirma el mock, o nada\./);
  assert.match(t, /Cada ejemplo que toque código con spec dice qué test lo afirma \(`archivo:línea`\) o `⚠️ sin prueba`\./);
  assert.match(t, /- E1 <ejemplo>: test `spec:línea` \| ⚠️ sin prueba/);
  const lista = t.slice(t.indexOf('Genéricos del arnés:'), t.indexOf('Del repo:'));
  assert.deepEqual(lista.match(/^\d+\. /gm), ['1. ', '2. ', '3. ', '4. ', '5. ', '6. ']);
  for (const regla of [/primero los archivos con bloqueantes/, /los bloqueantes antes que las sugerencias/, /un archivo sin nada no se lista/, /`Sin hallazgos\.`/]) assert.match(t, regla, 'el orden del reporte sigue entero');
});

test('la skill ship pone la línea de pruebas en la pregunta del push', () => {
  assert.match(text('skills/ship/SKILL.md'), /la línea `pruebas:` de cada repo, con lo que quedó sin demostrar y su porqué/);
});
