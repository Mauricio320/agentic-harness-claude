'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const tl = require('../scripts/lib/timeline.js');
const h = require('./helpers.js');

function repo() {
  const dir = h.tmp('plan-guard');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n', 'README.md': 'x\n' });
  return dir;
}

const edit = (cwd, file, tool = 'Edit') => h.hook('plan-guard', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file }, cwd });
const denied = (r) => r.out && r.out.hookSpecificOutput.permissionDecision === 'deny';
const reason = (r) => r.out.hookSpecificOutput.permissionDecisionReason;
const note = (dir, entry) => tl.append(dir, entry);
const person = (dir, text = 'apruebo') => h.hook('prompt-context', { hook_event_name: 'UserPromptSubmit', prompt: text, cwd: dir });
const planState = (dir, args) => h.run('plan-state.js', args, { cwd: dir });

test('sin plan: niega escribir código del workspace, con Edit o con Write, y dice cómo seguir', () => {
  const dir = repo();
  for (const [file, tool] of [['src/a.ts', 'Edit'], [path.join(dir, 'src', 'nuevo.ts'), 'Write']]) {
    const r = edit(dir, file, tool);
    assert.ok(denied(r), file);
    assert.match(reason(r), /^arnes guard: no hay plan aprobado \(esta corrida no tiene plan\): carga \/arnes:plan, o \/arnes:plan --trivial si el cambio es mínimo/);
  }
  assert.match(reason(edit(dir, 'src/a.ts')), /src\/a\.ts es código de api\./);
});

test('con el plan escrito sin aprobar niega; con el plan aprobado permite; después de ship, otra vez niega', () => {
  const dir = repo();
  note(dir, { event: 'start', stage: 'plan' });
  assert.match(reason(edit(dir, 'src/a.ts')), /el plan todavía no está escrito/);
  note(dir, { event: 'end', stage: 'plan', result: 'ok' });
  assert.match(reason(edit(dir, 'src/a.ts')), /el plan está escrito y espera la aprobación de la persona/);
  person(dir);
  assert.equal(planState(dir, ['approve']).status, 0);
  assert.equal(edit(dir, 'src/a.ts').out, null, 'plan aprobado');
  note(dir, { event: 'end', stage: 'ship', result: 'fail' });
  assert.equal(edit(dir, 'src/a.ts').out, null, 'un ship que no entregó no cierra la corrida');
  note(dir, { event: 'end', stage: 'ship', result: 'ok' });
  assert.ok(denied(edit(dir, 'src/a.ts')), 'la corrida entregada pide un plan nuevo');
});

test('después de entregar, retocar lo que el issue entregó no pide plan; otro archivo sí, y lo dice', () => {
  const dir = repo();
  for (const e of [{ event: 'start', stage: 'plan' }, { event: 'end', stage: 'plan', result: 'ok' }, { event: 'note', stage: 'plan', result: 'aprobado' }]) note(dir, e);
  note(dir, { event: 'end', stage: 'ship', result: 'ok', entregados: { api: ['src/a.ts', 'src/categorias.tsx'] } });
  assert.equal(edit(dir, 'src/categorias.tsx').out, null, 'retoque de lo entregado');
  assert.equal(edit(dir, path.join(dir, 'src', 'a.ts')).out, null, 'con la ruta absoluta también');
  assert.equal(tl.read(dir).filter((e) => e.result === 'retoque').length, 1, 'el retoque se anota una vez');
  const r = edit(dir, 'src/otro.ts', 'Write');
  assert.ok(denied(r));
  // 2026-12-14, H17: «carga /arnes:plan» se leía como el ciclo completo, y en los retoques de academico hubo
  // 5 ediciones negadas. La regla se queda; el motivo dice que lo chico va por el carril corto, que se aprueba solo.
  assert.equal(reason(r), 'arnes guard: el plan ya se entregó y solo se retoca lo que entregó en api (src/a.ts, src/categorias.tsx); src/otro.ts es un pedido nuevo: si es chico, va por el carril corto de /arnes:plan, que se aprueba solo.');
  assert.equal(tl.planState(tl.read(dir)).delivered, true);
  // El Stop dice lo mismo con el plan entregado (whyNoPlan, 2026-12-14).
  assert.equal(require('../scripts/hooks/plan-guard.js').whyNoPlan(tl.planState(tl.read(dir))), 'el plan se entregó: lo nuevo y chico va al carril corto, que se aprueba solo');
  note(dir, { event: 'start', stage: 'plan' });
  assert.ok(denied(edit(dir, 'src/a.ts')), 'un plan nuevo sin aprobar no deja retocar');
});

test('lo que no es código, lo de .claude o .tmp, fuera de todo workspace o sin manifiesto, no se juzga', () => {
  const dir = repo();
  for (const f of ['README.md', 'docs/nota.md', '.claude/commands/x.md', '.tmp/harness/plan.md']) {
    assert.equal(edit(dir, f, 'Write').out, null, f);
  }
  assert.equal(edit(dir, path.join(h.tmp('fuera'), 'x.ts')).out, null);
  const sin = h.tmp('plan-sin');
  h.repo(sin, { 'a.ts': 'a\n' });
  assert.equal(edit(sin, 'a.ts').out, null);
});

