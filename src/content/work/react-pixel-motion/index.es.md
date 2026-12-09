---
title: "React Pixel Motion"
date: "2025-03-17 09:38:14"
tags: ["code", "typescript", "react", "library", "motion", "animation", "Sprite Animation"]
language: "es"
icon: "react"
description: "Una librería para React que te permite crear animaciones de sprites."
href: "https://react-pixel-motion.ga1az.com"
hasBlog: true
---

Un componente ligero de React para crear animaciones de sprites pixeladas y fluidas. Ideal para videojuegos, interfaces de estilo retro y animaciones en pixel art. El paquete de npm está disponible en [@ga1az/react-pixel-motion](https://npmjs.com/package/@ga1az/react-pixel-motion).

[Abrir el playground interactivo](https://react-pixel-motion.ga1az.com/)

![Playground interactivo de React Pixel Motion](./playground.png "Playground interactivo")

## Características

- 🎮 Componente de React fácil de usar
- 🖼️ Soporte para hojas de sprites (sprite sheets) y fotogramas individuales
- ⚡ Ligero y con dependencias mínimas
- 📱 Responsivo y personalizable
- 🧩 Soporte para TypeScript

## Instalación

```bash
npm install @ga1az/react-pixel-motion
# o
yarn add @ga1az/react-pixel-motion
# o
pnpm add @ga1az/react-pixel-motion
# o
bun add @ga1az/react-pixel-motion
```

## Ejemplo rápido

```jsx
import { PixelMotion } from '@ga1az/react-pixel-motion';

function App() {
  return (
    <PixelMotion
      src="/path/to/sprite-sheet.png"
      width={24} // Ancho de cada fotograma en píxeles
      height={31} // Alto de cada fotograma en píxeles
      frameCount={3} // Número total de fotogramas en la hoja de sprites
      fps={10} // Fotogramas por segundo de la animación
      scale={5} // Factor de escala para el sprite
      startFrame={0} // Fotograma inicial donde comienza la animación
      loop={true} // Si la animación debe repetirse en bucle
      shouldAnimate={true} // Si la animación debe reproducirse
      direction="horizontal" // Dirección de la hoja de sprites
    />
  );
}
```
