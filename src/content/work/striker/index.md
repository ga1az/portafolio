---
title: "Striker by Tyrell"
shortTitle: "Striker"
date: "2026-12-08 10:00:00"
tags: ["TypeScript", "Go", "Microservices", "AI Agents", "Specialist Models", "Real-Time Voice"]
language: "en"
icon: "striker"
description: "An operational AI console for sales, support, and field workflows — built on Tyrell's governed capability platform and specialist model families."
href: "https://tyrell.so/en/tyrell/striker"
hasBlog: true
---

**Striker** is an operational AI console built on top of **[Tyrell](https://tyrell.so)**. Available in [English](https://tyrell.so/en/tyrell/striker) and [Spanish](https://tyrell.so/es/tyrell/striker), it runs agents across voice, WhatsApp, email, and web chat for commercial, support, collections, and field workflows — under verifiable rules where anything outside policy waits for human sign-off and every step leaves a signed receipt.

![Striker by Tyrell](./striker-cover.png "Striker — operational AI console under verifiable rules")

## How Striker Works

Striker separates operational rules from conversation execution so teams stay in full control of their workflows:

- **Omnichannel Operations**: Unified agents operating across WhatsApp, email, real-time voice, and web chat with shared context across channels.
- **Verifiable Rules & Human Sign-Off**: Teams define caps, policies, and escalation gates once; actions outside policy pause for one-click human approval, and executed steps emit signed receipts.
- **Supervision & Field Workflows**: Dedicated supervisor workflows (**Amanda**) review operations, handle escalations, and coordinate field checks from a single console.
- **Calendar & CRM Integration**: Connects directly to team calendars and business systems while keeping operators in charge of handoffs and final decisions.

## Powered by Tyrell & Specialist Models

Under the hood, Striker runs on **[Tyrell OS](https://tyrell.so/en/tyrell/os)** — the governed capability platform we build to separate reasoning, policy enforcement, and execution.

![Tyrell infrastructure](./tyrell-platform.png "Tyrell — governed capability infrastructure and specialist model families")

Instead of relying on a single generalist model to do everything halfway, **[Tyrell splits intelligence into three first-party specialist model families](https://tyrell.so/en/tyrell/modelos)**, each built around one critical operational task:

- **[ADA-1](https://tyrell.so/en/tyrell/modelos/ada-1) & [ADA-1R](https://tyrell.so/en/tyrell/modelos/ada-1r)**: Calibrated fast judgment (*System One*) paired with deterministic reasoning, math, structured tool calls, and policy checks (*System Two*).
- **[SENNA](https://tyrell.so/en/tyrell/modelos/senna) & [SENNA-V](https://tyrell.so/en/tyrell/modelos/senna-v)**: Low-latency, fact-grounded generation strictly over verified facts, alongside real-time sovereign hearing and voice for live telephony and audio.
- **[NERV-1](https://tyrell.so/en/tyrell/modelos/nerv)**: Business document reading, dense tables, and live ontology extraction with zero invented fields.

Every capability runs through Tyrell's **AIR** capability-contract protocol and **Policy & Budget Control Plane**, enforcing permissions, spend caps, and verifiable receipts outside the model loop.

![Tyrell system architecture artwork](./tyrell-system.webp "Governed capability contracts, control plane, and specialist model execution")

## Architecture

Built as a distributed microservices architecture combining **TypeScript** and **Go**:

- **Languages**: TypeScript for product surfaces, orchestration, and stateful conversation workflows; Go for latency-sensitive voice runtimes and high-throughput data and discovery services.
- **Service Topology**: Decoupled microservices separating control-plane policies, channel gateways, specialist model runtimes, and enrichment pipelines.
- **Real-Time & Observability**: Streaming audio and messaging pipelines backed by end-to-end telemetry and verifiable audit receipts across every turn and handoff.
