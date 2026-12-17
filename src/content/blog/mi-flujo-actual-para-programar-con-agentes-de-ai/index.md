---
title: "Mi flujo actual para programar con agentes de AI"
date: "2026-12-17 13:00:00"
tags: ["t3-code", "ai", "agentes", "orquestacion", "claude-code", "codex", "developer-tools"]
language: "es"
icon: "t3code"
description: "Después de probar decenas de CLIs, harnesses y apps para orquestar agentes de AI, así es como organizo hoy mi flujo de trabajo con T3 Code."
---

<div class="terminal-deck">
  <a class="terminal-deck-card" href="https://opencode.ai/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/opencode.png" alt="Logo de OpenCode" />
    <strong>OpenCode</strong>
  </a>
  <a class="terminal-deck-card" href="https://paradev.com/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/paradev.png" alt="Logo de Paradev" />
    <strong>Paradev</strong>
  </a>
  <a class="terminal-deck-card" href="https://orca.dev/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/orca.png" alt="Logo de Orca" />
    <strong>Orca</strong>
  </a>
  <a class="terminal-deck-card" href="https://www.trysynara.com/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/synara.png" alt="Logo de Synara" />
    <strong>Synara</strong>
  </a>
  <a class="terminal-deck-card" href="https://t3.codes/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/t3code.png" alt="Logo de T3 Code" />
    <strong>T3 Code</strong>
  </a>
</div>

Cuando empiezas a programar todos los días con agentes de AI, el desafío deja de ser qué modelo elegir y pasa a ser cómo ordenas el trabajo.

Antes de llegar al flujo que ocupo hoy, probé decenas de CLIs, harnesses y apps de escritorio para ver qué funcionaba de verdad en el día a día.

## Todo lo que probé antes

Fui pasando por distintas etapas a medida que aparecían nuevas herramientas para coordinar agentes:

