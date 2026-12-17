---
title: "My current workflow for coding with AI agents"
date: "2026-12-17 13:00:00"
tags: ["t3-code", "ai", "agents", "orchestration", "claude-code", "codex", "developer-tools"]
language: "en"
icon: "t3code"
description: "After trying dozens of CLIs, harnesses, and apps to orchestrate AI agents, this is how I organize my coding workflow today with T3 Code."
---

<div class="terminal-deck">
  <a class="terminal-deck-card" href="https://opencode.ai/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/opencode.png" alt="OpenCode logo" />
    <strong>OpenCode</strong>
  </a>
  <a class="terminal-deck-card" href="https://paradev.com/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/paradev.png" alt="Paradev logo" />
    <strong>Paradev</strong>
  </a>
  <a class="terminal-deck-card" href="https://orca.dev/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/orca.png" alt="Orca logo" />
    <strong>Orca</strong>
  </a>
  <a class="terminal-deck-card" href="https://www.trysynara.com/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/synara.png" alt="Synara logo" />
    <strong>Synara</strong>
  </a>
  <a class="terminal-deck-card" href="https://t3.codes/" target="_blank" rel="noopener noreferrer">
    <img src="/blog/ai-workflow/t3code.png" alt="T3 Code logo" />
    <strong>T3 Code</strong>
  </a>
</div>

Once you start coding every day with AI agents, the challenge stops being which model to pick and becomes how you organize the work.

Before landing on the workflow I use today, I tested dozens of CLIs, harnesses, and desktop apps to see what actually held up in daily work.

## Everything I tried along the way

I moved through several stages as new tools showed up for coordinating agents:

- Direct provider CLIs in plain terminals: I started running [Claude Code](https://claude.com/product/claude-code), [Codex](https://openai.com/codex/), and [Gemini CLI](https://geminicli.com/).
- Early orchestrators: next I tried [Paradev](https://paradev.com/) (formerly Superset) and [Paseo](https://paseo.sh/).
- Terminal harnesses and CLIs from X: I also spent time with [OpenCode](https://opencode.ai/), [Pi](https://pi.dev/), [Oh My Pi](https://omp.sh/), [Amp](https://ampcode.com/), [Capy](https://capy.ai/), and [Herdr](https://herdr.dev/) (TUI and app).
- Multi-agent desktop environments: I tested [Orca](https://orca.dev/), [Synara](https://www.trysynara.com/), [MonoCode](https://www.usemono.dev/), [Super Engineering](https://super.engineering/), and [T3 Code](https://t3.codes/).

There is no need to review every tool one by one. The value of trying so many was figuring out what I actually want when building software.

## What I learned about how I like to work

Everyone develops differently, and almost all of these apps are shaped around one specific way of working.

In my case, I want things to feel very automatic, similar to how many people use [Grok Bot](https://x.ai/bot) connected to other tools to orchestrate code. At the same time, I still want full detail-level control whenever I want it: inspect what the agent did, look at the lines of code, compare the pull request, and merge everything inside one harness or ADE.

Several tools fit parts of that, including Orca, Paradev, Synara, and T3 Code.

## Why I settled on T3 Code

Out of everything I tried, T3 Code was where the whole workflow clicked for me.

For me, it has the cleanest interface available right now. Good design matters: when a tool looks clean and pleasant to look at, it actually invites you to build, unlike other apps that feel cluttered or throw too many features in your face at once.

T3 Code has plenty of features, yet they get straight to the point and stay out of the way until you toggle or need them. Recently they also added full UI customization and even custom CSS so you can tune it to your taste.

## How I organize my workspace today

Instead of opening each repository by itself, I create a small workspace folder per product, such as `project-x-t3`, where the different repositories I work on are linked together.

Inside that folder I do not code directly. I treat it as a project orchestrator that holds the general rules, notes, and evidence while spinning up isolated worktrees in the linked repositories. In abstract terms it looks roughly like this:

```text frame="none"
project-x-t3/
├── AGENTS.md              # orchestrator rules and working conventions
├── CLAUDE.md -> AGENTS.md # same guidelines for any model
├── GEMINI.md -> AGENTS.md
└── research/              # plans, notes, and evidence (videos or screenshots)

linked repos in T3 Code:
├── project-x-web          # frontend (isolated worktrees per task)
├── project-x-api          # backend (isolated worktrees per task)
├── project-x-infra        # infrastructure
└── project-x-docs         # documentation
```

I talk to the main orchestrator to hand out tasks, and from there it opens new threads or launches subagents:

- New thread: works on its own task and can also spin up its own subagents.
- Subagent: executes a focused task, reports back, and cannot spin up another subagent.

There is an important catch with T3 Code: by default the agent tends to do everything by itself and will not open new threads or launch subagents unless you explicitly ask for them. To solve that, I put clear rules in the workspace `AGENTS.md` (linked to `CLAUDE.md` and `GEMINI.md` so any model reads it) telling the main thread to always act as an orchestrator, delegate tasks in parallel when work spans multiple files or repos, and avoid doing everything inline. That way it just works without having to repeat it in every prompt.

Whenever I want direct control over one thread, I jump straight into that thread and talk to it myself. Once I am done, I tell the main orchestrator to check that thread again and keep moving.

## Testing in Chrome and reviewing PRs

Even if it spends a few more tokens, I prefer having the agent test the app before handing anything over for approval. Today I follow this sequence:

1. The agent opens Chrome via [Playwright MCP](https://github.com/microsoft/playwright-mcp), the simplest way to give it browser control.
2. It acts like a real user, clicks through every part of the flow, and records a video or captures images of the live interactions.
3. When it finishes, it hands me that video or screenshots as evidence so I can watch the full flow working before approving it.
4. Once it looks good, we open the pull request and I review the code fast by hand.
5. When I spot something, I leave comments straight on the lines of code in GitHub and tell the agent to read my comments and fix them. We iterate like that until it is clean and merge.

When it comes to simple, straightforward bugs, I run almost the same flow with less manual involvement: another agent acts as a blind auditor, reviews the changes from scratch, verifies everything looks right, and leaves it merged into staging.

## Workflow summary

| Stage | How I handle it |
| --- | --- |
| Workspace | Small folder per product, like `project-x-t3`, holding orchestrator rules and linked repos with no direct coding inside it |
| Orchestration | Main orchestrator in T3 Code that spins up isolated worktrees and delegates to threads or subagents |
| Direct control | Jump into any thread whenever I want to steer it, then hand it back to the main orchestrator |
| Visual evidence | The agent tests in Chrome with Playwright MCP like a real user and returns a video or screenshots |
| Review and merge | Fast manual PR review on GitHub with inline comments, or a blind auditor agent straight to staging for simple bugs |

Today that mix gives me the exact balance I was looking for: plenty of automation to move fast, with full control whenever I want to step into the details.
