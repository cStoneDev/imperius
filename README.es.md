<p align="center">
  <img src="docs/assets/banner.svg" alt="Imperius. Tú mandas. La nube obedece." width="100%">
</p>

<p align="center">
  <b>Tus tests, builds y comprobaciones de PR los ejecuta Claude Code en la nube.<br>Tu equipo queda libre.</b>
</p>

<p align="center">
  <a href="https://github.com/cStoneDev/imperius/actions/workflows/ci.yml"><img src="https://github.com/cStoneDev/imperius/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  &nbsp;Windows · Linux · macOS · sin dependencias · <a href="README.md">English</a>
</p>

<!-- proof:start -->
<p align="center"><img src="docs/assets/numbers.es.svg" alt="97 % menos tiempo de CPU: 6 min 54 s → 10,4 s. 77 % menos memoria máxima: 2,2 GB → 500 MB. 61 % menos tiempo total: 6 min 42 s → 2 min 35 s" width="100%"></p>

<p align="center"><sub>

Instalar, comprobar tipos, compilar y probar [Vue 3.5.13](bench/workload.sh) en Windows 11, Intel Core i3-7100, 12 GB. Mediana de 3 ejecuciones locales y 3 en la nube, 2027-01-01. [Datos y cómo repetirlo](bench/README.md).

</sub></p>
<!-- proof:end -->

## Instala

En Claude Code:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

Después, dile a Claude: **«Configura Imperius en este proyecto».**

<details>
<summary>Uso Codex u OpenCode</summary>

Instala primero el comando, como en «Lo quiero en mi terminal». Después:

```bash
# Codex
codex plugin marketplace add cStoneDev/imperius
codex plugin add imperius@imperius

# OpenCode
npx skills add cStoneDev/imperius -g -a opencode
```

Las pruebas se ejecutan por defecto en la nube de Claude Code. **Con un plan de pago de ChatGPT pueden ejecutarse en la nube de OpenAI**: [conecta una tarea de Codex Cloud](docs/reference.es.md#codex-cloud). Es compatibilidad experimental: aún no se ha probado dentro de esos dos agentes ni con una cuenta real de Codex.
</details>

<details>
<summary>Lo quiero en mi terminal</summary>

```bash
git clone https://github.com/cStoneDev/imperius
npm install --global ./imperius
imperius init      # propone un imperius.json
imperius doctor    # comprueba que todo está listo
```

Necesitas Node.js 22, git, la CLI de GitHub y Claude Code con una cuenta de claude.ai.
</details>

## Ordena

```bash
imperius test       # tu código tal como está, aunque no tenga commit
imperius ci         # todo lo que tu proyecto considera CI
imperius prs        # cada PR abierta, ya fusionada con su base
```

Un `imperius prs` real, abreviado. Cada veredicto aparece también en su pull request.

```text
Pull request #2
FAIL test (15s)
    ✖ every proposal is a valid configuration
PASS package (0s)
FAILED in 0.3 min

Pull request #1
PASS test (16s)
PASS package (0s)
PASSED in 0.3 min
```

## Hecho para Claude

- **No puede olvidarse de comprobar.** Activa `"gate"` y Claude tendrá que detenerse antes de decir «hecho» sobre código que nadie ha comprobado.
- **Pruebas largas, varias máquinas.** Con `"shards": 3`, una suite real de navegador pasó de 12 minutos de trabajo a un resultado en 4 y medio.
- **Nada se ejecuta dos veces.** ¿Estos mismos archivos ya pasaron? La respuesta es inmediata y no gasta nada.
- **Solo lee lo que ha fallado.** Una ejecución real escribió 1600 líneas. Claude recibió 50: las pruebas fallidas y sus causas.
- **Las pruebas inestables tienen nombre.** Con `"retries"` pasan, pero nunca en silencio.

```bash
imperius ci --changed      # solo lo que afectan tus cambios
imperius retry             # solo lo que falló
imperius log e2e "login"   # busca en el último registro, sin ejecutar nada
```

## Confía

- **Tu trabajo no se toca.** Ni tu rama, ni tu índice, ni tus archivos.
- **Los secretos se quedan en casa.** Si un archivo cambiado tiene nombre de secreto, no se envía nada.
- **Sin falsos verdes.** Lo que no se pudo comprobar nunca se da por bueno.

Cada afirmación tiene [una prueba que la respalda](docs/reference.es.md#evidencias).

## Antes de empezar

Imperius es independiente, no un producto de Anthropic. Las sesiones en la nube cuentan para tu plan de Claude, cuyos límites [suponen un uso normal e individual](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Tu código viaja por una rama temporal de tu propio repositorio de GitHub. La creación automática de la sesión es experimental en Linux y macOS.

[Referencia](docs/reference.es.md) · [Privacidad](docs/reference.es.md#privacidad) · [Límites](docs/reference.es.md#límites) · [Cambios](CHANGELOG.md) · [Para agentes de IA](llms.txt) · [Licencia MIT](LICENSE)
