---
title: "Why I settled on Elyx for designing with AI"
date: "2026-12-17 11:00:00"
tags: ["elyx", "design", "ai", "agents", "ui", "claude-code", "developer-tools"]
language: "en"
icon: "elyx"
description: "The tools I tried for designing UI with AI agents before settling on Elyx to iterate variants quickly with any model."
---

<div class="terminal-deck">
  <a class="terminal-deck-card" href="https://pen.dev/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/pen.png" alt="pen.dev logo" />
    <strong>pen.dev</strong>
  </a>
  <a class="terminal-deck-card" href="https://wonder.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/wonder.png" alt="Wonder logo" />
    <strong>Wonder</strong>
  </a>
  <a class="terminal-deck-card" href="https://paper.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/paper.png" alt="Paper logo" />
    <strong>Paper</strong>
  </a>
  <a class="terminal-deck-card" href="https://elyx.design/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/elyx-design/elyx.png" alt="Elyx logo" />
    <strong>Elyx</strong>
  </a>
</div>

Once you start designing UI with AI agents, you immediately notice a big gap between models.

Right now, Claude Code with Opus 5.5 is the one that designs best on its own, and it even has artifacts that look quite good. Most other models fall short on design: that happens with GPT models like GPT-6.3 Astra, and also with Gemini 4 Neon, which is the one I am using right now.

To bring structure and order to that part without depending on a single model, I tried a few tools: [pen.dev](https://pen.dev/), [Wonder](https://wonder.design/), [Paper](https://paper.design/), and finally [Elyx](https://elyx.design/).

## pen.dev

One of the first tools I tried was pen.dev, previously known as Pencil at pencil.dev.

In practice I did not love it. It felt like it lacked visual taste out of the box, or at least the designs did not come out looking good natively.

Getting to something presentable meant fighting the output too much, and at that point the tool stops helping.

## Wonder

After that I tried Wonder, which felt like a great app in concept.

The direction made sense for designing with AI, but in daily use the software never felt comfortable or solid enough.

When the everyday experience does not feel solid, it is hard to adopt it. That is why I did not stay there either.

## Paper

I also tried Paper, one of the first tools to come out in this space.

What held me back was its pricing model. The free tier caps MCP at 100 tool calls per week, and after that it moves you to a Pro plan at $16 to $20 per month.

Charging for MCP calls in a workflow where an agent iterates dozens of times adds too much friction.

## Elyx

![Responsive variants generated in Elyx](../por-que-me-quede-con-elyx-para-disenar-con-ai/elyx-responsive.png "Responsive tablet and mobile variants generated with Elyx from a minimal prompt")

Elyx was the first tool where the whole flow clicked for me, and it has helped me a lot.

Out of everything I tried, it feels the most comfortable and solid. Right now it is free, runs locally on your machine, and does not charge for MCP calls. Best of all, it raises the quality of the output with any model.

With Claude Opus 5.5 it works very well, which I expected. What is more interesting is what happens with models that normally struggle with UI design, like GPT-6.3 Astra or Gemini 4 Neon: on their own they fall short, yet with Elyx they deliver screens that actually look good and generate clean variants. The difference is structure. The agent builds and reuses primitives, puts blocks together, and composes screens on top of them instead of improvising everything from scratch.

The screenshot above is a real example. Those are responsive tablet and mobile screens, generated almost entirely by Elyx on its own from a minimal prompt, without having to write massive prompts full of examples.

Everything also lives in a local repository, straight on GitHub. They are regular files that the agent edits directly, so you can save states and track the history of every change like any other project.

It is still missing a few things. I would like support for animations, more complex interactions, and state changes. Even so, what it already has is enough to take a project to completion.

## Quick comparison

| Tool | What it gave me | Why I moved on |
| --- | --- | --- |
| pen.dev | An early look at designing with agents | It lacked visual taste out of the box without fighting the output |
| Wonder | A great product concept for designing with AI | In daily use it did not feel comfortable or solid enough |
| Paper | One of the first options in this space | Caps MCP at 100 calls per week on Free and charges Pro beyond that |
| Elyx | Primitives, files on GitHub, free to use, and strong results with any model | My current choice |

## How I use it today

Today I use Elyx mostly for rapid visual iteration, exploring options in minutes before moving to code.

This is roughly how I use it:

- I look for references on X or on design sites and collect things I like, such as a font or a visual style.
- Starting from those references and what is already built, I ask it to generate several variants (sometimes around 10) so it builds on a much more polished base.
- I test different layouts and sizes, including responsive versions for tablet and mobile.
- I always have it label the variants with letters, so later I can simply tell the agent to build variant A, B, or C, or keep iterating on one until it feels polished and I like it.
- Once the design is picked, the agent builds it, starts the app locally, and tests it like a real user by clicking through every part to check interactions.
- I also have it record a video of those live tests so I can review the evidence afterward and see that everything works properly.

Before this I did all the UI by hand, and I genuinely enjoyed working that way. Today my workflow has shifted: I focus on picking the right design, let the agent build it and test it locally like a real user, and at the end I simply review the video and the evidence to verify that everything turned out the way I wanted.
