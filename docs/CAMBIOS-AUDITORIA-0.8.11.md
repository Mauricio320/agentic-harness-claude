# Cambios tras la auditoría de la 0.8.11: plan de ejecución

Fecha: 2026-12-14. Estado: propuesto; ninguna etapa empezó.

Origen: la auditoría de 16 sesiones reales del 3 al 11 de diciembre de 2026 (ocho en renova365 y ocho en academico, todas con la 0.8.11), la consulta de la persona sobre cómo conviven los worktrees del arnés con los de la app de escritorio, y la sesión fc8c2e3f, donde revisó qué garantiza el arnés sobre las pruebas.

Quién ejecuta: otra sesión de Claude, una etapa por sesión, en el orden del tablero. Este documento es todo el contexto que esa sesión recibe: cada etapa dice qué leer, qué comprobar antes de tocar, los pasos en orden, sus tests y cuándo está lista.

## 0. Tablero

Quien ejecuta actualiza la columna Estado al empezar y al cerrar cada etapa: `pendiente`, `en curso: paso N`, `lista, espera el sí`, `publicada <fecha>`.

| Etapa | Qué | Versión | Rama | Necesita de la persona | Estado |
|---|---|---|---|---|---|
| 1 | El arnés no ensucia el `harness.json` versionado | 0.9.0 | `feature/0.9.0-ajustes-fuera-del-arbol` | leer la lista de la migración en modo mirar | commiteada en local el 2026-12-14 (`57d3cb2`); sin subir ni fusionar |
| 2 | La limpieza de worktrees funciona sola | 0.9.1 | `feature/0.9.1-limpieza-sola` | leer la lista del cierre en modo mirar | commiteada en local el 2026-12-14; la rama sale de la de la etapa 1, que no está en `main` |
| 6 | Cada quien elige el modelo y el esfuerzo de sus agentes | 0.9.2 | `feature/0.9.2-agentes-a-gusto` | nada | commiteada en local el 2026-12-14; pedida ese día |
| 3 | Lo chico sin trabas | 0.9.3 | `feature/0.9.3-lo-chico` | las decisiones D5 y D6 | commiteada en local el 2026-12-14, sin el paso 3.9 |
| 4 | Varias sesiones a la vez: app de escritorio y puertos | 0.9.4 | `feature/0.9.4-varias-sesiones` | dos ensayos en la app de escritorio y la decisión D7 | commiteada en local el 2026-12-15 con 4.1, 4.2 y 4.5; 4.3 y 4.4 esperan los ensayos |
| 5 | El verde dice algo de las pruebas | 0.10.0 | `feature/0.10.0-pruebas` | las decisiones D8 y D9 | commiteada en local el 2026-12-15 |

Por qué este orden:

- La 1 va primero porque es la queja de la persona, y la 2 y varias tareas de §8 dependen de ella.
- La 2 va pegada a la 1: los worktrees fusionados de renova365 no cierran por la copia vieja del `harness.json`, que la migración de la 1 limpia.
- La 6 la pidió la persona el 2026-12-14, con la etapa 2 en curso. Es chica, no depende de nada y va apenas cierre la 2.
- La 3 son arreglos chicos, cada uno con su test, sin nada que averiguar fuera del repo.
- La 4 tiene dos comprobaciones que piden la app de escritorio. Si no se pueden hacer cuando le toque, se hacen sus pasos 4.1 y 4.2, lo demás espera, y se sigue con la 5.
- La 5 va al final porque es el cambio más grande en lo que hace verify y pide medir tiempos. No depende de la 2, la 3 ni la 4: si la persona la quiere antes, puede ir justo después de la 1.

## 1. Reglas para quien ejecuta

1. Lee primero `docs/PLAN.md` §2 (principios), §5 (manifiestos), §6.2 (hooks), §7 (worktrees) y §11 (lo que no se hace), y las memorias del proyecto `arnes-sin-trabas`, `uso-real-del-arnes`, `auditoria-sesiones-0-8-11`, `escritorio-agrupa-por-carpeta`, `actualizar-arnes-instalado`, `harness-repo-crlf`, `heredoc-backslashes` y `e2e-claude-p-permisos`. Cada etapa suma sus lecturas.
2. El criterio de la persona manda sobre cualquier detalle de este documento: el arnés es agnóstico al trabajo, no frena, no le pide nada técnico sobre sus propios archivos y usa pocos comandos. Lo dijo así el 2026-12-14: «me pidió commitear harness json y se paraba, esto no debe ser así, debe ser agnóstico a todo». Le quedan tres síes: el plan, el push y un cambio de reglas. Si un cambio de aquí agrega una pregunta, un comando para ella o un turno que termina esperándola, está mal hecho.
3. Una etapa es una sesión, una rama desde `main` al día y una versión. No adelantes cambios de otra etapa.
4. El ciclo de cada etapa:
   1. Lee la etapa entera y lo que cita.
   2. Haz su «Comprobar primero» y anota lo que salió en la línea `Resultado:` de este documento.
   3. Haz los pasos en el orden escrito. Cada paso: el test que falla, el cambio, sus tests en verde, y la suite entera en verde antes del paso siguiente.
   4. Cierra con la regla 9.
   5. Para. La etapa siguiente no empieza hasta que la persona diga que sí.
5. Los pasos marcados «reproducir primero» no tienen la causa trazada en el código. Si el test no falla, no cambies nada, anótalo en `Resultado:` y dilo al cerrar.
6. Si el código contradice lo que dice este documento, manda el código. Los nombres de funciones se comprobaron el 2026-12-14 contra la 0.8.11, pero el diseño de cada etapa es una propuesta: ajusta el paso, anota por qué, y no fuerces el diseño.
7. Tests: `node --test "plugins/arnes/tests/*.test.js"`, con repos de juguete (`tests/helpers.js`, `tests/README.md`). Sin dependencias nuevas: el plugin no tiene `package.json`.
8. Estilo: el del archivo que tocas. Cabecera con los modos y los códigos de salida, y comentarios en español que dicen el porqué con la fecha y el caso real.
9. Al cerrar cada etapa:
   - entrada en `CHANGELOG.md` con el porqué y las sesiones;
   - «Cambio de la ronda…» en la sección de `docs/PLAN.md` que corresponda;
   - las tres versiones de `plugin.json`;
   - las skills y los agentes que nombren lo que cambió (80 líneas por skill y 120 por agente, como mucho);
   - `claude plugin validate --strict` sobre el repo y los tres plugins;
   - el tablero y los `Resultado:` de este documento;
   - un resumen para la persona, en palabras: qué cambia para ella, qué se comprobó, qué no se hizo y por qué, y qué le toca decidir.
10. Nada sale de la máquina sin el sí de la persona: ni push, ni merge a `main`, ni tag, ni instalar la versión nueva en su perfil. El historial lleva dos commits por versión, uno de trabajo (`feat(arnes): …` o `fix(arnes): …`) y uno `chore(release): <versión>, <lema>`; se hacen al cerrar, cuando ella lo pida.
11. Los repos reales (renova365 y academico) son de solo lectura mientras se desarrolla.
    - Se pueden leer, y se puede correr en ellos un modo mirar que no escriba nada: ni archivos, ni refs, ni el registro de `.tmp/harness`. Si un modo mirar de hoy escribe algo, primero se le agrega la opción que no escribe.
    - Lo que borra o reescribe se prueba en repos de juguete que imiten cada caso real.
    - No se ensaya sobre una copia de archivos de un proyecto real. Sus worktrees guardan rutas absolutas en los dos sentidos (`.git/worktrees/<nombre>/gitdir` y el `.git` de cada worktree) y traen `node_modules` y `graphify-out` como junctions al checkout principal: un comando de git o un borrado en la copia puede tocar el original.
    - Para medir tiempos sobre código real sirve un `git clone` local a un temporal, que no comparte nada con el original.
12. Los transcripts traen credenciales que la persona pegó. No copies valores a tests, commits ni informes.
13. Las decisiones de §2 no detienen la ejecución: vale la recomendada mientras la persona no diga otra cosa.

## 2. Decisiones de la persona

Si la persona no dijo otra cosa antes de que empiece la etapa, vale la recomendada.

| # | Etapa | Decisión | Recomendada |
|---|---|---|---|
| D1 | 1 | ¿Un ajuste aprobado viaja solo en la entrega siguiente de ese repo, salvo el marcado como de esta máquina? | Sí. Es lo que el arnés hace hoy, pero con el archivo entero. |
| D2 | 4 | Cuando una sesión lanza a otra pidiendo worktree de la app, ¿el arnés quita ese pedido en silencio o lo niega con un motivo? | En silencio, si la herramienta lo admite. |
| D3 | 5 | Un cambio que queda sin una prueba que falle sin él, ¿frena el commit o se muestra en la pregunta del push? | Se muestra. El arnés lo corrige una vez sin preguntar y lo que quede se ve antes de subir. La alternativa es que frene solo cuando el cambio toca `riskPaths`. |
| D4 | 5 | Un ejemplo del plan que nadie pudo correr, ¿frena la entrega en zonas de riesgo? | No. Ya sale en la pregunta del push, y frenar obligaría a la persona a correrlo ella para destrabar la entrega. |
| D5 | 3 | Al subir con MR, ship borra el plan, los informes, los reportes de la revisión, las fotos de typecheck y los logs de la app (H20, comprobado). ¿Se conserva algo? | Dejarlo como está. El MR lleva los criterios y la evidencia, y el worktree se borra igual al salir. Quedan la línea de tiempo, la marca de revisión, la bandera, la evidencia de los ejemplos y el registro del pedido. |
| D6 | 3 | ¿Entra el paso 3.9, que init haga él mismo el commit de lo que crea al adoptar un proyecto? | Sí, en una ronda aparte: cambia lo que el arnés commitea por su cuenta. |
| D8 | 5 | Los specs relacionados no tienen tope: si un cambio toca algo que usa medio proyecto, verify los corre todos. ¿Se pone un tope, en número o en tiempo? | Todavía no. Medido en renova365/api solo listando: de 5 a 167 specs por cambio. Falta saber cuánto tarda correrlos; activar el comando en un proyecto, mirar los tiempos reales y decidir con ese dato. |
| D9 | 5 | En el carril corto y con `--trivial`, ¿verify le pide al test-writer una prueba para el archivo que cambió? | No, y así quedó hecho: lo chico no lanza agentes. El paso en rojo mide igual y lo que falte sale en la línea del push. |
| D7 | 4 | Un puerto escrito en el comando de la app (`-p 3000`, `--port 3000`), ¿lo trata el arnés como puerto propio del workspace y lo corre en cada worktree, como ya hace con `ng serve`? | No por ahora: depende de que cada herramienta tome el último valor repetido. Primero el ajuste del manifiesto de informes-front (§8), que lo resuelve sin tocar el arnés. |

## 3. Etapa 1 (0.9.0): el arnés no ensucia el `harness.json` versionado

Arregla H1 a H8. Es la queja de la persona. Le toca la decisión D1.

### Qué pasa hoy

El arnés guarda estado local en un archivo que el repo versiona. En renova365/api ese archivo tiene 112 commits y 309 `riskPaths`; el equipo le agrega líneas casi a diario.