test('la configuración del proyecto solo se escribe con init o setup en curso, aunque haya plan aprobado', () => {
  const dir = repo();
  const config = ['.claude/harness.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/rules/x.md', '.claude/hooks/viejo.js'];
  for (const f of config) {
    const r = edit(dir, f, 'Write');
    assert.ok(denied(r), f);
    assert.match(reason(r), /es configuración del proyecto .*: no la escribas sin que la persona lo apruebe, tampoco con un plan aprobado\. Léela con Read o con node "[^"]+manifest\.js" show <archivo>\. Para cambiarla usa node "[^"]+ajuste\.js": propone/);
    assert.match(reason(r), /Con su sí, aprueba lo guarda sin tocar el archivo/);
    assert.doesNotMatch(reason(r), /el arnés la lleva solo/);
  }
  assert.ok(denied(edit(dir, path.join(dir, '.claude', 'harness.json'))), 'con ruta absoluta');
  note(dir, { event: 'start', stage: 'plan' });
  note(dir, { event: 'note', stage: 'plan', result: 'aprobado' });
  assert.equal(edit(dir, 'src/a.ts').out, null, 'el código pasa con el plan aprobado');
  assert.ok(denied(edit(dir, '.claude/harness.json')), 'la configuración no');
  note(dir, { event: 'start', stage: 'init' });
  for (const f of config) assert.equal(edit(dir, f, 'Write').out, null, `init en curso: ${f}`);
  note(dir, { event: 'end', stage: 'init', result: 'ok' });
  assert.ok(denied(edit(dir, '.claude/harness.json')), 'init terminado');
  note(dir, { event: 'start', stage: 'init' });
  assert.equal(edit(dir, '.claude/harness.json').out, null, 'init sin fin sigue en curso para las correcciones');
  note(dir, { event: 'start', stage: 'plan' });
  assert.ok(denied(edit(dir, '.claude/harness.json')), 'el plan que empieza después cierra init');
  const fuera = h.tmp('plan-guard-fuera');
  h.repo(fuera, { 'a.ts': 'a\n' });
  for (const f of ['.claude/harness.json', '.claude/settings.json']) assert.equal(edit(fuera, f, 'Write').out, null, `fuera de un proyecto del arnés: ${f}`);
});

test('con el manifiesto borrado del árbol, nada se escribe en el repo ni se recrea, hasta que se commitee el borrado', () => {
  const dir = repo();
  fs.rmSync(path.join(dir, '.claude', 'harness.json'));
  const r = edit(dir, 'src/a.ts');
  assert.match(reason(r), /falta la configuración del arnés en .*: está en el último commit y no en el árbol/);
  // 2026-12-14: el modelo la devuelve él mismo, con un comando que el guard deja pasar; antes se lo
  // pedía a la persona (57995e1b, c97beca0).
  const restore = reason(r).match(/Devuélvela con (git -C "[^"]+" restore \.claude\/harness\.json) y sigue/);
  assert.ok(restore, reason(r));
  assert.doesNotMatch(reason(r), /pídele a la persona/);
  const guard = h.hook('guard', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: restore[1] }, cwd: dir });
  assert.equal(guard.out, null, `el guard deja pasar ${restore[1]}`);
  assert.ok(denied(edit(dir, 'README.md')), 'tampoco lo que no es código: sin manifiesto no se sabe qué es');
  assert.ok(denied(edit(dir, '.claude/harness.json', 'Write')), 'recrearlo distinto tampoco');
  assert.equal(edit(dir, '.tmp/harness/plan.md', 'Write').out, null);
  h.git(dir, 'add', '-A');
  h.git(dir, 'commit', '-q', '-m', 'la persona quita el arnés');
  assert.equal(edit(dir, 'src/a.ts').out, null, 'con el borrado commiteado, el repo ya no es del arnés');
});

test('en un worktree enlazado de un repo que no versiona su manifiesto, que le falte no es que se haya ido', () => {
  const dir = h.tmp('plan-guard-sin-versionar');
  h.repo(dir, { '.gitignore': '.tmp/\n.claude/worktrees/\n.claude/harness.json\n', 'src/a.ts': 'a\n' });
  h.write(dir, '.claude/harness.json', h.repoManifest('api'));
  const wt = h.nativeWorktree(dir, 'x');
  assert.ok(!fs.existsSync(path.join(wt, '.claude', 'harness.json')), 'el worktree nace sin él');
  for (const f of ['src/a.ts', 'README.md']) {
    const r = edit(wt, path.join(wt, f));
    assert.doesNotMatch(denied(r) ? reason(r) : '', /falta la configuración/, f);
  }
  assert.match(reason(edit(wt, path.join(wt, 'src', 'a.ts'))), /no hay plan aprobado/, 'se lee el del checkout principal, y el plan sigue mandando');
});

