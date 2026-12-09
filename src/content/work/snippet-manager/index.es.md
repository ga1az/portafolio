---
title: "Snippet Manager"
date: "2025-05-12 09:38:14"
tags: ["Next.js",
    "Shadcn UI",
    "Drizzle ORM",
    "Elysia",
    "IA",
    "Zustand",
    "React Query",
    "Zod"]
language: "es"
icon: "snippet"
description: "Una aplicación moderna de gestión de snippets de código potenciada con IA que te permite crear, organizar y compartir tus fragmentos de código."
href: "https://editor.ga1az.com/es/login"
hasBlog: true
---

Snippet Manager es la mejor alternativa a GitHub Gist. Mantén todos tus snippets de código ordenados, agrúpalos en carpetas, compártelos con tus amigos, explora snippets públicos y deja que la IA los revise y mejore.

[Demo en vivo sin IA](https://editor.ga1az.com/es/login)

![Pantalla de inicio de sesión](./login.png "Inicio de sesión")

<figure>
  <video autoplay loop muted playsinline controls preload="metadata" poster="/snippet-manager/ai-improvement.jpg" width="1202" height="720">
    <source src="/snippet-manager/ai-improvement.mp4" type="video/mp4">
  </video>
  <figcaption>Mejoras con IA</figcaption>
</figure>

<figure>
  <video autoplay loop muted playsinline controls preload="metadata" poster="/snippet-manager/folder.jpg" width="1186" height="720">
    <source src="/snippet-manager/folder.mp4" type="video/mp4">
  </video>
  <figcaption>Carpetas</figcaption>
</figure>

## Stack tecnológico

Esta aplicación está construida con:

- **Next.js**
- **Elysia**
- **Drizzle ORM**
- **PostgreSQL**
- **Shadcn UI**
- **AI SDK VERCEL**
- **BetterAuth**

La base de datos está estructurada como un sistema multi-tenant, particionando los datos de forma segura en el backend para que los snippets de cada usuario permanezcan aislados.