- `lib/config-propia.js`: `carry` copia el `harness.json` del checkout principal a cada worktree y `giveBack` devuelve al principal el que cambió en un worktree. Queda `M .claude/harness.json` en los dos lados, y git se niega a cambiar de rama, traer o mezclar.
- `ship.js` (`approvedAjusteSet`, `approvedConfigAt`, `ownDirty`): después de un ajuste aprobado sube el archivo entero. En 57995e1b era la copia vieja y le quitaba a develop unas 250 líneas.
- `lib/manifest.js` `read`: un JSON ilegible deja el proyecto en `invalid`, y `prompt-context.js` anuncia «ninguna etapa corre hasta arreglarla».
- `hooks/guard.js` `judgeConfig` y `judgeConfigCommit`: niegan casi todo comando que nombre el archivo. Negaron `sed -n 1,30p api/.claude/harness.json`, `node -e 'require("./.claude/harness.json")…'`, un `python -c` que solo contaba las `riskPaths` (fc8c2e3f), `git -C api restore --staged .claude/harness.json`, `git checkout -- .claude/harness.json`, `git restore --source=HEAD --staged --worktree .claude/harness.json` y el `git commit` que cerraba un merge.
- `carried()` compara la copia del worktree con el archivo que el principal tiene hoy. Cuando el principal avanza, la copia vieja deja de contar como «del arnés», pasa a ser trabajo sin commitear, se guarda un rescate con ese único archivo, y `issues.js cerrar --mergeados` se salta el pedido (`plan()`, la rama `kept.length`).

### Regla nueva

1. El arnés no escribe en un `.claude/harness.json` versionado, salvo al publicar un ajuste dentro del commit de una entrega y al resolver un conflicto de git en ese archivo. Después de cualquiera de los dos, `git status` no lo muestra.
2. Lo que la persona aprueba se guarda fuera del árbol, una vez por repo, en `<carpeta .git común>/arnes/ajustes.json`. Vale en el checkout principal y en todos los worktrees de ese repo, y sobrevive a que se borre un worktree.
3. Todos los scripts y hooks usan la configuración efectiva: el archivo de la rama más los ajustes guardados.
4. Un archivo ilegible no apaga el arnés.
5. La persona sigue dando un solo sí por cada cambio de reglas, y nunca corre git por esto.

### Pasos, en orden

Los pasos 1.1 a 1.3 no cambian lo que ve la persona; desde el 1.4 sí. La migración va al final porque es lo único que toca lo que ya existe en su máquina.

**Paso 1.1 Librería de ajustes** (nueva, por ejemplo `lib/ajustes.js`). Nada la usa todavía.

- Dónde guarda: la carpeta `.git` común del repo del manifiesto. Se calcula sin lanzar git, leyendo `.git` (carpeta, o archivo `gitdir:` más su `commondir`), porque el guard carga el proyecto en cada llamada. Si la raíz no es un repo, `<raíz>/.tmp/harness/ajustes.json`.
- Qué guarda: una lista de operaciones sobre el manifiesto, cada una con su fecha, el detalle que aprobó la persona y si es solo de esta máquina.
- `diff(antes, después)` → operaciones, y `apply(datos, operaciones)` → datos. Semántica:
  - objetos: por clave;
  - `workspaces` se empareja por `name` y `repos` por `path`;
  - una lista de textos (`riskPaths`, `forbidden`, `codeGlobs`…) es un conjunto: agregar y quitar miembros, conservando el orden de la base y sumando al final;
  - cualquier otro valor se reemplaza entero.
- `apply` es idempotente. Una operación sobre algo que la base ya no tiene (un workspace que se quitó) se salta y se informa en una línea; nunca es un error.
- Al guardar, las operaciones nuevas se componen con las que había (agregar y luego quitar el mismo miembro se anulan), y de las nuevas se descartan las que no cambian nada. Las que ya estaban guardadas no se podan contra el archivo de esta rama: otra rama del mismo repo puede necesitarlas todavía (un ajuste publicado en la rama de un pedido sin fusionar le sigue faltando a `main`). Solo las quita la poda del paso 1.7, contra origin.
- `merge3(base, nuestro, suyo)`: aplica `diff(base, suyo)` sobre `nuestro`. Las listas de textos quedan con la unión; si los dos lados cambiaron el mismo valor simple, gana el que llega y se dice cuál.
- Tests, `ajustes.test.js` (nuevo): valor simple; agregar y quitar miembros de una lista; workspace nuevo; aplicar sobre una base a la que el equipo le agregó otras `riskPaths` (quedan las dos); operación sobre un workspace que ya no existe; aplicar dos veces da lo mismo; composición que se anula; `merge3` con unión de listas y con el mismo valor simple cambiado en los dos lados.

**Paso 1.2 Lectura efectiva** (`lib/manifest.js` `read`, que es el único punto donde se parsea un manifiesto). Con el almacén vacío el comportamiento no cambia, salvo que un manifiesto con marcas de conflicto ya no apaga el arnés (H3).

- Base: el archivo del árbol. Si no parsea, la versión de `HEAD` de ese checkout. Si tampoco, el error de hoy.
- Encima, los ajustes. Cada ajuste se aplica entero o no se aplica: si con él el manifiesto deja de validar contra el schema, se salta y se informa.
- `manifest.js show` imprime la efectiva y, aparte, qué ajustes locales la componen.
- La huella de reglas de la bandera (`gate-flag.js` `wholeRulesOf` y la línea que arma `files`) se calcula sobre la efectiva, para que un ajuste aprobado siga venciendo la verificación.
- Lecturas directas del archivo que hay que pasar a la efectiva: `adopt.js` (`readJson(ws.manifest)`, `readJson(project.file)`) y `session-start.js` `notesOf`.
- Tests, `manifest.test.js`: efectiva con ajustes; archivo con marcas de conflicto usa `HEAD`; ajuste que rompe el schema se salta.

**Paso 1.3 Proponer y aprobar** (`ajuste.js`). Desde aquí un ajuste aprobado ya no modifica el archivo; `carry` y `giveBack` siguen en el código y no encuentran nada que copiar. Para un manifiesto:

- `propone --archivo <manifiesto> --detalle <texto> [--local]`:
  - sin borrador, o con un borrador igual a la efectiva: escribe la efectiva en `.tmp/harness/ajuste/<repo>.json`, imprime la ruta y `siguiente: edita el borrador con Edit y vuelve a correr esto mismo` (exit 3, como `plan-state.js`);
  - con un borrador distinto: calcula las operaciones, valida el resultado contra el schema (si no valida lo dice y no anota nada), anota la propuesta en la timeline con las operaciones y su huella, e imprime el cambio en palabras («api · defaultBranch: main → develop», «api · riskPaths: 3 más»). El modelo se lo dice a la persona en una o dos frases y termina el turno, igual que hoy.
- `aprueba`: las mismas comprobaciones de quién aprueba que hoy. Guarda las operaciones de la propuesta (las anotadas, no las del borrador de ese momento) y borra el borrador. Ya no abre el manifiesto para Edit.
- `resuelve`: con el manifiesto en conflicto en el índice, escribe el resultado de `merge3`, lo agrega al stage y dice en una línea qué eligió. Con esto `propone` ya no tiene que reconocer un archivo en conflicto (H5).
- `--local` marca un ajuste que es de esta máquina (un puerto, una ruta) y nunca se publica. Lo decide el modelo al proponer y lo dice en su frase.
- Los demás archivos de configuración (`settings*.json`, `rules/`, `hooks/`) siguen con el flujo de hoy: aprobar los abre ese turno.
- Todo script del arnés que hoy reescribe un manifiesto ya versionado pasa por el mismo guardado: `adopt.js` (la escritura de `fix.text`) y `/arnes:init --ajustar`. Crear un manifiesto que no existía sigue siendo escribir el archivo (`init-draft.js`).
- Tests, `ajuste.test.js`: borrador, propuesta, aprobación de la persona, `--local`, `resuelve`; lo que hoy no aprueba (agente, bridge, sin propuesta) sigue sin aprobar.

**Paso 1.4 Quitar el viaje de copias.**

- Se van `carry`, `giveBack`, `carried` y `drop`, con sus llamadas: `worktree-carpeta.js` (`bringConfig`, `ownOf`, `equipRepo`, `removeRepo`, `equipar`), `session-start.js`, `stop-gate.js` `backToMain`, `verify.js` `alDia` y su línea «tomó la del checkout principal, que tiene un ajuste sin commitear», `worktree-remove.js`, `issues.js`, `worktree-ledger.js` `ownConfig` y `gate-flag.js`.
- Un `harness.json` modificado en el árbol pasa a ser siempre de la persona o de git, y cuenta como cualquier archivo.
- Manifiesto sin versionar: si a un worktree enlazado le falta el archivo y su checkout principal lo tiene, se lee el del principal. Es lo que reemplaza a `carry`. Cuidado: `fromRepo` y `fromFolder` sacan la raíz con `rootOf(file)`; la ruta leída y la ruta que identifica al repo tienen que ir separadas. `findUp` y el `existsSync` de `fromFolder` también lo necesitan.
- Tests: `manifest.test.js` (worktree sin manifiesto lee el del principal). Se reescriben o se retiran `config-propia.test.js`, `verify-al-dia.test.js` y los casos de `carry`, `drop` y `carried` en `worktree-carpeta`, `worktree-remove`, `gate-flag`, `stop-gate`, `issues` y `session-start`.

**Paso 1.5 Guards** (`hooks/guard.js`, `hooks/plan-guard.js`). Va después del 1.4: devolver el archivo a git solo es inofensivo cuando los ajustes ya viven fuera.

- Leer: `sed` sin `-i` ni `--in-place` y `awk` entran a `READERS`. `node -e`, `python -c` y los demás intérpretes siguen negados.
- Devolver a git: se permiten `git restore [--staged] [--worktree] [--source=HEAD] -- <manifiesto>`, `git checkout [HEAD] -- <manifiesto>` y `git reset [-q] [HEAD] -- <manifiesto>`. Dejan el archivo como lo trae git y no cambian reglas. Con otra fuente se niega. Vale solo para el `harness.json`: en `settings*.json`, `rules/` y `hooks/` un cambio aprobado vive en el archivo hasta el commit, y devolverlo a git lo desharía. Si el archivo tiene una edición sin commitear, que ya solo puede ser de la persona, el guard guarda antes una copia en `<.git común>/arnes/antes/`, la misma carpeta de la migración: no se pregunta y no se pierde nada.
- Conflicto: `git checkout --ours|--theirs -- <manifiesto>` se niega, porque pierde las líneas del otro lado, y el motivo da la salida: `ajuste.js resuelve`.
- `judgeConfigCommit` no niega con un merge, un rebase o un cherry-pick en curso (`MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`): lo que hay en el stage vino de git o de `resuelve`, porque Edit, Write y el shell siguen negados. Con una condición: el manifiesto que está en el stage tiene que parsear y validar; uno con marcas de conflicto se niega, y el motivo manda a `ajuste.js resuelve`.
- El motivo de una negativa dice las dos salidas en una frase: se lee con Read o con `manifest.js show`, y se cambia con `ajuste.js propone`.
- `plan-guard.js` `goneGuard`: ya no le pide a la persona recuperar el archivo; le dice al modelo que corra `git restore .claude/harness.json`, que ahora pasa.
- Tests, `guard.test.js` y `plan-guard.test.js`: de los comandos negados de «Qué pasa hoy» pasan el `sed -n`, los que devuelven el archivo a git y el commit que cierra un merge; `node -e`, `python -c`, `sed -i`, `>`, `cp` sobre el archivo, `--ours`, `--theirs` y un `git commit` con configuración fuera de un merge siguen negados, y el motivo de los intérpretes nombra Read y `manifest.js show`.