test('el dev aislado en su worktree usa el plan del checkout que lo lanzó; un worktree de agente sin registro, ninguno', () => {
  const dir = repo();
  h.git(dir, 'checkout', '-q', '-b', 'feature/x');
  const wt = h.isolatedDev(dir, 'a1');
  const suelto = path.join(dir, '.claude', 'worktrees', 'agent-b2');
  h.git(dir, 'worktree', 'add', '-q', '-b', 'worktree-agent-b2', suelto);
  assert.ok(denied(edit(wt, path.join(wt, 'src', 'a.ts'))), 'sin plan en el checkout principal');
  note(dir, { event: 'start', stage: 'plan' });
  note(dir, { event: 'end', stage: 'plan', result: 'ok' });
  person(dir);
  assert.equal(planState(dir, ['approve']).status, 0);
  assert.equal(edit(wt, path.join(wt, 'src', 'a.ts')).out, null);
  assert.ok(denied(edit(suelto, path.join(suelto, 'src', 'a.ts'))), 'sin registro no se sabe de qué corrida es: falla cerrado');
});

test('plan-state approve: solo con el plan escrito y una respuesta de la persona después', () => {
  const dir = repo();
  assert.equal(planState(dir, ['approve']).status, 1, 'sin plan');
  note(dir, { event: 'start', stage: 'plan' });
  let r = planState(dir, ['approve']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /el plan no está escrito todavía/);
  person(dir, 'antes de escribirlo');
  note(dir, { event: 'end', stage: 'plan', result: 'ok' });
  r = planState(dir, ['approve']);
  assert.equal(r.status, 1, 'la respuesta tiene que llegar después de escrito el plan');
  assert.match(r.stderr, /la aprobación tiene que venir de la persona/);
  note(dir, { event: 'note', stage: 'turno', result: 'respuesta' });
  assert.equal(planState(dir, ['approve']).status, 1, 'una nota sin el hash del texto, de otra versión o escrita a mano, no aprueba');
  note(dir, { event: 'note', stage: 'turno', result: 'respuesta', origen: 'composer', hash: 'a'.repeat(64), marcas: true });
  assert.equal(planState(dir, ['approve']).status, 1, 'una respuesta con marcas de tareas o de agentes tampoco');
  person(dir);
  assert.equal(planState(dir, ['approve']).status, 0);
  assert.equal(planState(dir, ['status']).status, 0);
  const t = h.run('lib/timeline.js', ['note', 'plan', '--result', 'aprobado'], { cwd: dir });
  assert.equal(t.status, 2, 'la nota aprobado no se escribe a mano');
  assert.match(t.stderr, /la anota plan-state\.js approve/);
});

test('plan-state trivial: solo si el último mensaje de la persona fue /arnes:plan --trivial; escribe el plan y lo aprueba', () => {
  const dir = repo();
  person(dir, 'cambia el título del botón');
  let r = planState(dir, ['trivial', '--pedido', 'Cambiar el título del botón', '--criterio', 'el botón dice Guardar', '--en-checkout']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--trivial lo pide la persona escribiendo \/arnes:plan --trivial; nunca lo elige el modelo/);
  person(dir, '/arnes:plan --trivial cambia el título del botón');
  r = planState(dir, ['trivial', '--pedido', 'Cambiar el título del botón', '--criterio', 'el botón dice Guardar', '--en-checkout']);
  assert.equal(r.status, 0, r.stderr);
  const plan = fs.readFileSync(path.join(dir, '.tmp', 'harness', 'plan.md'), 'utf8');
  assert.match(plan, /^# Plan: Cambiar el título del botón\nAprobado: \d{4}-\d{2}-\d{2} por la persona, como cambio trivial/);
  assert.match(plan, /- C1 \[literal\] el botón dice Guardar/);
  assert.equal(edit(dir, 'src/a.ts').out, null, 'con el plan trivial aprobado se puede escribir');
  assert.equal(planState(dir, ['trivial', '--pedido', 'otro', '--criterio', 'x', '--en-checkout']).status, 1, 'ya hay plan aprobado');
  for (const args of [[], ['otra'], ['trivial'], ['trivial', '--pedido', 'x'], ['status', '--pedido', 'x']]) assert.equal(planState(dir, args).status, 2, args.join(' '));
});

test('el reviewer solo escribe su reporte en .tmp/harness/review; el resto de los agentes no cambia', () => {
  const dir = h.tmp('pg-reviewer');
  h.repo(dir, { '.gitignore': '.tmp/\n', '.claude/harness.json': h.repoManifest('api'), 'src/a.ts': 'a\n' });
  const write = (file, agent) => h.hook('plan-guard', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, file) }, cwd: dir, ...(agent ? { agent_id: 'x', agent_type: agent } : {}) });
  assert.equal(write('.tmp/harness/review/report.md', 'arnes:reviewer').out, null);
  for (const f of ['src/a.ts', 'README.md', '.tmp/harness/plan.md']) {
    const r = write(f, 'arnes:reviewer');
    assert.equal(r.out.hookSpecificOutput.permissionDecision, 'deny', f);
    assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /el reviewer solo escribe su reporte en .*\/\.tmp\/harness\/review\/report\.md/);
  }
  assert.equal(write('README.md', 'arnes:dev').out, null, 'el dev no tiene esa regla');
  assert.equal(write('README.md').out, null, 'el hilo principal tampoco');
});
