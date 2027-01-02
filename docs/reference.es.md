# Referencia de Imperius

[Volver al README](../README.es.md) · [English](reference.md)

## Requisitos

- Windows, Linux o macOS, con Node.js 22 o posterior y git.
- [Claude Code](https://code.claude.com/docs/en/overview), con la sesión iniciada en una cuenta de claude.ai cuyo plan incluya [sesiones en la nube](https://code.claude.com/docs/en/claude-code-on-the-web).
- La [CLI de GitHub](https://cli.github.com), con la sesión iniciada mediante `gh auth login`.
- Un repositorio en github.com con un remoto llamado `origin`, donde puedas subir y borrar ramas `imperius/*`.
- Sesiones en la nube con acceso a ese repositorio. Para darlo, instala la Claude GitHub App o ejecuta `/web-setup` en Claude Code. Consulta las [opciones de autenticación con GitHub](https://code.claude.com/docs/en/claude-code-on-the-web#github-authentication-options). Si tienes varias cuentas de GitHub, la que cuenta es la conectada a Claude, que puede no ser la que usa `gh`.

## Instalación

### Como plugin de Claude Code

En una sesión de Claude Code:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

O desde tu terminal:

```bash
claude plugin marketplace add cStoneDev/imperius
claude plugin install imperius@imperius
```

El plugin incluye la orden, así que funciona por sí solo. Pídele a Claude que compruebe tus cambios o escribe `/imperius:imperius ci`.

Al empezar una sesión en un proyecto con `imperius.json`, el plugin le dice a Claude qué tareas tiene, en una línea. En cualquier otro proyecto no dice nada.

### En tu terminal

Para usar `imperius` en tu propia terminal:

```bash
git clone https://github.com/cStoneDev/imperius
npm install --global ./imperius
```

Para actualizarla, ejecuta `git pull` en esa carpeta. Los ejemplos siguientes usan esta forma. Si solo tienes el plugin, escribe `/imperius:imperius` seguido de los mismos argumentos.

## Primeros pasos

1. En tu repositorio, crea `imperius.json` y revisa los comandos que propone:

   ```bash
   imperius init
   ```

2. Comprueba que todo está listo. Esto no envía nada:

   ```bash
   imperius doctor
   ```

3. Ejecuta una tarea:

   ```bash
   imperius test
   ```

La primera ejecución crea una sesión en la nube. Claude Code puede preguntar si confías en una carpeta llamada `worktrees/<dueño>-<repositorio>-<id>`: es una copia limpia de tu rama principal que Imperius guarda en su propia carpeta de datos. Imperius nunca responde por ti. En Windows, la pregunta aparece en una ventana minimizada. En Linux y macOS, ejecuta `claude` una vez en la carpeta indicada, acepta y repite la orden.

`doctor` no puede ver si las sesiones en la nube tienen acceso a tu repositorio. Lo sabrás en la primera ejecución.

## Órdenes

| Orden | Qué hace |
|---|---|
| `imperius init` | Crea `imperius.json` para este proyecto. Nunca sobrescribe uno existente. |
| `imperius doctor` | Revisa Node.js, git, Claude Code, la CLI de GitHub, el repositorio e `imperius.json`. |
| `imperius <tarea...>` | Ejecuta una o varias tareas, por ejemplo `imperius test build`. |
| `imperius ci` | Ejecuta las tareas de `ci`. `imperius ci e2e` añade otra. |
| `imperius retry` | Repite las tareas que no pasaron la última vez, con el mismo filtro. |
| `imperius log [tarea] [TEXTO]` | Vuelve a leer el último resultado sin ejecutar nada. Con un texto, muestra las líneas de ese registro que lo contienen. `--all` muestra las últimas ejecuciones. |
| `imperius prs [números]` | Comprueba [pull requests](#pull-requests). |
| `imperius connect <enlace>` | Usa una [sesión en la nube creada por ti](#connect-la-vía-manual). |
| `imperius status` | Muestra lo que este equipo está ejecutando para este repositorio y cómo ha ido cada tarea. |
| `imperius stop` | Detiene las ejecuciones de esta conversación o terminal, también en la nube. |
| `imperius close` | Muestra las sesiones en la nube por archivar. |

| Opción | Qué hace |
|---|---|
| `--filter TEXTO` | Llega a tus tareas en la variable `IMPERIUS_FILTER`. Tus comandos deciden cómo usarla. |
| `--with NOMBRE=CARPETA` | Usa los archivos de una carpeta para [otro repositorio](#varios-repositorios). Se puede repetir. |
| `--changed` | Ejecuta solo las tareas cuyos [`paths`](#opciones-de-una-tarea) son distintos de los de la rama predeterminada. |
| `--force` | Ejecuta también lo que [ya pasó](#lo-que-ya-pasó) con estos mismos archivos. |
| `--fail-fast` | Se detiene en la primera tarea que falle, para que lo sepas antes. La salida nombra las que no se han ejecutado. |
| `--parallel` | No espera a otra ejecución: usa una sesión más en la nube, hasta tres. Cada una gasta uso de tu plan. No tiene efecto con `connect codex:` ni `connect ssh:`. |
| `--allow-public` | Permite una ejecución en un repositorio público. Lee antes [Privacidad](#privacidad). |
| `--dependabot` | Con `prs`, incluye las pull requests de Dependabot. |
| `--all` | Con `close`, muestra las sesiones de todos los repositorios. Con `log`, las últimas ejecuciones. |
| `--done` | Con `close`, olvida las sesiones mostradas. |
| `--help`, `--version` | Muestran la ayuda o la versión. |

| Código de salida | Significado |
|---|---|
| `0` | Correcto |
| `1` | Algo falló |
| `2` | No se pudo comprobar |

Cada tarea se anuncia en cuanto acaba. La salida final muestra una línea por tarea, lo que ha fallado y la carpeta con los registros completos y los artefactos. Lo que ha fallado son las líneas del registro que nombran una prueba fallida o un error, con las repetidas contadas. Si Imperius no reconoce ninguna, muestra el final del registro. Los mensajes están en inglés.

## `imperius.json`

Está en la raíz del repositorio y se guarda en git.

```json
{
  "install": "npm ci",
  "services": ["postgres"],
  "env": { "NODE_ENV": "test" },
  "tasks": {
    "test": "npm test",
    "build": "npm run build",
    "e2e": {
      "run": "npx playwright test --shard=$IMPERIUS_SHARD/$IMPERIUS_SHARDS",
      "timeout": 30,
      "shards": 3,
      "retries": 1,
      "paths": ["web/**", "package-lock.json"]
    }
  },
  "ci": ["test", "build"],
  "artifacts": ["test-results/**/*.png"],
  "timeout": 60,
  "statusContext": "imperius"
}
```

| Clave | Por defecto | Significado |
|---|---|---|
| `tasks` | Obligatoria | Nombres y comandos. Una tarea es un comando o un objeto con `run` y otras [opciones](#opciones-de-una-tarea). Los nombres llevan minúsculas sin tilde, números y guiones. |
| `ci` | Todas las tareas | Tareas que ejecutan `imperius ci` e `imperius prs`. |
| `install` | Ninguno | Comando previo a las tareas. Si falla, no se ejecuta ninguna. Se omite mientras no cambien tus lockfiles ni manifiestos, así que pon las migraciones de la base de datos en una tarea. |
| `services` | Ninguno | `postgres`, `redis` o ambos. Tus comandos reciben `DATABASE_URL` y `REDIS_URL`. |
| `env` | Ninguna | Variables para tus comandos. Solo para valores de prueba: este archivo está en git. |
| `artifacts` | Ninguno | Patrones de los archivos que quieres recibir. Solo se recogen los que escriben las tareas de esa ejecución. |
| `timeout` | `60` | Límite de toda la ejecución, en minutos. |
| `statusContext` | `"imperius"` | Nombre del estado que se publica en las pull requests. `prs` lo lee de la rama principal. |
| `gate` | `false` | Con `true`, [Claude no termina](#el-control-final) si hay cambios sin comprobar. |
| `repos` | Ninguno | [Otros repositorios](#varios-repositorios) que necesitan algunas tareas. |

- Los límites van de 1 a 110 minutos. Una tarea que agota el suyo falla. Una ejecución que agota el total termina con `2`.
- Los comandos corren con `bash` en la raíz del repositorio, en Linux, sea cual sea tu sistema. Se define `CI=true`.
- Las tareas corren en orden, y un fallo no detiene las siguientes.
- Una clave desconocida o un valor incorrecto es un error antes de enviar nada.
- Estos nombres están reservados: `ci`, `prs`, `init`, `doctor`, `connect`, `close`, `status`, `stop`, `retry`, `log`, `help`, `version`, `install` y `merge`.
- La instalación se reutiliza en la misma máquina de la nube mientras no cambien el comando de instalación, `env`, la versión de Node.js ni los archivos de bloqueo de dependencias, como `package-lock.json`, ni los manifiestos, como `package.json`. Si no hay ninguno de los primeros, se instala siempre.
- Los artefactos de más de 50 MB, o que superen 200 MB en total, se descartan con un aviso.

Puedes levantar otros servicios dentro de una tarea, por ejemplo con Docker. La [documentación de Claude Code](https://code.claude.com/docs/en/cloud-environments#installed-tools) enumera lo que incluye la máquina de la nube.

### Opciones de una tarea

| Clave | Por defecto | Significado |
|---|---|---|
| `run` | Obligatoria | El comando. |
| `timeout` | `20` | Límite en minutos. |
| `shards` | `1` | Reparte la tarea entre un máximo de tres máquinas en la nube. Tu comando recibe `IMPERIUS_SHARD` (1, 2, 3) e `IMPERIUS_SHARDS` (el total), que valen 1 cuando no se reparte. |
| `retries` | `0` | Intentos adicionales si falla, hasta 3. Si uno pasa, la tarea pasa y se marca como `FLAKY`, con lo que falló la primera vez. Una tarea que agota su tiempo no se repite. |
| `paths` | Ninguno | Patrones de los archivos que comprueba esta tarea, para `--changed`. Sin ellos, la tarea siempre se ejecuta. Un cambio en `imperius.json` ejecuta todas. |
| `reuse` | `true` | Con `false`, la tarea se ejecuta aunque ya pasara con los mismos archivos. Úsalo si depende de algo externo al repositorio. |
| `repos` | Ninguno | [Otros repositorios](#varios-repositorios) que necesita. |

La primera máquina ejecuta todas las tareas, con la primera parte de las repartidas. Las demás solo instalan y ejecutan su parte, así que una tarea repartida no puede usar lo que construyó otra. Cada máquina es una sesión en la nube y gasta uso de tu plan. Con `connect` solo hay una máquina y no se reparte nada.

### Lo que ya pasó

Si una tarea pasó en las últimas 24 horas con exactamente los mismos archivos y el mismo filtro, Imperius lo dice y no la repite. Hacer un commit no influye, porque no cambia los archivos. Los resultados inestables y las pull requests nunca se reutilizan. El historial está en tu equipo y solo contiene lo que se ejecutó desde él.

### El control final

Con `"gate": true`, cuando Claude va a terminar y los archivos han cambiado desde que empezó la sesión, el plugin los compara con el historial. Si las tareas de `ci` no se han ejecutado con ellos tal como están, le pide a Claude que las ejecute o que te diga que los cambios no están comprobados.

No ejecuta nada por su cuenta, avisa una vez por cada estado de los archivos y no cuenta lo que ya estaba cambiado al empezar la sesión. Solo funciona en Claude Code.

## Varios repositorios

Una tarea puede necesitar otro repositorio, como la API a la que llama una aplicación web:

```json
{
  "repos": {
    "api": { "repo": "my-org/my-api", "install": "npm ci" }
  },
  "tasks": {
    "test": "npm test",
    "e2e": { "run": "npx playwright test", "timeout": 40, "repos": ["api"] }
  }
}
```

- Solo lo traen las tareas que lo nombran en `repos`. Reciben su carpeta en `IMPERIUS_REPO_API`, y ahí se ejecuta su `install`.
- Se usa su rama principal de GitHub. Para usar tu copia, con lo que no tenga commit: `imperius e2e --with api=../my-api`.
- `prs` siempre usa la rama principal de los otros repositorios.
- Sus archivos viajan dentro de la rama temporal del repositorio desde el que ejecutas, así que quien pueda leer ese podría verlos durante la ejecución. Claude no necesita acceso a él. Un repositorio privado nunca viaja por uno público.

## Pruebas de navegador

La máquina de la nube incluye Chromium, y su ruta está en `IMPERIUS_CHROME`. Para usarlo con Playwright sin descargar otro:

```js
use: { launchOptions: { executablePath: process.env.IMPERIUS_CHROME } }
```

En local la variable no existe y Playwright usa su propio navegador. Arranca tus servidores dentro de la tarea o con `webServer`, e indica las capturas y trazas en `artifacts` para traerlas de vuelta.

## Pull requests

```bash
imperius prs          # las abiertas que aún no tienen resultado
imperius prs 12 15    # exactamente estas, aunque ya lo tengan
```

- Cada pull request se fusiona con su base en la nube, y las tareas de `ci` corren sobre esa fusión.
- `imperius.json` se lee de la rama base, para que una pull request no pueda rebajar sus propias comprobaciones.
- Tu equipo publica el resultado con `gh`, como estado del commit exacto que se comprobó. Si la pull request recibe otro commit antes de que la nube la descargue, el resultado es `2` y no se publica nada.
- Van de una en una, y cada estado se publica al terminar su ejecución. Un corte no pierde los anteriores.
- Sin números, se omiten los borradores, Dependabot y los forks. Las pull requests de forks no se comprueban nunca: su código correría con acceso a tu repositorio.
- El estado se mantiene aunque la rama base avance. Para repetir la comprobación, indica el número.

El estado procede de una ejecución iniciada por ti, con tu cuenta de GitHub. No sustituye a un CI que se ejecute por sí solo.

## `connect`: la vía manual

Claude Code solo crea sesiones en la nube desde una terminal real. Imperius abre una ventana minimizada en Windows y un pseudoterminal, con `script`, en Linux y macOS. **La creación automática es experimental en Linux y macOS.** También puede dejar de funcionar en cualquier sistema si Claude Code cambia.

Si en dos minutos no hay sesión, Imperius muestra el comando exacto para crearla a mano y termina con `2`. Ejecútalo, copia el enlace y conéctala desde tu repositorio:

```bash
imperius connect https://claude.ai/code/session_...
```

Una sesión conectada funciona igual en los tres sistemas. Se usa cuando no hay ya una automática en uso, hasta que deje de aceptar mensajes o la olvides.

## Codex Cloud

Con un plan de pago de ChatGPT, las ejecuciones pueden usar la nube de OpenAI en lugar de la de Claude. Necesitas el navegador y la [línea de órdenes de Codex](https://learn.chatgpt.com/docs/developer-commands), no la app de escritorio ni Claude Code.

1. En la web de Codex, prepara un entorno con tu repositorio. Necesita Node.js 22, acceso a github.com, y PostgreSQL o Redis si tus tareas los usan.
2. Crea una tarea en ese entorno con este mensaje: `Ejecuta echo $CODEX_THREAD_ID y responde solo con lo que imprima`.
3. En tu terminal, desde tu repositorio:

```bash
codex login                # solo una vez
imperius connect codex:ID  # lo que respondió la tarea
imperius ci
```

- Crea la tarea en la web. Las que se crean desde la línea de órdenes [no pueden escribir](https://github.com/openai/codex/issues/68605), así que ni siquiera pueden descargar tu código.
- El código y el resultado viajan en ramas temporales, como con Claude, así que ese entorno debe poder subir cambios a tu repositorio. En uno público necesitas `--allow-public`.
- Cada ejecución es un mensaje a esa tarea y gasta del cupo de tu plan. Si la línea de órdenes pierde la conexión, la ejecución sigue: [`a run in a Codex task survives a lost connection`](../test/codex.test.mjs).
- La conexión sirve para todas las ejecuciones de este repositorio hasta que conectes otra o ejecutes `imperius close --done`.
- **Experimental.** Está probado con un Codex simulado, todavía no con una cuenta real.

## Cualquier máquina por SSH

En lugar de una sesión de Claude, una ejecución puede usar una máquina a la que llegas por SSH. OpenAI da ese acceso a la máquina de cada [tarea de Codex Cloud](https://learn.chatgpt.com/docs/environments/cloud-environments), en sus planes de pago. Para esto no necesitas Claude Code, pero con Codex hace falta una vez su app de escritorio.

1. En Codex, crea una tarea en la nube y pídele que deje instalados git y Node.js 22. Añade PostgreSQL o Redis si tus tareas los usan.
2. En la app de escritorio, abre esa tarea y elige **Set up SSH**. Ponle un nombre al perfil, como `codex-demo`, y ejecuta la orden que copia, para aceptar la clave de la máquina.
3. Desde tu repositorio:

```bash
imperius connect ssh:codex-demo
imperius ci
```

- Tu código va directo a esa máquina y el resultado vuelve directo. No se sube ninguna rama a GitHub, así que un repositorio público no necesita `--allow-public`. `prs` sí sigue publicando allí sus estados.
- No interviene ningún agente: Imperius inicia la orden.
- La conexión sirve para todas las ejecuciones de este repositorio hasta que conectes otra o ejecutes `imperius close --done`.
- `postgres` necesita que la conexión entre como root, y PostgreSQL tal como lo instalan Debian y Ubuntu.
- **Experimental.** Está probado contra un servidor SSH real ([`a run on a machine sends nothing to GitHub and brings the result back`](../test/machine.test.mjs)), todavía no contra una máquina de Codex. No está documentado cuánto tiempo sigue despierta esa máquina sin un turno de Codex activo.

## Cómo funciona

1. Imperius crea un commit con los archivos de tu disco, usando un índice de git aparte. Su padre es el último commit de tu rama que ya está en GitHub. Los commits locales sin subir viajan como contenido, no como historial.
2. Añade el ejecutor y el plan, y los sube a una rama temporal, `imperius/<run>`.
3. Pide a la sesión en la nube que arranque el ejecutor. La sesión tiene la instrucción de no editar, no hacer commits y no diagnosticar nada.
4. El ejecutor instala, arranca los servicios, corre las tareas y sube el resultado a `imperius/<run>-r`. Una rama vacía, `imperius/<run>-s`, avisa a tu equipo de que ha empezado y de cómo va cada tarea.
5. Tu equipo descarga el resultado y borra las tres ramas. Las que deje una interrupción las borra una ejecución posterior, cuando tengan más de un día. Si interrumpes una ejecución, o usas `imperius stop`, el ejecutor ve que su rama ya no está y se detiene en menos de un minuto.

El resultado sale de los códigos de salida de tus comandos, no de lo que diga el modelo.

Cada sesión local de Claude Code usa su propia sesión en la nube por repositorio. Una terminal normal usa una por repositorio. Las ejecuciones que comparten sesión esperan su turno, salvo que uses `--parallel` o repartas una tarea.

Las sesiones en la nube solo se pueden archivar en la web. `imperius close` muestra los enlaces. Cuando las hayas archivado, ejecuta `imperius close --done`.

Las sesiones, los resultados y la copia limpia se guardan en `%LOCALAPPDATA%\imperius` en Windows, `~/Library/Application Support/imperius` en macOS y `~/.local/state/imperius` en Linux. Los resultados antiguos no se borran solos.

## Privacidad

- **Qué sale de tu equipo.** Los archivos del repositorio, con tus cambios sin commit, van a GitHub en una rama temporal y de ahí a tu sesión en la nube. Los registros y los artefactos vuelven por el mismo camino.
- **Repositorios públicos.** Cualquiera puede ver esas ramas mientras existen. Imperius se niega a ejecutarse en ellos salvo que añadas `--allow-public`, y eso no se puede fijar en `imperius.json`.
- **Los archivos privados se detectan por el nombre, no por el contenido.** La ejecución se detiene ante archivos nuevos o modificados como `.env*` (salvo `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.tfvars`, claves SSH y archivos de credenciales. Una contraseña dentro de cualquier otro archivo no se detecta. Tampoco se avisa de los que ya están en GitHub y no han cambiado.
- **Si se envió un secreto, cámbialo.** Revócalo y genera otro: borrar una rama no elimina al instante sus commits de GitHub.
- **Tu cuenta de Claude.** Imperius ejecuta el programa oficial `claude` con tu propia sesión. No lee ni guarda tus credenciales.

### Otros servicios que reaccionan a las ramas

Los commits temporales llevan `[skip ci]`, que GitHub Actions respeta en los eventos `push` y `pull_request`. Los workflows que arrancan con otros eventos, como `create` o `delete`, sí pueden ejecutarse.

Los servicios de alojamiento pueden intentar desplegar las ramas temporales. Para excluirlas:

**Vercel**, en `vercel.json`:

```json
{
  "git": {
    "deploymentEnabled": { "imperius/*": false }
  }
}
```

**Netlify**, solo si despliegas todas las ramas. En los despliegues por rama, elige ramas concretas o añade esto a `netlify.toml`:

```toml
[build]
  ignore = 'case "$BRANCH" in imperius/*) exit 0 ;; *) exit 1 ;; esac'
```

Un comando `ignore` sustituye la detección de sitios sin cambios de Netlify: con este, las demás ramas se construyen siempre.

Ambos servicios leen el archivo de la rama que van a desplegar, así que guárdalo antes en un commit.

## Límites

- **No es oficial.** Imperius es un proyecto independiente. Anthropic no lo ha creado, no lo avala y no le da soporte.
- **Consume tu plan.** Las sesiones en la nube cuentan para los límites de uso de tu plan de Claude. Esperar el resultado no: tu equipo solo consulta git.
- **Uso individual.** Anthropic indica que los límites anunciados de sus planes [suponen un uso normal e individual](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Usa Imperius para comprobar tu propio trabajo, con tu propia cuenta. Lee las [condiciones legales](https://code.claude.com/docs/en/legal-and-compliance) y decide si tu uso encaja.
- **Depende de una función que puede cambiar.** Una actualización de Claude Code puede romperlo.
- **Red.** Se aplica el [acceso a la red](https://code.claude.com/docs/en/cloud-environments#network-access) de tu entorno en la nube. Si se bloquea una descarga, por ejemplo la de los navegadores de Playwright, permite allí su dominio.
- **Máquina.** Anthropic documenta unos [límites aproximados](https://code.claude.com/docs/en/cloud-environments#resource-limits) de 4 vCPU, 16 GB de memoria y 30 GB de disco.
- **Los archivos ignorados se conservan entre ejecuciones** en la misma máquina de la nube, como ocurre con `node_modules`. Una caché en una carpeta ignorada puede influir en la ejecución siguiente.
- **No admite** submódulos, Git LFS, pull requests de forks ni servidores git distintos de github.com.
- **Sin secretos.** No hay ningún mecanismo para enviarlos a las tareas.

## Desarrollo

Imperius no tiene dependencias. Para ejecutar sus tests:

```bash
npm test
```

Los tests del ejecutor necesitan Linux, y los de servicios, además, root, PostgreSQL y Redis. En otros sistemas se omiten.

### Versiones

Cada cambio se anota en «Unreleased», en el [historial de cambios](../CHANGELOG.md), como añadido, cambiado, corregido o eliminado. Para preparar una versión:

```bash
node scripts/release.mjs 0.2.0
```

Mueve esas notas a la versión nueva y actualiza los números del paquete y del plugin. Haz commit en `main` y sube la etiqueta `v0.2.0`: un flujo de trabajo pasa los tests y publica el release de GitHub con las mismas notas.

## Evidencias

Cada afirmación indica la prueba automática que la respalda.

| Beneficio | Cómo | Evidencia |
|---|---|---|
| **Comprueba código sin commit** | Incluye los cambios y los archivos nuevos. Los ignorados no se envían. | [snapshot includes edits and untracked files, skips ignored ones](../test/snapshot.test.mjs) |
| **No toca tu trabajo** | Tu rama, tu índice y tus archivos quedan como estaban. | [snapshot leaves HEAD, index and files untouched](../test/snapshot.test.mjs) |
| **Las pull requests se comprueban ya fusionadas** | Cada una se fusiona antes con su base. Un conflicto cuenta como fallo. | [pr merges into base](../test/runner.test.mjs), [pr conflict is a failed step named merge](../test/runner.test.mjs) |
| **Lo que no se comprobó nunca cuenta como correcto** | Un resultado perdido, incompleto o contradictorio tiene su propio código de salida, `2`, y no publica ningún estado. | [exitCode](../test/results.test.mjs), [publish says nothing when it could not check](../test/pulls.test.mjs) |
| **Los archivos que parecen privados detienen la ejecución** | Si un archivo nuevo o modificado tiene nombre de secreto, no se envía nada. | [refuses private files that are untracked](../test/snapshot.test.mjs), [refuses private files committed locally but never pushed](../test/snapshot.test.mjs) |
| **Lees lo que ha fallado, no todo el registro** | Se omiten las líneas de lo que ha pasado. | [a log is reduced to what failed](../test/digest.test.mjs), [the usual tools are recognized](../test/digest.test.mjs) |
| **Una tarea larga se reparte entre máquinas** | Un solo resultado. Si una parte no se pudo comprobar, la tarea tampoco. | [a task with shards runs on several machines and gives one verdict](../test/cli.test.mjs), [a part that is not checked leaves the whole task unchecked](../test/cli.test.mjs) |
| **Claude no se olvida de comprobar** | Con `gate`, recibe un aviso antes de terminar. | [with "gate", Claude does not finish with changes that were not checked](../test/gate.test.mjs) |
| **Nada se comprueba dos veces** | Los mismos archivos, la misma tarea y el mismo filtro. | [what already passed on the same files is not run again](../test/cli.test.mjs), [a task is run again on the same files if it failed, was flaky or must not be reused](../test/cli.test.mjs) |
| **Las pruebas inestables no se esconden** | Pasan, con un aviso y los dos registros. | [a failed task gets another attempt, and both logs are kept](../test/runner.test.mjs) |
| **Sabes cómo va antes de que termine** | Cada tarea se anuncia al acabar. | [progress is shown as each task ends, status repeats it and stop ends the run](../test/cli.test.mjs) |
| **Cancelar también detiene la nube** | Se corta la tarea en curso. | [a task is stopped soon after the run is cancelled](../test/runner.test.mjs) |
| **Cada ejecución empieza con una base de datos vacía** | Si pides PostgreSQL o Redis, están listos antes de que empiecen tus tareas. | [postgres gives an empty database per run](../test/runner.test.mjs), [redis is empty per run](../test/runner.test.mjs) |