**Paso 1.6 Publicar en la entrega** (`ship.js`, decisión D1). Al armar el commit de un repo, los ajustes de su manifiesto que no son `--local` y que todavía no se publicaron se escriben en el archivo y entran al commit del pedido. Cada ajuste viaja una sola vez: cuando el push sale bien queda marcado en el almacén con la rama y el commit que lo llevó, y deja de escribirse en las entregas siguientes. La marca vale mientras ese commit siga en algún ref remoto; si la rama se borró sin fusionarse, el ajuste vuelve a estar pendiente. Sin la marca, que fue el primer diseño, un ajuste ya entregado se reescribía en cada entrega hasta que la poda lo quitara, y deshacía una baja que el equipo hubiera hecho después.

- Se escribe JSON canónico de dos espacios, con el fin de línea y el salto final que tenga el archivo. Siete de los ocho manifiestos reales ya son canónicos; el de renova365/api tiene una línea que no lo es (`"typecheck": ["npx tsc --noEmit"]`), y la primera publicación la normaliza. Dilo en el changelog.
- La pregunta del push los nombra en una línea, con el detalle que la persona aprobó.
- Un repo que solo tiene un ajuste pendiente no se vuelve una entrega: `ownDirty` se va.
- `approvedAjusteSet` y `approvedConfigAt` quedan solo para los otros archivos de configuración.
- Los manifiestos de composición del repo de carpeta no pasan por ship: sus ajustes quedan locales.
- Tests, `ship.test.js`: el commit lleva solo las líneas del ajuste; uno `--local` no entra; después del commit el árbol está limpio.

**Paso 1.7 Poda.** Al arrancar una sesión en el checkout principal y al cerrar una entrega, se quitan del almacén las operaciones que ya no cambian nada en los dos sitios a la vez: en `origin/<rama por defecto>:.claude/harness.json` y en el `HEAD` del checkout principal (sin origin, solo el segundo). Tienen que ser los dos: en renova365 los PR entran a `develop` y el checkout principal vive en `main`; si bastara con origin, el ajuste de rama base se borraría en cuanto llega a `develop`, `main` volvería a mandar y se repetiría H7. Límite conocido: si el equipo cambia en git ese mismo valor antes de que el ajuste llegue al checkout principal, el ajuste guardado sigue ganando ahí hasta que alguien proponga otro. Solo corre si el almacén tiene ajustes. Test en `ajustes.test.js` o `session-start.test.js`.

**Paso 1.8 Mensajes, skills y agentes.** Ninguno manda a la persona a commitear, sacar del stage, guardar o copiar. Cambian `AJUSTE` (`lib/configuracion.js`), `CONFIG_OUT` (`ship.js`), el punto 1 de `PROTOCOL` (`session-start.js`, que hoy dice «él la lleva a cada worktree y la trae de vuelta»), el aviso de configuración inválida de `session-start.js` y `prompt-context.js` (con la versión de `HEAD` en uso: una línea, sin «ninguna etapa corre»), y lo que digan `skills/init`, `skills/ship`, `skills/memory`, `agents/dev.md` y `agents/test-writer.md`.

**Paso 1.9 Migración**, una vez por repo, al arrancar la primera sesión con la versión nueva, sea en el checkout principal o en un worktree. Queda marcada en el almacén, que es común a todos. Corre antes de la poda del paso 1.7. Tiene un modo mirar que imprime lo que haría y no escribe nada. Un checkout con un merge, un rebase o un cherry-pick en curso no se toca.

1. Antes de tocar nada, cada `harness.json` modificado que encuentre se copia a `<.git común>/arnes/antes/<nombre>-<fecha>.json`.
2. Checkout principal: si el manifiesto versionado difiere de `HEAD` y es JSON válido, la diferencia se guarda como un ajuste «migrado de la versión anterior» y el archivo vuelve a `HEAD`. Si tiene marcas de conflicto, vuelve a `HEAD` y se dice. De esa diferencia se migra solo lo que agrega o fija un valor simple. Lo que quita (un miembro de una lista, una clave) o reemplaza una lista entera no se migra: el ajuste migrado viaja en la entrega siguiente, y una copia vieja a la que le faltan líneas le borraría esas líneas al equipo, que es lo que pasó en 57995e1b. Se cuenta, se dice en la línea del arranque, y la copia queda en `antes/`.
3. Worktrees nativos de ese repo (`git worktree list` desde el principal, los que están bajo `.claude/worktrees/`): un manifiesto que difiere de su `HEAD` es una copia que llevó `carry`; vuelve a `HEAD`. No se convierte en ajuste: su diferencia mezcla el ajuste con lo que el equipo agregó después.
4. Se borran los rescates `refs/arnes/rescate/*` cuyo único archivo es `.claude/harness.json`, después de guardar ese archivo en `antes/`.
5. Una línea en el arranque dice qué hizo y dónde quedaron las copias. No pregunta.

Tests: un repo de juguete con el principal modificado, dos worktrees con copias viejas, un rescate de un solo archivo y otro con trabajo de verdad (que no se toca); el modo mirar no cambia nada; correrla dos veces da lo mismo.

### Lo que agregó la revisión del cambio entero

Salió al revisar los nueve pasos juntos, y ya está hecho:

- El almacén y sus copias (`<.git común>/arnes/`) son configuración cerrada: ni Edit, ni Write, ni el shell escriben ahí, tampoco con init en curso. Sin esto el modelo podía meter una regla sin el sí de la persona.
- `adopt.js complete --write` guarda en el almacén solo con init o setup en curso, igual que `ajuste.js guarda`.
- Guardar lleva candado y reintentos: dos sesiones que aprueban a la vez no se pisan, y en Windows el renombre ya no falla con el archivo abierto.
- Aprobar un `settings*.json`, una regla o un hook abre ese turno solo el archivo aprobado, no toda la configuración.
- Sacar del stage (`git restore --staged`, `git reset -- <archivo>`) pasa para cualquier archivo de configuración; devolver el contenido del árbol sigue siendo solo para el `harness.json`.
- Un `harness.json` que parsea pero no valida también se lee de `HEAD`, si el de `HEAD` es válido.

### Listo cuando

- Después de aprobar un ajuste en un worktree, `git status` está limpio en ese worktree y en el checkout principal, y un worktree nuevo del mismo repo ya ve el cambio.
- Con un ajuste aprobado, `git switch`, `git pull` y `git merge` en el checkout principal no tropiezan con `harness.json`, aunque origin lo haya cambiado.
- Las seis paradas de H1 repetidas en repos de juguete terminan sin un turno que le pida algo a la persona.
- Un manifiesto con marcas de conflicto no detiene plan, build, verify ni ship.
- Un pedido fusionado cuyo worktree solo tenía la copia vieja del `harness.json` se cierra con `issues.js cerrar --mergeados --write`.
- La migración en modo mirar corrió sobre renova365 y academico, y su lista va en el resumen para la persona.

### Resultado (2026-12-14)

- Hecha en la rama `feature/0.9.0-ajustes-fuera-del-arbol`, sin commitear: espera el sí de la persona para el commit, el merge, el tag, el push y la instalación.
- Suite: 676 tests en verde (eran 589). Los escenarios de las tres sesiones de H1 están en `tests/escenarios-configuracion.test.js`.
- `claude plugin validate --strict`: pasan el repo, `arnes` y `arnes-mod`. `arnes-ui` falla por un error de tipos en su test (`tests/arnes-ui.test.ts` línea 116, falta `isCollapsed`) que ya falla igual en `main` con Claude Code 2.1.329; no es de esta etapa.
- Modo mirar de la migración, sin escribir nada: en renova365, 20 copias viejas en worktrees de api y 13 rescates de un solo archivo; en academico, 46 copias (22 en academico-front, 21 en api-academico, 3 en informes-front) y 9 rescates. Ningún checkout principal tiene nada que migrar. Tres checkouts de renova365 con un merge o un rebase a medias quedan para cuando terminen.
- Límites que quedan, anotados en el changelog: el valor que el equipo cambia en git antes de que el ajuste llegue al checkout principal; la marca de publicado en repos que fusionan por squash y borran la rama; el manifiesto fuera de la raíz de su repo (H31).
- Si el `harness.json` tiene una edición a mano al entregar, lo aprobado no viaja en esa entrega y ship lo dice en una línea; no la pisa.

## 4. Etapa 2 (0.9.1): la limpieza de worktrees funciona sola

Arregla H8 a H12. Va después de la etapa 1.

La app de escritorio solo registra y borra los worktrees que ella creó. Los que abre el arnés son del arnés. El 2026-12-14 había 31 worktrees en renova365 y 38 en academico, y entre 35 y 54 worktrees de git por repo de adentro. El cierre automático existe desde la 0.8.7 (`issues.js` `mergeados`, que corre `ship.js deliver --push`), pero no cierra.

### Comprobar primero

- **`issues.js list`** (H12): no respondió en dos minutos con 31 worktrees. Reproducir con un proyecto de juguete de 40 worktrees y medir dónde se va el tiempo. Sospecha: `sizeOf` recorre cada worktree entero. `Resultado:` no era eso. Node no sigue una junction al medir, y `sizeOf` sumó 17 ms. El tiempo se iba en los rescates: por cada pedido y cada repo corría un `for-each-ref` más un `git log` por rescate, 640 llamadas a git en el juguete de 40 worktrees con 15 rescates (12 s). Con un solo `for-each-ref` baja a 0,3 s.
- **Qué escribe el modo mirar**: `issues.js cerrar` sin `--write` pasa por `refreshMerged`. Ver si escribe el registro o trae origin; si escribe, el paso 2.3 le agrega la forma que no escribe nada (regla 11). `Resultado:` escribía el registro (`checkedAt`, `mrStates`, el paso a `mergeado`), traía origin (refs, `FETCH_HEAD`, la marca de fetch) y el `git status` reescribía el índice de cada worktree. Ahora mirar nunca escribe, sin opción nueva.

### Pasos, en orden

**Paso 2.1 `.tmp/` no es trabajo** (H11). `worktree-ledger.js` `nativeWork`: el filtro espera `.tmp/harness/…`, y git, con la carpeta entera sin seguimiento, muestra `?? .tmp/`. Esa línea no cuenta cuando lo único que hay dentro de `.tmp/` es `harness/`. Tests, `worktree-ledger.test.js`: un worktree cuyo único archivo sin seguimiento está bajo `.tmp/harness/` no cuenta como trabajo; con otro archivo en `.tmp/`, sí.

**Paso 2.2 Texto del estado** (H10). `lib/issues.js` `describe`: un pedido `subido` sin MR dice «subido sin MR, desde hace…», no «MR sin número esperando aprobación». Test en `issues.test.js`.

**Paso 2.3 Enterarse del merge por git** (H9). `lib/issues.js` `refreshMerged` solo mira pedidos en `subido` con un MR anotado. En academico se sube sin MR.

