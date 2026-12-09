---
title: "Vontrack"
date: "2026-12-01 10:00:00"
tags: ["Bun", "Elysia", "React", "PostgreSQL", "TimescaleDB", "PostGIS", "Mapbox", "PWA", "IoT"]
language: "en"
icon: "vontrack"
description: "A B2B fleet management, real-time GPS telemetry, and last-mile dispatch platform built for operations teams and drivers."
href: "https://vontrack.com"
hasBlog: true
---

Vontrack is a multi-tenant B2B platform that unifies real-time GPS fleet telemetry, geospatial analytics, and last-mile delivery dispatch in a single workspace. Operations teams monitor live vehicles, manage routes and geofences, track fuel costs, and coordinate drivers from the web dashboard, while drivers execute deliveries from an offline-first mobile PWA.

[Visit Vontrack](https://vontrack.com) · [Open the Web App](https://app.vontrack.com)

![Multi-panel live fleet monitoring view showing four vehicles tracked simultaneously on Mapbox maps](./live-monitoring.webp "Multi-panel live fleet monitoring with real-time telemetry and daily trip summaries")

## Key Capabilities

- **Real-time fleet monitoring**: Live vehicle tracking rendered with Mapbox GL and Deck.gl over Server-Sent Events (SSE), supporting split-screen multi-vehicle views, engine status, speed telemetry, and historical route playback.
- **Last-mile dispatch & route optimization**: Multi-stop route planning with automated stop sequencing, circular route support, distance/duration estimates, and per-vehicle fuel cost projections.
- **Offline-first driver PWA**: Mobile-ready driver application with background synchronization and Proof of Delivery (POD) capture — photos, signatures, and delivery notes — even in low-connectivity zones.
- **Public customer tracking**: Shareable live tracking links that let end recipients follow their delivery progress and ETA without requiring an account.
- **Multi-protocol GPS ingestion**: Dedicated IoT ingestion services supporting hardware and mobile trackers over Teltonika, JT808, and OsmAnd protocols, writing high-frequency telemetry into time-series storage.
- **Geofences & fuel analytics**: Custom polygon geofences backed by PostGIS for automated entry/exit alerts, operational zone reporting, and fuel consumption and station price tracking.

![Route builder showing a six-stop optimized delivery route with distance, duration, and fuel cost estimation](./route-planning.webp "Route planning with stop ordering, optimization, and fuel cost estimation")

![Map view with custom blue polygon geofences and drawing toolbar](./geofences.webp "Polygon geofences for operational zones and automated entry/exit alerts")

## Tech Stack

- **Runtime & Backend**: Bun, Elysia, multi-protocol TCP/HTTP GPS ingestion
- **Frontend**: React, TypeScript, Mapbox GL, Deck.gl, PWA
- **Database**: PostgreSQL with TimescaleDB (time-series telemetry) and PostGIS (geofences and spatial queries)
- **Real-time**: Server-Sent Events (SSE) for live fleet updates and alerts