- CLIs directos en terminal: partí corriendo [Claude Code](https://claude.com/product/claude-code), [Codex](https://openai.com/codex/) y [Gemini CLI](https://geminicli.com/).
- Primeros orquestadores: después probé [Paradev](https://paradev.com/) (antes Superset) y [Paseo](https://paseo.sh/).
- Harnesses y CLIs vistos en X: también pasé por [OpenCode](https://opencode.ai/), [Pi](https://pi.dev/), [Oh My Pi](https://omp.sh/), [Amp](https://ampcode.com/), [Capy](https://capy.ai/) y [Herdr](https://herdr.dev/) (en TUI y app).
- Entornos de escritorio multi-agente: probé [Orca](https://orca.dev/), [Synara](https://www.trysynara.com/), [MonoCode](https://www.usemono.dev/), [Super Engineering](https://super.engineering/) y [T3 Code](https://t3.codes/).

No hace falta reseñar cada herramienta una por una. Lo valioso de probar tantas fue entender qué busco realmente al programar.

## Lo que aprendí sobre cómo me gusta trabajar

Cada persona programa distinto, y casi todas estas apps están pensadas alrededor de una forma específica de trabajar.

En mi caso quiero un flujo muy automático, parecido a como mucha gente ocupa [Grok Bot](https://x.ai/bot) conectado a otras herramientas para orquestar código. Pero al mismo tiempo quiero poder tomar control total al detalle cuando me haga falta: revisar qué hizo el agente, mirar las líneas de código, comparar el pull request y hacer merge de todo dentro de un mismo harness o ADE.

Varias apps encajan con partes de eso, como Orca, Paradev, Synara y T3 Code.

## Por qué me quedé con T3 Code

De todo lo que probé, T3 Code fue donde me hizo click todo el flujo.

Para mí tiene la interfaz más limpia que existe hoy. El buen diseño importa: cuando una herramienta se ve agradable y ordenada te invita a construir, a diferencia de otras que se sienten recargadas o te tiran demasiadas funciones en la cara al mismo tiempo.

T3 Code tiene muchas opciones, pero van al grano y se quedan fuera del camino hasta que tú decides activarlas o usarlas. Hace poco además agregaron personalización completa de la interfaz e incluso CSS propio para dejarla exactamente a tu gusto.

## Cómo organizo mi workspace hoy

En vez de abrir cada repositorio por separado, creo una carpeta pequeña de workspace por producto, por ejemplo `proyecto-x-t3`, donde quedan enlazados los distintos repositorios en los que trabajo.

Dentro de esa carpeta no programo directamente. La ocupo como un orquestador del proyecto que guarda las reglas generales, notas o evidencias y levanta worktrees aislados en los repositorios enlazados. En abstracto se ve más o menos así:

```text frame="none"
proyecto-x-t3/
├── AGENTS.md              # reglas del orquestador y forma de trabajar
├── CLAUDE.md -> AGENTS.md # mismos lineamientos para cualquier modelo
├── GEMINI.md -> AGENTS.md
└── research/              # planes, notas y evidencias (videos o capturas)

repos enlazados en T3 Code:
├── proyecto-x-web         # frontend (worktrees aislados por tarea)
├── proyecto-x-api         # backend (worktrees aislados por tarea)
├── proyecto-x-infra       # infraestructura
└── proyecto-x-docs        # documentación
```

Converso con el orquestador principal para repartir tareas, y desde ahí abre hilos nuevos o lanza subagentes:

- Hilo nuevo: trabaja en su propia tarea y además puede lanzar sus propios subagentes.
- Subagente: ejecuta una tarea puntual, devuelve el resultado y no puede lanzar otro subagente.

Hay una limitante importante en T3 Code: por defecto el agente tiende a hacer todo por sí solo y no abre hilos nuevos ni lanza subagentes a menos que se lo pidas explícitamente. Para resolver eso, en el `AGENTS.md` del workspace (enlazado a `CLAUDE.md` y `GEMINI.md` para que lo lea cualquier modelo) dejo reglas claras para que el hilo principal actúe siempre como orquestador, delegue tareas en paralelo cuando toca varios archivos o repos, y no haga todo en línea. Así funciona solo sin tener que recordárselo en cada prompt.

Cuando quiero control directo sobre un hilo, salto directo a ese hilo y converso con él yo mismo. Apenas termino, le digo al orquestador principal que vuelva a revisar ese hilo y siga avanzando.

## Pruebas en Chrome y revisión de PRs

Aunque gaste un poco más de tokens, prefiero que el agente pruebe la app antes de pasarme algo para aprobar. Hoy sigo esta secuencia:

1. El agente abre Chrome con [Playwright MCP](https://github.com/microsoft/playwright-mcp), la forma más simple de darle control del navegador.
2. Actúa como un usuario real, hace clic en cada parte del flujo y graba un video o saca imágenes de las interacciones en vivo.
3. Cuando termina, me entrega ese video o las capturas como evidencia para que yo vea todo el flujo funcionando antes de aprobarlo.
4. Cuando se ve bien, abrimos el pull request y reviso el código rápido a mano.
5. Si detecto algo, dejo comentarios directo en las líneas de código en GitHub y le pido al agente que los lea y los corrija. Iteramos así hasta que queda limpio y hacemos merge.

Cuando se trata de bugs simples y fáciles, sigo casi el mismo flujo sin intervenir tanto: otro agente hace de auditor ciego, revisa los cambios desde cero, valida que todo esté bien y lo deja mergeado en staging.

## Resumen del flujo

| Etapa | Cómo la manejo |
| --- | --- |
| Workspace | Carpeta por producto, como `proyecto-x-t3`, con las reglas del orquestador y los repos enlazados sin programar dentro de ella |
| Orquestación | Orquestador principal en T3 Code que abre worktrees aislados y reparte entre hilos y subagentes |
| Control directo | Entro a cualquier hilo cuando quiero dirigirlo y después le devuelvo el paso al orquestador |
| Evidencia visual | El agente prueba en Chrome con Playwright MCP como usuario real y me entrega video o capturas |
| Revisión y merge | Revisión rápida a mano en GitHub con comentarios en el código, o auditor ciego con otro agente directo a staging para bugs simples |

Hoy esa mezcla me da justo el equilibrio que buscaba: mucha automatización para avanzar rápido, con control total cada vez que quiero entrar al detalle.