- Para todo pedido en `entregado` o `subido`, con o sin MR, y para el que tiene MR pero no se pudo consultar: con origin traído (`fetchOrigin`, que `outside()` ya usa), cada rama registrada se compara con su destino (`lib/branches.js` `targetBranch` y `mergeTargets`).
- Está fusionada si no le quedan commits fuera del destino (`git rev-list --count <rama> --not origin/<destino>` da 0), o si mezclarla no cambiaría nada: `git merge-tree --write-tree origin/<destino> <rama>` da el mismo árbol que `origin/<destino>`. Lo segundo cubre el squash; pide git 2.38, y con uno más viejo vale solo lo primero.
- La rama es la local, o `origin/<rama>` si ya no hay local (`outside()` ya resuelve así).
- Solo cuenta un pedido que commiteó algo: una rama recién creada también «no aporta nada».
- Con todas sus ramas fusionadas pasa a `mergeado`, con el detalle «visto en git». Son comprobaciones locales después de un fetch por repo: no llevan el tope de consultas por llamada que tienen los MR.
- Tests, `issues.test.js`: pedido subido sin MR con la rama fusionada por merge normal; por squash; pedido con commits que no llegaron (sigue `subido`); rama sin commits propios (no cambia de estado).

**Paso 2.4 `issues.js list` responde** (H12), según lo que dio «Comprobar primero». Si es `sizeOf`: el tamaño sale solo cuando se pide, o con un tope de tiempo. `/arnes:cerrar` tiene que responder en segundos con 40 worktrees. Test: `issues.js list` sobre el proyecto de juguete de 40 worktrees termina dentro de un tope de tiempo.

Lo que no cambia: el cierre sigue corriendo en la entrega con push y en `/arnes:cerrar`. El arranque de sesión sigue sin hablar de lo que dejaron otras sesiones; es una decisión ya tomada (cabecera de `session-start.js`).

### Listo cuando

- Un pedido subido sin MR cuya rama ya está en su destino pasa a fusionado sin que nadie lo marque.
- Con la etapa 1 migrada, `issues.js cerrar --mergeados --write` cierra en un repo de juguete los fusionados que no tienen trabajo sin commitear de verdad, y deja los que sí.
- ExitWorktree con borrado pasa en un worktree cuyo único resto es `.tmp/harness/`.
- El cierre en modo mirar corrió sobre renova365 y academico sin escribir nada, y su lista (qué se cerraría solo y qué pide decisión) va en el resumen para la persona.

### Lo que cambió respecto de este plan

- El squash no se detecta con `git merge-tree --write-tree`: ese comando le cambia la fecha a objetos que ya existen, y mirar tenía que ser de solo lectura. Se usa `git diff --raw` y `git merge-file -p --object-id` por archivo; pide git 2.43, y con uno más viejo vale solo el ancestro.
- La rama de origin de un pedido visto en git no se borra. Sin un MR fusionado no hay señal de que sea solo de ese pedido.
- Ramas que nunca se borran: `main`, `master`, `develop` y toda rama de destino de ese repo. La revisión encontró que un pedido con `dev` o `develop` registrada podía borrarla, también por el camino del MR, que es anterior a esta etapa.
- El cierre sin preguntar espera una semana sin actividad para lo visto en git: subir directo al destino deja el pedido fusionado en el mismo push, y la persona vuelve a ese worktree.
- Un pedido visto en git cuya rama recibe commits vuelve a `subido`.
- Un worktree en HEAD suelto con commits fuera de toda rama no se borra. Era anterior a la etapa.

### Resultado (2026-12-14)

- Hecha en la rama `feature/0.9.1-limpieza-sola`, que sale de la de la etapa 1.
- Suite: 698 tests en verde (eran 676).
- Modo mirar del cierre sobre los proyectos reales, sin escribir nada y antes de que la migración de la 0.9.0 corra ahí. renova365 (32 s): 12 pedidos fusionados por cerrar, 11 carpetas de worktree por borrar, 18 pedidos que se quedan mientras tengan cambios sin commitear, 2 con un commit sin subir, y 42 cosas que ningún registro conoce (18 carpetas en `.claude/worktrees` y 24 en `.tmp`). academico (64 s): 19 fusionados, 5 de ellos esperando su semana, 5 carpetas por borrar, 37 que se quedan por cambios sin commitear, y 22 sin registro (13 carpetas y 9 en `.tmp`). Parte de lo que se queda son las copias viejas del `harness.json`.
- Límite que queda: una rama compartida de larga vida que nadie declaró como destino puede contar como llegada si entra entera a la rama por defecto; se borra su copia local, nunca la de origin.

## 4b. Etapa 6 (0.9.2): cada quien elige el modelo y el esfuerzo de sus agentes

Pedida por la persona el 2026-12-14, mientras se ejecutaba la etapa 2: «un archivo de configuración donde tenga los agentes que se usan, el modelo y el esfuerzo; con eso cada quien lo coloca a su gusto, la configuración con la que trabaja». Va después de la etapa 2 y antes de la 3. No depende de ninguna otra. Lee además `docs/PLAN.md` §6.4 (agentes) y §6.5 (`arnes-mod`).

### Qué pasa hoy

- El modelo y el esfuerzo de cada agente están fijos en el frontmatter de `plugins/arnes/agents/<nombre>.md`: `dev` y `test-writer` en sonnet con esfuerzo medio, `reviewer` en opus con esfuerzo alto. Ese archivo vive en la copia instalada del plugin: quien quiera otro modelo tendría que editar la caché, y lo pierde al actualizar.
- Las skills lanzan los agentes sin `model` ni `effort` (`skills/build`, `skills/verify`), salvo el reviewer en una ronda acotada, que va en sonnet (`skills/review`, y la línea «siguiente: lanza arnes:reviewer…» de `review.js`).
- `lib/agentes.js` `check`, que `arnes-mod` consulta antes de cada lanzamiento, niega un `arnes:*` con otro modelo u otro esfuerzo, salvo que la persona lo haya pedido en su último mensaje.

### Regla nueva

1. Un archivo por persona, fuera de los proyectos: `<carpeta de configuración de Claude Code>/arnes/agentes.json`, con `CLAUDE_CONFIG_DIR` o `~/.claude` como ya hacen `adopt.js` y `adoption-check.js`. Lo edita ella a mano, o lo pide en el chat. No es configuración del proyecto, pero el modelo no lo escribe por su cuenta.
2. Por cada agente del arnés, su `model` y su `effort`. Lo que el archivo no dice sale de la definición del agente, como hoy. Sin archivo, nada cambia.
3. Lo que la persona pide en un mensaje («el reviewer en sonnet esta vez») sigue ganando para ese turno.
4. El arnés no escribe ese archivo, salvo para crearlo con los valores de fábrica cuando ella lo pide.

### Pasos, en orden

**Paso 6.1 Leer el archivo** (`lib/agentes.js`). Una entrada por agente: `dev`, `test-writer`, `reviewer` y `reviewer-acotada` (la ronda acotada de revisión, que hoy va en sonnet). `model` es `haiku`, `sonnet`, `opus` o `fable`; `effort` es `low`, `medium`, `high`, `xhigh` o `max`. Un valor que no es de esos se ignora y se dice en una línea; un archivo que no parsea se ignora entero y se dice. Leerlo no lanza git ni depende del proyecto.

```json
{
  "dev": { "model": "opus", "effort": "high" },
  "test-writer": { "model": "sonnet", "effort": "medium" },
  "reviewer": { "model": "opus", "effort": "high" },
  "reviewer-acotada": { "model": "sonnet" }
}
```

**Paso 6.2 Decirlo al lanzar.** Cada script que manda lanzar un agente dice con qué modelo y qué esfuerzo va cuando la preferencia difiere de la definición: la entrada del dev (`build.js`), las líneas `test-writer:` de `verify.js` y la línea del reviewer de `review.js`. Las skills `build`, `verify` y `review` cambian «sin `model` ni `effort`» por «pasa `model` y `effort` solo si la salida del script los trae, tal cual». Dentro de los topes de líneas.

**Paso 6.3 El lanzamiento vale** (`lib/agentes.js` `check`). Un `arnes:*` que llega con el modelo y el esfuerzo del archivo de la persona vale, igual que hoy vale con los de la definición. Con otros, se sigue negando, y el motivo nombra el archivo.

**Paso 6.4 Crear y mostrar.** Un modo de `lib/agentes.js` que imprime la ruta del archivo y, por agente, el modelo y el esfuerzo que van a correr y de dónde salen (su archivo o la definición), y otro que crea el archivo con los valores de fábrica si no existe. `skills/setup` y el `README.md` lo nombran en una línea.

### Tests

`agentes.test.js` (lectura, validación, precedencia, `check`, crear sin pisar uno que existe), los tests de `build`, `verify` y `review` (la línea con y sin preferencia), `skills-agents.test.js` (el texto de las skills). Los tests usan una carpeta de configuración de juguete por `CLAUDE_CONFIG_DIR`; nunca la de la persona.

### Listo cuando

- Con `{ "dev": { "model": "opus", "effort": "high" } }` en su archivo, build lanza el dev en opus con esfuerzo alto y `arnes-mod` no lo niega.
- Sin archivo, todo corre como hoy.
- Un valor inválido se ignora, se dice, y el agente corre con su definición.

### Lo que cambió respecto de este plan

- El archivo quedó cerrado para Edit, Write y el shell, como el almacén de ajustes. La revisión vio que, sin eso, el modelo podía escribirse el modelo que quisiera después de una negativa, que es lo que la comprobación del lanzamiento evita.
- Se puede pedir en el chat: `agentes.js preferencias --fijar <agente>` guarda solo los valores que la persona nombró en su último mensaje. Cuando ella nombra un modelo o un esfuerzo, `hooks/prompt-context.js` le dice al modelo, una vez por sesión, que ese modo existe.
- La carpeta de configuración también sale de la ruta del plugin instalado (`…/plugins/cache/…`), por si un proceso no hereda `CLAUDE_CONFIG_DIR`.
- La línea del dev es nueva: hasta ahora ningún script decía con qué lanzarlo. Sale de `build.js input` como `lanzamiento:`, y solo si algo difiere de la definición.
- `tests/helpers.js` fija una carpeta de configuración de juguete para toda la suite: ningún test lee la de la persona.

### Resultado (2026-12-14)

- Hecha en la rama `feature/0.9.2-agentes-a-gusto`, que sale de la de la etapa 2.
- Quedan para decidir, anotados por la revisión y anteriores a esta etapa: el modelo y el esfuerzo se aceptan por separado aunque salgan de fuentes distintas; y cualquier modelo que el último mensaje nombre queda habilitado, también en «no uses opus», sin mirar a qué agente se refería.
- Sin comprobar en una sesión real con `arnes-mod`: que lea el archivo de la carpeta correcta cuando la persona usa una distinta de `~/.claude`.

## 5. Etapa 3 (0.9.3): lo chico sin trabas

Arregla H15 a H22. La persona lo dijo en la auditoría de la 0.8.8: los cambios chicos son engorrosos. La 0.8.10 trajo el carril corto y el retoque; estas son las fugas que quedaron, más las negativas falsas del guard de secretos. Son ocho arreglos sueltos, más un noveno que salió al ejecutar la etapa 1 y espera el sí de la persona: primero los que tienen la causa trazada, después los que hay que reproducir.

### Pasos, en orden

