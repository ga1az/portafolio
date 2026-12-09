---
title: "[CLI] Contexto de Código Instantáneo para IA"
date: "2025-05-22 15:38:14"
tags: ["Go", "CLI", "LLM", "IA", "Contexto de Código"]
language: "es"
icon: "go"
shortTitle: "PathDigest"
description: "PathDigest es una herramienta CLI escrita en Go que transforma cualquier repositorio Git o directorio local en un resumen de texto conciso. Optimiza la estructura y el contenido del código para facilitar su uso como contexto en prompts para Modelos de Lenguaje (LLMs)."
href: ""
hasBlog: true
---

PathDigest es una herramienta CLI escrita en Go que transforma cualquier repositorio Git o directorio local en un resumen de texto conciso. Optimiza la estructura y el contenido del código para facilitar su uso como contexto en prompts para Modelos de Lenguaje (LLMs).

<figure>
  <video autoplay loop muted playsinline controls preload="metadata">
    <source src="/directory.mp4" type="video/mp4">
  </video>
  <figcaption>Directorio local</figcaption>
</figure>

<figure>
  <video autoplay loop muted playsinline controls preload="metadata">
    <source src="/github.mp4" type="video/mp4">
  </video>
  <figcaption>Repositorio de GitHub</figcaption>
</figure>

## Características
- ⚙️ CLI intuitiva: Fácil de usar directamente desde la terminal.
- 🔗 Soporte Git y local: Procesa URLs de repositorios remotos y directorios locales.
- ✂️ Filtrado inteligente: Valores predeterminados sensatos (como `.git`, `node_modules`) y patrones glob personalizables para incluir o excluir archivos.
- ⚖️ Control de tamaño: Limita el tamaño máximo de los archivos procesados.
- 📦 Instalación sencilla: Disponible mediante `go install` y script de instalación.

## Instalación

```bash
go install github.com/ga1az/pathdigest@latest

# o usando el script de instalación
curl -sSfL https://raw.githubusercontent.com/ga1az/pathdigest/main/install.sh | sh -s

# Instalar en un directorio específico
curl -sSfL https://raw.githubusercontent.com/ga1az/pathdigest/main/install.sh | sh -s -- -b /usr/local/bin
```
