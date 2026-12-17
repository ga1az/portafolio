---
title: "Por qué me quedé con Elyx para diseñar con AI"
date: "2026-12-17 11:00:00"
tags: ["elyx", "diseno", "ai", "agentes", "ui", "claude-code", "developer-tools"]
language: "es"
icon: "elyx"
description: "Las herramientas que probé para diseñar UI con agentes de AI antes de quedarme con Elyx para iterar variantes rápido con cualquier modelo."
---

<div class="terminal-deck">
  <a class="terminal-deck-card" href="https://pen.dev/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/pen.png" alt="Logo de pen.dev" />
    <strong>pen.dev</strong>
  </a>
  <a class="terminal-deck-card" href="https://wonder.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/wonder.png" alt="Logo de Wonder" />
    <strong>Wonder</strong>
  </a>
  <a class="terminal-deck-card" href="https://paper.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/paper.png" alt="Logo de Paper" />
    <strong>Paper</strong>
  </a>
  <a class="terminal-deck-card" href="https://elyx.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/elyx.png" alt="Logo de Elyx" />
    <strong>Elyx</strong>
  </a>
</div>

Cuando empiezas a diseñar UI con agentes de AI, enseguida notas una diferencia grande entre modelos.

De momento, Claude Code con Opus 5.5 es el que mejor diseña por sí solo, e incluso tiene artifacts con buen nivel visual. En cambio, la mayoría de los otros modelos se quedan cortos en diseño: pasa con los de GPT como GPT-6.3 Astra, y también con Gemini 4 Neon, que es el que estoy ocupando hoy.

Para darle estructura y orden a esa parte sin depender de un solo modelo, probé varias herramientas: [pen.dev](https://pen.dev/), [Wonder](https://wonder.design/), [Paper](https://paper.design/), y por último [Elyx](https://elyx.design/).

## pen.dev

Una de las primeras que probé fue pen.dev, antes conocida como Pencil en pencil.dev.

En la práctica no me convenció. Sentía que le faltaba gusto visual de base, o al menos los diseños no salían bien de forma nativa.

Para llegar a algo presentable tenía que pelear demasiado con el resultado, y ahí la herramienta deja de ayudar.

## Wonder

Después probé Wonder, que como concepto me pareció una gran app.

La dirección tenía sentido para diseñar con AI, pero en el uso diario el software nunca se sintió lo suficientemente cómodo ni sólido.

Cuando la experiencia cotidiana no se siente firme, cuesta adoptarla. Por eso tampoco me quedé ahí.

## Paper

También probé Paper, una de las primeras herramientas en aparecer en este espacio.

Lo que me frenó fue su modelo de pricing. El plan gratuito limita MCP a 100 llamadas por semana, y después te lleva a un plan Pro de $16 a $20 al mes.

Cobrar por llamadas de MCP en un flujo donde un agente itera decenas de veces mete demasiada fricción.

## Elyx

![Variantes responsive generadas en Elyx](./elyx-responsive.png "Variantes responsive en tablet y mobile generadas con Elyx a partir de un prompt mínimo")

Elyx fue la primera herramienta donde me hizo click todo el flujo, y me ha ayudado muchísimo.

De todo lo que probé, es la que se siente más cómoda y sólida. Hoy es gratis, corre directo en tu máquina y no te cobra por llamadas de MCP. Pero lo mejor es cómo eleva el resultado con cualquier modelo.

Con Claude Opus 5.5 anda muy bien, algo esperable. Pero lo más interesante es lo que pasa con modelos que normalmente diseñan flojo, como GPT-6.3 Astra o Gemini 4 Neon: por sí solos se quedan cortos, pero con Elyx pasan a entregar pantallas muy buenas y varias variantes con orden. La diferencia está en la estructura. El agente construye y reutiliza primitivos, arma bloques y compone pantallas sobre esa base en vez de improvisar todo desde cero.

La captura de arriba es un ejemplo real. Son pantallas responsive en tablet y mobile, generadas casi por completo por Elyx por su cuenta desde un prompt mínimo, sin tener que escribir prompts enormes llenos de ejemplos.

Además todo vive en un repositorio local, simplemente en GitHub. Son archivos que el agente edita directo, así que puedes guardar los estados y llevar el historial de cada cambio como cualquier otro proyecto.

Todavía le faltan cosas. Me gustaría tener soporte para animaciones, interacciones más complejas y cambios de estado. Aun así, con lo que ya tiene alcanza para llevar un proyecto hasta el final.

## Comparativa rápida

| Herramienta | Qué me aportó | Por qué seguí buscando |
| --- | --- | --- |
| pen.dev | Un primer acercamiento a diseñar con agentes | Le faltaba gusto visual nativo sin pelear con el resultado |
| Wonder | Una gran idea de producto para diseñar con AI | En el uso diario no se sentía cómoda ni sólida |
| Paper | Una de las primeras opciones del espacio | Limita MCP a 100 llamadas por semana en gratis y luego cobra Pro |
| Elyx | Primitivos, archivos en GitHub, gratis y buenos resultados con cualquier modelo | Es mi elección actual |

## Cómo lo ocupo hoy

Yo hoy ocupo Elyx sobre todo para iteración visual rápida, explorando opciones en minutos antes de pasar a código.

Más o menos así lo uso:

- Busco referencias en X o en páginas de diseño y voy juntando cosas que me gusten, como una fuente o algún estilo visual.
- A partir de esas referencias y de lo que ya está construido, le pido generar varias variantes (incluso unas 10) para partir con una base mucho más pulida.
- Pruebo distintos layouts y tamaños, incluyendo versiones responsive para tablet y mobile.
- Hago que siempre etiquete las variantes con letras, así después simplemente le digo al agente que haga la variante A, B o C, o sigo iterando una hasta que quede pulida y me guste.
- Una vez elegido el diseño, el agente lo implementa, levanta la página en local y la prueba como si fuera un usuario haciendo clic en cada parte para revisar las interacciones.
- Además le pido grabar un video de esas pruebas en vivo para después revisar las evidencias y confirmar que todo funciona bien.

Antes hacía toda la UI a mano y la verdad es que me gustaba mucho hacerlo así. Hoy mi flujo cambió: me enfoco en elegir bien el diseño, dejo que el agente lo construya y lo pruebe en local como un usuario real, y al final simplemente reviso el video y las evidencias para ver que todo quedó como quería.