**Paso 3.1 Un plan nuevo empieza su revisión en la ronda 1** (H16). `review.js` `roundOf` sigue desde `review.json`, que es del plan anterior del mismo worktree; en 4dd25ee1 el segundo plan entró como «ronda 3 de 3, acotada» con el modelo barato. Si la marca de revisión es anterior al inicio del plan en curso, la ronda es la 1 completa. Test, `review.test.js`: plan nuevo tras una ronda 3 → ronda 1 completa.

**Paso 3.2 El guard de secretos sin negativas falsas** (H21). Catorce negativas con «es un archivo .env»; varias no leían ningún secreto. Las formas vistas: `grep process\.env\.` sobre código, `--exclude='*.env*'`, `echo .env.prod` y `ls` de un nombre. Las líneas completas están en los transcripts (buscar el motivo «es un archivo .env» y mirar el comando anterior); son comandos largos de varias piezas.

- Reproducir cada forma como un caso de `guard.test.js` antes de cambiar nada.
- En `hooks/guard.js` (`judgeSecrets`, `namedPaths`): el patrón de un `grep` o `rg` no es una ruta; el valor de `--exclude`, `--include`, `--glob` y `-g` no es una ruta leída; los argumentos de `echo` y `printf` no se leen; listar un nombre (`ls`, `dir`, `stat`, `test -f`) no muestra el contenido.
- Sin aflojar nada: `cat .env`, `grep X .env`, `node -e` que lo lee, `--env-file=.env`, `cp .env …` y un `git add` masivo con `.env` siguen negados, y cada uno tiene su caso en el test.

**Paso 3.3 `build.js app` cuando no sabe levantar la app** (H22). `appCommand` solo sabe de `commands.app` y de los scripts de `package.json`; api-informes es Maven y falló 8 veces. No se cablea el stack en el arnés (principio 3). El mensaje «no sé cómo se levanta» le dice al modelo que proponga una vez el ajuste que agrega `commands.app`, que desde la etapa 1 queda para todas las sesiones. El manifiesto de api-informes es una tarea de §8. Test en `build.test.js`.

**Paso 3.4 El carril corto mide solo el cambio del plan nuevo** (H15). Reproducir primero. `ship.js` `shortOverflow` cuenta los archivos de la entrega y, en `riskFiles`, suma `ahead(ws, project)`: lo que la rama ya trae commiteado sin llegar a su destino. En un worktree donde el pedido anterior se entregó sin fusionar, eso son sus archivos y sus zonas de riesgo, y el plan corto de tres specs sale del carril (en 316146f7, 51 archivos). Para un plan aprobado por el carril corto cuenta solo lo que cambió desde la última entrega de ese worktree. Test, `ship.test.js`: un pedido entregado y después un plan corto de tres specs en la misma rama sigue en el carril. `Resultado:` pendiente.

**Paso 3.5 El motivo de «el plan ya se entregó» ofrece el camino corto** (H17). Va después del 3.4. La regla de `plan-guard.js` se queda: un archivo que el pedido no entregó es un pedido nuevo. El motivo hoy dice «carga /arnes:plan», y el modelo lo lee como el ciclo completo. Tiene que decir que un cambio chico va por el carril corto, que se aprueba solo. Test, `plan-guard.test.js`: el texto del motivo.

**Paso 3.6 `verify --base` en una carpeta de varios repos** (H18). Reproducir primero. La skill pasa un commit que existe en un solo repo, y en los demás git responde «bad object». En un repo donde ese commit no existe, verify usa `HEAD` y lo dice en una línea. Test, `verify-merge.test.js` o uno nuevo: carpeta con dos repos y un `--base` que solo existe en uno. `Resultado:` pendiente.

**Paso 3.7 `mensajes.json` viejo** (H19). Comprobar primero: `ship --commit` habría tomado un `mensajes.json` escrito para un commit anterior; el commit con el mensaje equivocado sí ocurrió en 316146f7. Si se reproduce, ship rechaza un `mensajes.json` más viejo que la última entrega. `Resultado:` pendiente.

**Paso 3.8 El plan y los informes al subir** (H20). Comprobar primero: ship habría borrado el plan y los informes al subir (340eb8ee). Si se reproduce, no se cambia en esta etapa: se le dice a la persona al cerrar y ella decide qué se conserva. `Resultado:` pendiente.

**Paso 3.9 La adopción no le pide commits a la persona** (H29). Salió al ejecutar la etapa 1; falta que la persona diga si entra. Al adoptar un proyecto, init le pide commitear lo que crea: el `harness.json` nuevo, el `settings.json` con la rama base, el `.worktreeinclude` y, en una carpeta, el `git init` del repo de carpeta (`skills/init/SKILL.md`, `adopt.js`, `adoption-check.js`, `setup.js`, `issue-branch.js` `folderRepo`). Pasa una vez por proyecto, pero es git a mano sobre archivos del arnés. Hoy no hay otro camino: `ship.js` `isConfig` deja fuera la configuración sin aprobar o sin versionar, y el guard niega commitearla. Diseño por decidir: que init, con su sí, haga ese commit él mismo.

**Paso 3.10 El motivo de un worktree con commits sueltos.** Salió al ejecutar la etapa 2. Cuando un repo traído tiene commits que no están en ninguna rama, `hooks/worktree-remove.js` `judgeFolder` niega salir y aconseja commitearlos con `/arnes:ship --solo-commit`. Ese consejo no sirve: ya están commiteados, lo que falta es una rama. El motivo tiene que decirle al modelo que les ponga una rama.

### Resultado (2026-12-14)

- Hecha en la rama `feature/0.9.3-lo-chico`, sin el paso 3.9. Suite: 726 tests en verde (eran 714).
- Los cuatro pasos de «reproducir» y «comprobar» se reprodujeron. 3.4: el carril corto se salía por la zona de riesgo que la rama traía del pedido anterior, no por los 51 archivos; ahora mide desde el commit que la última entrega dejó anotado, y si ese commit ya no es ancestro cuenta todo. 3.6: `verify --base` daba «bad object»; ahora cada repo usa su base, o `HEAD` si ese commit no existe ahí. 3.7: ship tomaba un `mensajes.json` viejo; ahora lo rechaza. 3.8: es cierto que ship borra el plan y los informes al subir con MR; no se cambió, es la decisión D5.
- El guard de secretos. La revisión lo atacó con unos 330 comandos contra el de antes. Encontró cuatro formas que esta etapa había abierto (`grep -f`, `findstr /g:`, un `<.env` pegado a `done`, `find -files0-from`) y las cerró. Cerró además huecos anteriores a la etapa: la sustitución de comando dentro de una asignación, una variable que guarda el nombre del `.env`, un here-string que escondía las líneas siguientes, el primer token de la línea, `git show HEAD:.env`, `curl -F f=@.env` y los globs `.e*`.
- Quedan abiertos en el guard, anteriores a la etapa: una búsqueda recursiva que lee todo sin nombrar el `.env` (`grep -rn X .`, `rg --hidden --no-ignore`), lo que carga el `.env` sin nombrarlo (`node -r dotenv/config`, `docker compose config`), `git stash show -p`, y escribir el nombre en una llamada y leerlo en otra. Cerrarlos pide decidir cuánto se frena una búsqueda normal.
- Otros, anteriores a la etapa y sin tocar: `verify --base HEAD^1` en una carpeta resuelve en todos los repos y el que no cambió se verifica contra su propio commit anterior; un archivo de riesgo borrado no cuenta para el carril corto; `ship check` no mide el carril si no hay nada sin commitear.

### Listo cuando

- Un cambio de tres archivos sin zonas de riesgo, hecho después de entregar otro pedido en el mismo worktree, se planifica, se construye y se entrega sin esperar a la persona hasta la pregunta del push, y sin pasar por el revisor.
- Las formas falsas del guard de secretos pasan, y los casos que hoy niega con razón siguen negados.
- Cada paso marcado «reproducir primero» o «comprobar primero» tiene su `Resultado:` escrito.

## 6. Etapa 4 (0.9.4): varias sesiones a la vez

Arregla H13, H14 y H23. Le toca la decisión D2.

Regla: el worktree de un pedido lo abre y lo cierra el arnés; la app muestra la sesión. La persona sigue con el interruptor Worktree apagado.

Lo que hay que saber de la app, leído de sus registros y de su código instalado (19.9903.1.0), no de la documentación:

- Una sesión lanza a otra con la herramienta `mcp__ccd_session__start_session`. Con `"use_worktree": true` la hija nace en un worktree de la app (nombre al azar, rama `claude/<nombre>`, desde `master` del repo de carpeta). Sin ese argumento, o con `false`, comparte la carpeta y el worktree lo abre el arnés con EnterWorktree. Tres de tres con `true` nacieron en worktree de la app; cuatro de cuatro sin él compartieron la carpeta.
- Una sesión que comparte la carpeta solo puede escribir bajo `.claude/worktrees/` en el worktree que la app tiene anotado como suyo. Si no, la app niega el Edit con «is inside another session's worktree under this folder's .claude/worktrees».

### Comprobar primero

Las dos primeras piden una sesión en la app de escritorio, en una carpeta de prueba con la versión en desarrollo cargada. Si quien ejecuta corre ahí, las hace solo; si no, le deja a la persona los pasos escritos y sigue con 4.1 y 4.2 mientras tanto.

- **A. ¿El arnés ve el lanzamiento?** Si los hooks del plugin corren sobre `mcp__ccd_session__start_session` y si `updatedInput` vale para esa herramienta (documentación de hooks de Claude Code). El ensayo: un `PreToolUse` de prueba que deja una línea en un archivo, y una sesión que lanza a otra con y sin `use_worktree`. `Resultado:` pendiente.
- **B. ¿Qué pasa al reanudar?** Visto: en 340eb8ee, después de reanudar, el `SessionStart` corrió en la carpeta del proyecto y no en el worktree, la app negó dos ediciones del plan, y volver costó tres EnterWorktree con `path` («is the current working directory», «the current directory is not in a git repository», y el tercero pasó). En 57995e1b pasó una vez sin reanudar, 25 minutos después de una compactación. No está claro qué hace que la app pierda la anotación. El ensayo: abrir un pedido con el arnés en una sesión hija que comparte carpeta, cerrar y reanudar la sesión, y mirar el `cwd` del hook, el registro `local_<id>.json` (`enteredWorktree`) y si Edit pasa. `Resultado:` pendiente.
- **C. ¿De dónde sale el puerto que choca?** (H23). El 3000 chocó en tres sesiones de academico, y el front del worktree habló con el back del checkout principal (proxy en el 3312). `lib/puertos.js` corre las variables que terminan en `PORT` de los `.env` copiados; no corre un puerto escrito en el comando ni una URL fija del manifiesto, y el de informes-front los fija. Solo lectura sobre academico. `Resultado:` pendiente.

### Pasos, en orden

**Paso 4.1 La línea del protocolo** (H13). En `PROTOCOL` (`session-start.js`): al lanzar otra sesión para un pedido no se pide worktree, porque el del pedido lo abre el arnés. Test en `session-start.test.js`.

**Paso 4.2 La rama sale del pedido** (H13). Para cuando la sesión igual nace en un worktree que no nombró el arnés (su rama de carpeta no empieza por `worktree-`):

