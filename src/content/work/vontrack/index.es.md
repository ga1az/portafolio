---
title: "Vontrack"
date: "2026-12-01 10:00:00"
tags: ["Bun", "Elysia", "React", "PostgreSQL", "TimescaleDB", "PostGIS", "Mapbox", "PWA", "IoT"]
language: "es"
icon: "vontrack"
description: "Una plataforma B2B de gestión de flotas, telemetría GPS en tiempo real y despacho de última milla diseñada para equipos de operaciones y conductores."
href: "https://vontrack.com"
hasBlog: true
---

Vontrack es una plataforma B2B multi-tenant que unifica telemetría GPS de flotas en tiempo real, analítica geoespacial y despacho de entregas de última milla en un solo espacio de trabajo. Los equipos de operaciones monitorean vehículos en vivo, gestionan rutas y geocercas, controlan costos de combustible y coordinan conductores desde el panel web, mientras los conductores ejecutan entregas desde una PWA móvil offline-first.

[Visitar Vontrack](https://vontrack.com) · [Abrir la aplicación web](https://app.vontrack.com)

![Vista multipanel de monitoreo de flotas en vivo mostrando cuatro vehículos rastreados simultáneamente en mapas de Mapbox](./live-monitoring.webp "Monitoreo multipanel de flotas en vivo con telemetría en tiempo real y resúmenes diarios de viajes")

## Capacidades clave

- **Monitoreo de flotas en tiempo real**: Seguimiento de vehículos en vivo renderizado con Mapbox GL y Deck.gl sobre Server-Sent Events (SSE), con vistas multipanel en pantalla dividida, estado de motor, telemetría de velocidad y reproducción histórica de recorridos.
- **Despacho de última milla y optimización de rutas**: Planificación de rutas con múltiples paradas, secuenciación automática, soporte para rutas circulares, estimaciones de distancia y duración, y proyecciones de costo de combustible por vehículo.
- **PWA offline-first para conductores**: Aplicación móvil para conductores con sincronización en segundo plano y captura de Prueba de Entrega (POD) — fotos, firmas y notas de entrega — incluso en zonas de baja conectividad.
- **Seguimiento público para clientes**: Enlaces compartibles de seguimiento en vivo que permiten a los destinatarios ver el avance de su entrega y la hora estimada de llegada sin necesidad de crear una cuenta.
- **Ingesta GPS multiprotocolo**: Servicios dedicados de ingesta IoT compatibles con rastreadores físicos y móviles mediante los protocolos Teltonika, JT808 y OsmAnd, escribiendo telemetría de alta frecuencia en almacenamiento de series temporales.
- **Geocercas y analítica de combustible**: Geocercas poligonales personalizadas respaldadas por PostGIS para alertas automáticas de entrada/salida, reportes por zonas operativas y seguimiento de consumo y precios de combustible en estaciones.

![Constructor de rutas mostrando una ruta de entrega optimizada de seis paradas con estimación de distancia, duración y costo de combustible](./route-planning.webp "Planificación de rutas con ordenamiento de paradas, optimización y estimación de costo de combustible")

![Vista de mapa con geocercas poligonales azules personalizadas y barra de herramientas de dibujo](./geofences.webp "Geocercas poligonales para zonas operativas y alertas automáticas de entrada y salida")

## Stack tecnológico

- **Runtime y Backend**: Bun, Elysia, ingesta GPS multiprotocolo TCP/HTTP
- **Frontend**: React, TypeScript, Mapbox GL, Deck.gl, PWA
- **Base de datos**: PostgreSQL con TimescaleDB (telemetría de series temporales) y PostGIS (geocercas y consultas espaciales)
- **Tiempo real**: Server-Sent Events (SSE) para actualizaciones de flota y alertas en vivo
