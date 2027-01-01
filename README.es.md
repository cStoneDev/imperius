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
<!-- proof:end -->

## Instala

En Claude Code:

```text
/plugin marketplace add cStoneDev/imperius
/plugin install imperius@imperius
```

Después, dile a Claude: **«Configura Imperius en este proyecto».**

<details>
<summary>Lo quiero en mi terminal</summary>

```bash
npm install --global imperius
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

## Confía

- **Tu trabajo no se toca.** Ni tu rama, ni tu índice, ni tus archivos.
- **Los secretos se quedan en casa.** Si un archivo cambiado tiene nombre de secreto, no se envía nada.
- **Sin falsos verdes.** Lo que no se pudo comprobar nunca se da por bueno.

Cada afirmación tiene [una prueba que la respalda](docs/reference.es.md#evidencias).

## Antes de empezar

Imperius es independiente, no un producto de Anthropic. Las sesiones en la nube cuentan para tu plan de Claude, cuyos límites [suponen un uso normal e individual](https://code.claude.com/docs/en/legal-and-compliance#usage-policy). Tu código viaja por una rama temporal de tu propio repositorio de GitHub. La creación automática de la sesión es experimental en Linux y macOS.

[Referencia](docs/reference.es.md) · [Privacidad](docs/reference.es.md#privacidad) · [Límites](docs/reference.es.md#límites) · [Para agentes de IA](llms.txt) · [Licencia MIT](LICENSE)