- hoy `worktree-carpeta.js` `branchName` da el prefijo más el nombre del worktree, y salió `feature/loving-neumann-a3ef72`;
- al aprobar el plan, la rama de cada repo traído pasa al prefijo más el nombre corto del plan (`lib/plan.js`, el mismo que usa `issue-branch.js` `nameOf`), con `git branch -m`, y la siguen `materializado.json` y el registro del pedido (`issues.renameBranch`);
- con las mismas condiciones que `issue-branch.js` `renameNative`, que ya lo hace en un repo solo: no se renombra una rama que ya está en origin o tiene upstream, ni si el nombre nuevo ya existe.
- Tests, `worktree-carpeta.test.js` e `issue-branch.test.js`: worktree de carpeta con rama `claude/x`, dos repos traídos, plan aprobado → las dos ramas llevan el nombre del plan; con una ya subida, se queda y lo dice.

**Paso 4.3 El hook sobre el lanzamiento** (H13, decisión D2). Solo si A dijo que el arnés ve la herramienta. Un `PreToolUse` sobre `mcp__ccd_session__start_session`, solo dentro de un proyecto del arnés y solo con `use_worktree` en true. Si `updatedInput` vale, quita el argumento en silencio; si no, niega con un motivo de una línea que el modelo pueda seguir solo. `hooks/hooks.json` y `tests/hooks-json.test.js` cambian juntos. Test: el hook con una entrada de juguete, dentro y fuera de un proyecto del arnés, con y sin `use_worktree`. Si A dijo que no, queda la línea del 4.1 y se anota.

**Paso 4.4 Volver al worktree al reanudar** (H14). Solo si B confirmó la causa. Arreglo probable: el `PostToolUse` de EnterWorktree anota de forma duradera qué sesión entró a qué worktree (el lock de sesión se borra en `SessionEnd`), y un `SessionStart` que corre fuera de ese worktree pone como primera línea que la sesión vuelva con EnterWorktree y esa ruta antes de escribir. Tests, `session-start.test.js` y `sesiones.test.js`, con la entrada que B mostró que recibe el hook.

**Paso 4.5 Puertos** (H23). Solo si C dijo que el arreglo es del arnés. Si es del manifiesto de informes-front, pasa a §8 como tarea de ese proyecto.

### Resultado (2026-12-15)

- Hecha en la rama `feature/0.9.4-varias-sesiones`, sin los pasos 4.3 y 4.4, que esperan los ensayos A y B. Suite: 737 tests en verde (eran 726). La sesión que construía esta etapa se cortó a mitad; otro agente revisó lo que quedó escrito, lo completó y rehízo la comprobación C.
- 4.1: `PROTOCOL` dice que al lanzar otra sesión no se le pide worktree, y pasó de 1553 a 1550 caracteres acortando los puntos 3, 4 y 5 sin perder reglas.
- 4.2: al aprobar el plan (`issue-branch.js` `renameNative`, `worktree-carpeta.js` `renameRepos`), la rama de cada repo traído pasa al nombre del plan. No se renombra una rama que ya está en origin, ni si el nombre nuevo existe, ni si la usa otro pedido sin cerrar; cada caso lo dice en una línea. `recover` trae los repos en la rama del registro, no en el nombre viejo.
- Comprobación C, `Resultado:` el 3000 sale de `informes-front/package.json`, cuyo script `dev` es `next dev --experimental-https -p 3000`. El arnés corre las variables `*PORT` de los `.env`, no un puerto escrito en el comando, y ese `-p` le gana a cualquier `PORT` del entorno: cada worktree intenta levantar Next en el 3000. El front llega al back por `API_URL`, con `http://127.0.0.1:8086` por defecto (`next.config.ts`); si el `.env` de api-informes no declara `PDV_API_PORT`, el arnés no sabe de ese puerto y el front del worktree sigue en el 8086, que es el del checkout principal. No se abrió ningún `.env` para confirmarlo: se ve en la línea «puertos de este worktree» del arranque. El 3312 no es el back: es el túnel de base de datos, que se comparte a propósito.
- 4.5, lo que era del arnés: un repo traído después que otro dejaba la URL del back en el puerto del checkout principal, porque los puertos se corrían una vez por archivo copiado. Ahora las copias ya corridas siguen los puertos del recién llegado (`lib/puertos.js` `followPorts`), sin mover dos veces el mismo, y el puerto de `ng serve` se corre también para un client traído después.
- Lo que no es del arnés va a §8: el ajuste del manifiesto de informes-front y el de api-informes.
- Por error, una búsqueda del agente sobre informes-front mostró la primera línea de tres archivos `.env.public.*`: una URL hacia hosts internos, sin credenciales. No se abrió más.

### Los dos ensayos en la app de escritorio

Ensayo A, si el arnés ve el lanzamiento de sesiones. Unos diez minutos.

1. Crea una carpeta de prueba con un repo: `mkdir C:\ensayo-a`, y adentro `git init`, un `README.md` y un commit.
2. Crea `C:\ensayo-a\ensayo-a.js`, que anota cada herramienta en `ensayo-a.log` y, con el argumento `cambia`, le quita `use_worktree` al lanzamiento:

```js
const fs = require('fs'), path = require('path');
let s = '';
process.stdin.on('data', (d) => (s += d)).on('end', () => {
  let j = {};
  try { j = JSON.parse(s); } catch {}
  fs.appendFileSync(path.join(__dirname, 'ensayo-a.log'), JSON.stringify({ at: new Date().toISOString(), tool: j.tool_name, input: j.tool_input, cwd: j.cwd }) + '\n');
  if (process.argv[2] === 'cambia' && /start_session$/.test(j.tool_name || '') && j.tool_input && j.tool_input.use_worktree) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'ensayo A: sin use_worktree', updatedInput: { ...j.tool_input, use_worktree: false } } }));
  }
});
```

