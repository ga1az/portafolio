---
title: "Striker de Tyrell"
shortTitle: "Striker"
date: "2026-12-08 10:00:00"
tags: ["TypeScript", "Go", "Microservicios", "Agentes de IA", "Modelos Especialistas", "Voz en Tiempo Real"]
language: "es"
icon: "striker"
description: "Una consola operativa de IA para flujos de ventas, soporte y campo — construida sobre la plataforma de capacidades gobernadas y familias de modelos especialistas de Tyrell."
href: "https://tyrell.so/es/tyrell/striker"
hasBlog: true
---

**Striker** es una consola operativa de IA construida sobre **[Tyrell](https://tyrell.so/es)**. Disponible en [español](https://tyrell.so/es/tyrell/striker) e [inglés](https://tyrell.so/en/tyrell/striker), ejecuta agentes a través de voz, WhatsApp, correo electrónico y chat web para flujos comerciales, de soporte, cobranza y campo — bajo reglas verificables donde cualquier acción fuera de política espera aprobación humana y cada paso deja un recibo firmado.

![Striker de Tyrell](./striker-cover.png "Striker — consola operativa de IA bajo reglas verificables")

## Cómo funciona Striker

Striker separa las reglas operativas de la ejecución conversacional para que los equipos mantengan el control total de sus flujos:

- **Operación omnicanal**: Agentes unificados operando en WhatsApp, correo electrónico, voz en tiempo real y chat web con contexto compartido entre canales.
- **Reglas verificables y aprobación humana**: Los equipos definen límites, políticas y compuertas de escalamiento una sola vez; las acciones fuera de política se pausan para aprobación humana en un clic, y cada paso ejecutado emite un recibo firmado.
- **Supervisión y flujos de campo**: Flujos dedicados de supervisión (**Amanda**) revisan operaciones, atienden escalamientos y coordinan verificaciones en campo desde una única consola.
- **Integración con calendarios y CRM**: Se conecta directamente a los calendarios del equipo y a los sistemas del negocio manteniendo a los operadores a cargo de los traspasos y las decisiones finales.

## Impulsado por Tyrell y modelos especialistas

Por debajo, Striker corre sobre **[Tyrell OS](https://tyrell.so/es/tyrell/os)** — la plataforma de capacidades gobernadas que construimos para separar razonamiento, cumplimiento de políticas y ejecución.

![Infraestructura de Tyrell](./tyrell-platform.png "Tyrell — infraestructura de capacidades gobernadas y familias de modelos especialistas")

En lugar de depender de un único modelo generalista para hacer todo a medias, **[Tyrell divide la inteligencia en tres familias propias de modelos especialistas](https://tyrell.so/es/tyrell/modelos)**, cada una diseñada alrededor de una tarea operativa crítica:

- **[ADA-1](https://tyrell.so/es/tyrell/modelos/ada-1) y [ADA-1R](https://tyrell.so/es/tyrell/modelos/ada-1r)**: Juicio rápido calibrado (*Sistema Uno*) combinado con razonamiento determinista, matemática, llamadas estructuradas a herramientas y verificación de políticas (*Sistema Dos*).
- **[SENNA](https://tyrell.so/es/tyrell/modelos/senna) y [SENNA-V](https://tyrell.so/es/tyrell/modelos/senna-v)**: Generación de baja latencia estrictamente fundamentada en hechos verificados, junto con escucha y voz soberana en tiempo real para telefonía y audio en vivo.
- **[NERV-1](https://tyrell.so/es/tyrell/modelos/nerv)**: Lectura de documentos de negocio, tablas densas y extracción de ontologías en vivo sin inventar campos.

Cada capacidad corre a través del protocolo de contratos de capacidad **AIR** de Tyrell y su **Plano de Control de Políticas y Presupuesto**, haciendo cumplir permisos, límites de gasto y recibos verificables fuera del ciclo del modelo.

![Arquitectura de sistema de Tyrell](./tyrell-system.webp "Contratos de capacidades gobernadas, plano de control y ejecución de modelos especialistas")

## Arquitectura

Construida como una arquitectura distribuida de microservicios que combina **TypeScript** y **Go**:

- **Lenguajes**: TypeScript para superficies de producto, orquestación y flujos conversacionales con estado; Go para tiempos de ejecución de voz sensibles a la latencia y servicios de datos y descubrimiento de alto rendimiento.
- **Topología de servicios**: Microservicios desacoplados que separan políticas del plano de control, pasarelas de canales, tiempos de ejecución de modelos especialistas y tuberías de enriquecimiento.
- **Tiempo real y observabilidad**: Flujos continuos de audio y mensajería respaldados por telemetría de extremo a extremo y recibos de auditoría verificables en cada turno y traspaso.