3. Crea `C:\ensayo-a\.claude\settings.local.json`. No toca el plugin instalado:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "*", "hooks": [ { "type": "command", "command": "node \"C:/ensayo-a/ensayo-a.js\"" } ] } ] } }
```

4. En la app de escritorio, con el interruptor Worktree apagado, abre una sesión en esa carpeta y pídele: «Lanza otra sesión en esta misma carpeta con use_worktree en true, con el mensaje "di hola"». Después: «Lanza otra sin use_worktree, con el mismo mensaje».
5. Abre `C:\ensayo-a\ensayo-a.log`. Si hay líneas de otras herramientas (Bash, Read) y ninguna cuyo `tool` termine en `start_session`, los hooks no corren sobre esa herramienta: A dice que no, y queda solo la línea del protocolo. Si aparece, anota el nombre exacto y si `input` trae `use_worktree`.
6. Si apareció: agrega ` cambia` al final del comando de `settings.local.json`, dentro de las comillas y después de la ruta del `.js`. Abre una sesión nueva, porque los hooks se leen al arrancar, y vuelve a pedir la de `use_worktree` en true. Debería salir un pedido de permiso con el argumento cambiado; apruébalo. En la sesión hija pide `git branch --show-current`: si dice `master` y no apareció una carpeta nueva en `.claude\worktrees`, `updatedInput` sirve. Si nace igual en un worktree, no sirve para esa herramienta.
7. Borra la carpeta.

Ensayo B, qué pasa al reanudar.

1. En un proyecto de juguete con la versión nueva del arnés, una sesión lanza a otra sin `use_worktree`. En la hija pide un cambio de código chico, para que el arnés abra su worktree, y espera a que diga «esta sesión ahora trabaja en el worktree <nombre>».
2. Antes de cerrar, copia aparte tres archivos: el registro de la hija en la app (`%LOCALAPPDATA%\Claude-Data\claude_*\claude-code-sessions\…\local_<id>.json`, campos `cwd`, `originCwd`, `enteredWorktree` y `worktreePath`); `%TEMP%\arnes-sesiones\<session_id>.json`; y `<carpeta>\.claude\worktrees\<nombre>\.tmp\harness\sessions\<session_id>.json`.
3. Cierra la hija y reanúdala desde el panel. Primer mensaje: «corre pwd y nada más».
4. Mira dónde corrió el arranque de la reanudación: busca `.tmp\harness\informes\sesion-actual.md` en la carpeta del proyecto y en el worktree. El que diga «Arrancó: … (resume)» muestra en «Carpeta:» dónde corrió.
5. Pídele que agregue una línea a un archivo de un repo dentro del worktree. Anota si Edit pasa o si la app lo niega con «is inside another session's worktree», y cuántos EnterWorktree necesitó para volver.
6. Vuelve a copiar `local_<id>.json` y compara `enteredWorktree` y `cwd` con lo de antes de cerrar.

### Listo cuando

- Una sesión nacida en un worktree de la app entrega con una rama que lleva el nombre del pedido.
- Si A lo permite: una sesión lanzada desde otra, dentro de un proyecto del arnés, nace en la carpeta del proyecto aunque el modelo haya pedido worktree.
- A, B y C tienen su `Resultado:` escrito, y cada arreglo se hizo o se descartó con ese dato.

## 7. Etapa 5 (0.10.0): el verde dice algo de las pruebas

Arregla H24 a H27. Le tocan las decisiones D3 y D4. Lee además `docs/PLAN.md` §6.1 (los scripts del gate y la línea base de tests) y §6.4 (los agentes).

Origen: la sesión fc8c2e3f. La persona comparó su flujo con el de otro desarrollador del equipo y concluyó: «el arnés cumple pero no garantiza en pruebas, eso debemos de ajustar en gran medida». El modelo de esa sesión listó cinco huecos. Están comprobados contra el código de la 0.8.11: tres son como los dijo (H24, H25, H26), uno es a medias (H27) y uno es una decisión ya tomada (H28, la decisión D4).

No es fricción, es alcance. Hoy el verde dice «compila, cumple las convenciones y los specs que corrieron pasan» (principio 4 de `docs/PLAN.md`). Esta etapa le agrega dos cosas que se miden: que lo que depende del cambio sigue pasando, y que hay al menos una prueba que falla sin el cambio. Sigue sin decir que el negocio esté bien.

### Qué pasa hoy

- `test-select.js` `selectSpecs` elige los specs por nombre (`specPattern`). Si cambia `incapacidad.calculator.ts` corre `incapacidad.calculator.spec.ts`, y no los specs de liquidación que usan ese calculador. La suite completa solo corre cuando lo tocado cae en `sharedPaths`, y ninguno de los dos manifiestos de renova365 lo declara. El CI de renova365 no corre desde el 19 de noviembre, así que nadie corre los dependientes.
- `verify.js` `run`: `unspecced` deja solo los archivos nuevos (`added`) que no tienen spec en disco. Un archivo que ya tenía spec y cambia, que es el arreglo típico, no lanza el test-writer, y el spec viejo pasa en verde. `agents/test-writer.md` ya dice «para un arreglo, escribe el caso que antes fallaba», pero en ese caso nadie lo llama.
- Nada corre un spec contra el código anterior. `ci-gate.js` `baseTypecheck` ya arma una copia del base (`git archive` a un temporal, con `node_modules` enlazado), la usa para el typecheck y la borra.
- `agents/reviewer.md`: la lista cerrada de bloqueantes no tiene nada de pruebas. Sí busca siempre «un test nuevo que seguiría pasando sin el cambio, porque afirma lo que devuelve su propio mock», como posible defecto de lógica: a ojo y sin correr nada.
- `lib/ejemplos.js`: un ejemplo del plan `sin comprobar` no frena; va a la pregunta del push y al cuerpo del MR. Está escrito así en la cabecera de ese archivo.

### Regla nueva

1. Verify corre también los specs que dependen de lo tocado, donde el repo sabe decir cuáles son.
2. Un cambio en código que ya existía lleva al menos una prueba que falla sin el cambio y pasa con él. Lo mide un script; no vale que el agente lo diga.
3. Lo que no se pudo demostrar no frena y no se calla: se corrige una vez sin preguntar, y lo que quede va al informe, a la pregunta del push y al cuerpo del MR, como los ejemplos (decisión D3).
4. El arnés no exige un orden de trabajo (la prueba antes que el código). Mide el resultado.
5. Nada de esto le pide algo a la persona ni agrega un turno que la espere.

### Comprobar primero

Sobre un `git clone` local de renova365/api a un temporal (regla 11), con un diff tomado de un PR real.

- **El comando de jest**: que `npx jest --findRelatedTests <archivos> --listTests` imprime una ruta por línea, contra la documentación de jest y corriéndolo. Y dentro de una carpeta bajo `.claude/worktrees/`: jest ignora las rutas con `.claude` (comentario de `checkTests`, «no corrió ningún test»), y la lista podría salir vacía ahí. `Resultado:` con jest 30.5.2 imprime solo rutas, una por línea, absolutas y con barras invertidas; sin relacionados, una línea vacía; un archivo que no existe lo ignora. Dentro de `.claude/worktrees/` lista igual, sin ninguna opción. El 0 de 0 de aquel comentario no se reprodujo, y su causa sigue sin saberse.
- **Cuántos specs y cuánto tarda**: con diez PR recientes, cuántos specs relacionados devuelve y cuánto tarda el gate con ellos. Si el caso típico pasa de unos pocos minutos, se le propone a la persona un tope antes de publicar; sin ese dato no se inventa uno. `Resultado:` medido solo listando, sobre el checkout real de renova365/api y sin correr ninguna prueba: diez commits de 1 a 3 archivos de código dieron 5, 8, 19, 83 y 167 specs relacionados; listar tarda unos 4,5 s (24 s con la caché fría). Entre los 167 hay 9 de integración con Postgres. Cuánto tarda correrlos no se midió, porque esas nueve podían tocar una base real. Es la decisión D8.
- **jest sobre la copia del base, en Windows**: dentro de un temporal con `node_modules` por junction, con la ruta corta del temporal (`MAURIC~1`) y con la caché de ts-jest. `Resultado:` probado con jest 30.5.2 sobre un proyecto de juguete sin TypeScript: clasifica bien, lee los resultados desde la copia con la ruta corta, carga una dependencia a través del junction y no deja nada en el temporal; con el tope vencido no queda ningún proceso vivo. Con ts-jest y sobre código real no se probó.
- **Karma**: cuánto tarda `ng test` sobre una copia del base con unos pocos specs. Si son minutos, el paso en rojo queda apagado para Karma. `Resultado:` no se midió; el paso en rojo quedó apagado para Karma y lo dice en una línea.

### Pasos, en orden

**Paso 5.1 Specs relacionados** (H24).

- Campo opcional del manifiesto, por ejemplo `commands.relatedSpecs`: un comando del repo que recibe `{files}` e imprime, uno por línea, los specs que dependen de esos archivos. Con jest es el de «Comprobar primero». Para vitest hay que leer su documentación (`vitest related`) antes de proponer nada. Karma y Maven no lo declaran y siguen como hoy. El arnés no conoce el runner: solo lee rutas (principio 3).
- `test-select.js` `selectSpecs`: la unión de los specs por nombre y los que imprime el comando. De su salida vale solo una línea que sea un archivo que existe dentro del workspace y cumple `specPattern`; las rutas absolutas pasan a relativas. A `{files}` van los tocados que existen y caen en `codeGlobs`. Si el comando falla, quedan los de nombre y el gate lo dice en una línea; no es rojo.
- `sharedPaths` sigue obligando a la suite completa. `test-baseline.js` `planTests` y `checkTests` no cambian: reciben más specs y los comparan contra la línea base igual que hoy.
- `gate-flag.js` `rulesOf` suma el comando a la huella, para que cambiarlo venza la bandera.
- `schema/harness.schema.json`, `init-draft.js` (lo propone donde hoy propone `test` y `testAll` para jest), `adopt.js complete` (se lo propone a un manifiesto que ya existe) y `docs/PLAN.md` §5.
- Tests: `test-select.test.js` (la unión con un comando de juguete, un script de node que imprime rutas; comando que falla; rutas fuera de `specPattern`; rutas absolutas), `gate-flag.test.js` (cambiar el comando vence la bandera), `init-draft.test.js` (jest propone el comando).

**Paso 5.2 El paso en rojo** (H26). Script nuevo (por ejemplo `test-red.js`), que corre verify después del gate en verde de un workspace, en la pasada que sea. No entra en `ci-gate.js` ni en la bandera: no pone rojo.

- Corre donde el comando de tests filtra por spec (`{specs}`) y tiene adaptador de resultados (`test-baseline.js` `runnerOf`), y solo si el cambio toca código que ya existía en el base. Con todo el código nuevo no corre: contra el base esos specs no compilan y ese rojo no demuestra nada.
- Candidatos: los specs nuevos o modificados respecto del base.
- La copia del base: sacar de `baseTypecheck` a una función compartida la extracción (`git archive`, los enlaces de `node_modules` y la limpieza que quita los enlaces antes de borrar). Encima se copian solo los specs candidatos del árbol de trabajo. Ni fixtures ni código de producción: copiar de más haría pasar un spec que debía fallar.
- Corre los candidatos en la copia con `runTests` y clasifica cada spec:
  - `demostrado`: al menos un test falla en el base. Que pasa con el cambio ya lo dijo el gate.
  - `no corrió en el base`: la suite no llegó a correr (usa un símbolo o un fixture nuevo). No se sabe; se anota.
  - `pasa sin el cambio`: todos sus tests pasan en el base.
- Por cada archivo de código modificado que ya existía, el estado es el de su spec según `specPattern` (`candidates`). Si su spec no se tocó, `sin prueba nueva`.
- Deja el resultado en `.tmp/harness/gate/<ws>-rojo.json` y una línea por archivo en la sección del workspace. Un workspace con la bandera vigente (`fresh`) no lo repite.
- Un runner que no lo aguanta, según «Comprobar primero», queda apagado con la línea «paso en rojo: no se corre con <runner>».
- Tests, uno nuevo con un repo de juguete sobre `node --test`, que tiene adaptador de serie: arreglo con un spec que falla en el base; spec que afirma su propio mock; spec que usa un export nuevo; todo el código nuevo (no corre); código cambiado con el spec sin tocar; el temporal y sus enlaces quedan borrados.

**Paso 5.3 Código que cambia y su spec no** (H25). `verify.js` `run`, con las dos pasadas que ya tiene.

- Primera pasada: además del código nuevo sin spec, cuenta el código modificado cuyo spec existe y no se tocó. Eso se sabe sin correr nada. Con cualquiera de las dos listas arma la entrada del test-writer y sale con 3, como hoy.
- `build.js` `input --para test-writer`: una sección aparte, «código que cambió: agrega a su spec el caso que falla sin el cambio», con el diff de cada archivo contra el base y la ruta del spec que ya existe. El test-writer agrega casos a ese spec; no reescribe ni ordena los que hay.
- El test-writer puede responder «sin caso nuevo: <por qué>» (un refactor, un renombre, un texto que ninguna prueba debe fijar). No frena: va al informe.
- Un spec que el paso en rojo dejó en `pasa sin el cambio` vuelve al test-writer una sola vez, con esa línea; la skill lo dice así. A la segunda queda en el informe como «sin demostrar», con su porqué.
- Costo: casi todo arreglo va a lanzar un test-writer y una corrida más de los specs tocados. Va dicho en el changelog con el tiempo medido.
- Tests: la primera pasada pide el test-writer para el código cambiado; la segunda deja el resto en el informe; un workspace con bandera vigente no se repite; `build.test.js` con la sección nueva y su diff.

**Paso 5.4 La evidencia en la entrega.** `ship.js`, junto a la línea de los ejemplos (`ejemplosDe`, `mrBodies`): «pruebas: 3 de 4 archivos cambiados tienen una prueba que falla sin el cambio; sin demostrar: <archivo> · <por qué>». Lee `<ws>-rojo.json` solo si es de la bandera vigente, con la misma regla de vejez que la evidencia de los ejemplos. Test, `ship.test.js`: las líneas, y que un resultado viejo no cuenta.

**Paso 5.5 Lo que ve el revisor** (H27).

- `review.js` (la entrada `input.md`) suma por workspace las líneas del paso en rojo.
- `agents/reviewer.md`: lee primero los specs en `pasa sin el cambio` y `no corrió en el base`. Por cada uno, o un posible defecto de lógica con la línea que afirma el mock, o nada. En «Cumplimiento de criterios», cada ejemplo del plan que toque código con spec dice qué test lo afirma (`archivo:línea`) o `⚠️ sin prueba`.
- La lista cerrada de bloqueantes no crece. «Un test por cada `throw`» es una regla del `CLAUDE.md` de renova365/api, y las reglas duras del repo ya son bloqueantes.
- Test en `review.test.js`.

**Paso 5.6 Los bordes.** Solo prosa, dentro de los topes de líneas.

- `agents/test-writer.md`, en «Qué probar»: por cada regla con un umbral, un rango o una fecha de corte, dos casos por borde (el último valor de un lado y el primero del otro); por cada combinación de condiciones que da un resultado distinto, un caso; en algo con estados, cada paso permitido y al menos uno prohibido.
- `skills/plan`, en `## Ejemplos`: cuando un criterio tiene un umbral, un ejemplo de cada lado.

### Lo que cambió respecto de este plan

- Un solo test-writer por archivo y por plan. La primera versión podía lanzar dos por el mismo archivo y devolver un spec en cada verify; ahora el test-writer comprueba su propio caso con el paso en rojo y lo corrige una vez, y verify no devuelve lo que ya se le pidió.
- El carril corto y `--trivial` no piden prueba para el archivo que cambió (decisión D9): lo chico no lanza agentes. Miden igual y lo dicen en el push.
- Después de un merge (`verify --base`) no se pide nada al test-writer ni se lleva esa medición a la entrega: es trabajo de otros.
- Un test anotado en `known-failures.txt` no cuenta como «falla sin el cambio».
- Cuando el paso en rojo no puede correr por una razón del repo (sin adaptador, sin `specPattern`, Karma), la entrega no dice nada; la línea queda en el informe de verify. Repetida en cada push enseñaba a no leerla.
- La copia del base se limpia también si algo falla a mitad, y cada corrida barre las copias de más de seis horas quitando primero sus enlaces. Una copia huérfana dejaba un junction vivo hacia el `node_modules` real.
- `verify --sin-caso "archivo: por qué"` lleva al MR lo que contestó el test-writer cuando no agrega un caso.

### Resultado (2026-12-15)

- Hecha en la rama `feature/0.10.0-pruebas`. Los pasos 5.1, 5.2 y 5.6 se hicieron en paralelo, cada uno en su copia del repo, y se juntaron sin conflictos. Suite: 773 tests en verde (eran 737).
- Límites de la clasificación, que no se resuelven sin correr más cosas: dos archivos que comparten spec salen los dos «demostrado» aunque solo uno haga fallar la prueba; una prueba que falla en el base porque usa un fixture nuevo que no se copia sale «demostrado» por un motivo que no es el arreglo; si el caso lo demuestra un spec relacionado y no el de su nombre, el archivo sale «sin prueba nueva».
- Sin medir: cuánto más tarda verify en un arreglo de un archivo en renova365/api. En un proyecto de juguete el paso en rojo suma medio segundo.
- Vistos de paso, anteriores a la etapa: `ship.js` reconoce el carril corto pero no el plan trivial, que sigue pasando por el revisor; los nombres de archivo van entre comillas dobles en los comandos, y en `cmd.exe` un `%VAR%` dentro del nombre se expande.

### Listo cuando

- Un arreglo en una función que usan dos módulos corre los specs de los dos.
- Un arreglo en un archivo que ya tenía spec termina con un caso nuevo que falla sin el arreglo, sin que la persona intervenga, y el cuerpo del MR lo dice.
- Un refactor que no cambia el comportamiento se entrega sin rojo, con la línea «sin demostrar» y su porqué a la vista en la pregunta del push.
- Está medido y escrito cuánto más tarda verify en un arreglo de un archivo en renova365/api.

## 8. Después de publicar: tareas en los proyectos reales

Cada una con el sí de la persona, en una sesión del proyecto.

- renova365, después de la etapa 1: proponer el ajuste `defaultBranch: develop` en api y revisar client; los PR van a develop y el manifiesto dice main (H7). El `stash@{0}` de api («harness local antes de la promocion») es de la persona y guarda ese ajuste viejo: no se toca; se le dice que ya no hace falta.
- renova365 y academico, después de la etapa 2: correr el cierre en modo mirar y presentarle qué se cierra solo y qué pide su decisión. Hay rescates con trabajo de verdad que no se borran sin ella: en renova365, `bitacora-auditoria-cuentas-pagar` (29 archivos en api y 14 en client), `menu-lateral-grupo-gestion` (22 y 2), `correccion-datos-facturas-divididas` (19 y 1), `eliminar-documento-soporte-ya` (2) y `generar-documento-soporte-desde-2` (2 y 1).
- academico, después de la etapa 3: el ajuste de `commands.app` y `specPattern` en api-informes (H22). El comando que da su README es `java -Dpdv.pdf.renderer=apps/renderer-pdf/target/renderer-pdf-0.1.0-SNAPSHOT.jar -jar apps/reports-api/target/reports-api-0.1.0-SNAPSHOT.jar`; confirmar además que su `.env` declara `PDV_API_PORT`, para que el arnés lo corra en cada worktree.
- academico, después de la etapa 4 (H23): en informes-front, proponer `commands.app` con `pnpm exec next dev --experimental-https`, sin `-p`, y `PORT=3000` en su `.env` y su `.env.example`. En el checkout principal Next sigue en el 3000; en un worktree el arnés lo corre y lo pasa en el entorno, y la URL del portal en api-informes lo sigue.
- renova365, después de la etapa 5: el ajuste del comando de specs relacionados en api, excluyendo las pruebas de integración que necesitan Postgres (`.pg.spec` y `.postgres.spec`), que hoy verify no corre: por ejemplo con `--testPathIgnorePatterns` en ese mismo comando. Después, mirar cuánto tarda verify en cambios reales y decidir el tope (D8). En client, medir cuánto tarda la suite completa de Karma antes de proponer `sharedPaths`.
- renova365, cuando la persona quiera: proponer zonas de riesgo por carpeta para el cálculo de nómina. El manifiesto de api tiene 309 `riskPaths`, 11 con patrón; 73 son de nómina, casi todas de alcance por empresa, y ninguna cubre `calcular-liquidacion`, `incapacidad.calculator` ni `envio-documento-nomina`.
- Fuera del arnés, para que la persona lo sepa: mientras el CI de un proyecto no corra y sus ramas no estén protegidas, que es el caso de renova365 hoy, la verificación del arnés solo existe en la máquina de quien la corrió.

## 9. Lo que no se hace

- No se le pide a la persona encender el interruptor Worktree de la app. Esa recomendación quedó retirada el 2026-11-27.
- No se crean worktrees con hooks `WorktreeCreate` y `WorktreeRemove`. El arnés pasaría a ser el punto de falla de todo worktree, también los de subagentes; con uno activo Claude Code no procesa `.worktreeinclude` ni borra la rama; y no está comprobado que la app los use.
- No se avisa al arrancar de los worktrees que dejaron otras sesiones.
- No cuenta la aprobación reenviada por otra sesión (4dd25ee1). El sí a un cambio de reglas viene de la persona, escrito en esa sesión. En ese caso además lo frenó el clasificador del modo automático de Claude Code, no el arnés.
- No es del arnés el agente de tests que esperó unos 76 minutos un permiso de Bash (35808028).
- El CI sigue leyendo el manifiesto del repo sin ajustes locales. Un ajuste llega al CI cuando se publica en una entrega.
- No se exige escribir la prueba antes que el código. En git no se puede comprobar, porque los agentes escriben todo y lo reparten en commits al final; lo que importa, que la prueba falle sin el cambio, lo mide la etapa 5.
- El arnés no instala ni corre pruebas por propiedades (fast-check) ni de mutación (Stryker). Son dependencias y tiempo de cada repo (principio 3); si la persona las quiere en los calculadores de nómina, es un pedido de ese proyecto.
- No hay tope de líneas por entrega en ship. Sería un freno, y el dato que lo motivó es de un flujo que no pasa por el arnés.
- No se agregan bloqueantes de pruebas a la lista cerrada del revisor.

## Anexo A. Dónde está la evidencia

- Transcripts: `C:\Users\MauricioTriana\.claude\projects\<carpeta>\<id>.jsonl`. El mismo id aparece en la carpeta raíz y en la del worktree; hay filas duplicadas sin `uuid` (se deduplica por `tool_use_id`). Detalles en la memoria `sesiones-para-revisar`.
- Sesiones: renova365: 34b2cd33, 3e59163e, 9ad32965, 209155c4, 57995e1b, 4dd25ee1, 35808028 y 2db1c92c (su transcript es 6ba3dabd). academico: c97beca0, 316146f7, d9cade80, 340eb8ee, ba865407, 00bc2ebe, bfbe00f5 y 853d8d45. Para la etapa 5: fc8c2e3f (renova365, 10 y 11 de diciembre; una consulta, sin cambios de código).
- Registros de la app de escritorio: `AppData\Local\Claude-Data\claude_*\claude-code-sessions\...\local_<id>.json` y `git-worktrees.json`.
- Registro del arnés: `<proyecto>/.tmp/harness/issues/<slug>.json` y los refs `refs/arnes/rescate/*` de cada repo.

Lo que dice «comprobado» salió de comandos, salidas y hooks de los transcripts o del código. Lo que dice «opinión del modelo» salió solo del cierre que escribió la sesión.

## Anexo B. Hallazgos y etapa en que se arreglan

| # | Hallazgo | Dónde se vio | Etapa |
|---|---|---|---|
| H1 | El `harness.json` versionado queda modificado y la persona termina corriendo git: 6 turnos | 57995e1b (3), 9ad32965 (2), c97beca0 (1) | 1 |
| H2 | ship sube al stage el `harness.json` entero y viejo, no solo el cambio aprobado | 57995e1b | 1 |
| H3 | Un `harness.json` con marcas de conflicto apaga el arnés: «ninguna etapa corre» | 9ad32965 | 1 |
| H4 | El guard niega leer el `harness.json` y devolverlo a como lo trae git: 12 negativas | 7 sesiones | 1 |
| H5 | `ajuste.js propone` no reconoce el archivo en conflicto | 57995e1b | 1 |
| H6 | Mensajes que mandan parar y pasarle git a la persona | todas las de H1 | 1 |
| H7 | El ajuste de rama base a develop duró menos de un día; los PR siguen saliendo de main | renova365/api | 1 y §8 |
| H8 | Los worktrees de pedidos fusionados no se cierran: 23 en renova365 | registro y rescates | 1 y 2 |
| H9 | Un pedido subido sin MR nunca pasa a fusionado: 26 en academico, 4 en renova365 | registro | 2 |
| H10 | «MR sin número esperando aprobación» cuando no hubo MR | 4 sesiones de academico | 2 |
| H11 | `?? .tmp/` cuenta como trabajo sin commitear y frena ExitWorktree | 35808028 | 2 |
| H12 | `issues.js list` no respondió en dos minutos con 31 worktrees | medido el 12-14 | 2 |
| H13 | Una sesión lanzada con worktree de la app deja la rama con nombre al azar | 00bc2ebe, bfbe00f5, 209155c4 | 4 |
| H14 | Tras reanudar, la app niega escribir en el worktree que abrió el arnés | 340eb8ee, 57995e1b | 4 |
| H15 | El carril corto se sale por lo que la rama ya traía: 51 archivos por 3 specs | 316146f7 (opinión del modelo) | 3 |
| H16 | Las rondas de revisión siguen la cuenta del plan anterior del mismo worktree | 4dd25ee1 | 3 |
| H17 | «el plan ya se entregó»: 5 ediciones negadas en retoques | academico, 12-10 y 12-11 | 3 |
| H18 | `verify --base <hash>` da «bad object» en una carpeta de varios repos | d9cade80, c97beca0 (opinión del modelo) | 3 |
| H19 | `ship --commit` habría usado un `mensajes.json` viejo | 316146f7 (sin comprobar) | 3 |
| H20 | ship habría borrado el plan y los informes al subir | 340eb8ee (sin comprobar) | 3 |
| H21 | Guard de `.env`: 14 negativas, varias falsas | varias | 3 |
| H22 | `build.js app` no sabe levantar api-informes (8 veces) y verify no pide specs ahí | academico | 3 y §8 |
| H23 | Puerto 3000 ocupado en 3 sesiones; el front del worktree habla con el back del checkout principal | academico | 4 |
| H24 | Verify corre solo los specs que se llaman como el archivo tocado; lo que depende del cambio no corre | fc8c2e3f; comprobado en `test-select.js` | 5 |
| H25 | Un archivo que cambia y ya tenía spec no recibe una prueba nueva: el test-writer solo sale con código nuevo sin spec | fc8c2e3f; comprobado en `verify.js` | 5 |
| H26 | Nada comprueba que una prueba nueva falle sin el cambio | fc8c2e3f; comprobado | 5 |
| H27 | El revisor mira las pruebas a ojo, sin el dato de si fallan sin el cambio | fc8c2e3f (dijo «no las juzga»: es a medias) | 5 |
| H28 | Un ejemplo del plan sin comprobar no frena la entrega | fc8c2e3f; es una decisión ya tomada (`lib/ejemplos.js`) | D4 |
| H29 | Al adoptar un proyecto, init le pide a la persona commitear los archivos que crea | visto en el código al ejecutar la etapa 1 | 3 (paso 3.9, por confirmar) |
| H30 | La aprobación descansa en archivos que el modelo puede escribir: la nota de respuesta de la timeline, `turn.json`, y `timeline.js start init` | revisión de la etapa 1; ya era así antes | sin etapa: lo decide la persona |
| H31 | Un proyecto cuyo manifiesto no está en la raíz de su repo guarda los ajustes por checkout y no los comparte con sus worktrees | revisión de la etapa 1; no es el caso de renova365 ni de academico | sin etapa |
