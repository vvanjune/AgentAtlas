# AgentAtlas

**Find what your AI agents made. Compare revisions. Return to the conversation that explains them.**

[下载 macOS 版](https://github.com/vvanjune/AgentAtlas/releases/latest) · [简体中文](README.zh-CN.md)

AgentAtlas is a local-first macOS workspace for the files created across **Codex, WorkBuddy, and Antigravity**. Browse figures, PDFs, spreadsheets, reference libraries, and scripts together by project, conversation, or delivery batch.

![AgentAtlas comparing two versions of a sample café location analysis](docs/version-comparison.png)

*Version comparison in the interactive demo, using sample data.*

## From scattered files to a project you can pick up again

- **Browse across agents.** Group outputs by project or delivery batch, switch between the tree and gallery, and search filenames, indexed prompts, and notes with **⌘K**.
- **See what changed between revisions.** Open a visual artifact’s version timeline, then compare two candidates side by side or drag the overlay slider. AgentAtlas suggests versions from existing files, so keeping distinct revisions on disk makes them available for comparison.
- **Return to the original conversation.** Inspect provenance from a file or batch. When a supported conversation is identified, open it directly in **Codex** or **WorkBuddy**.
- **Hand off a project with context.** Star final files, organize them into collections, and export a copy with a provenance manifest.

AgentAtlas builds a local, read-only index of your sources. Original files stay where you keep them, and the app does not upload your files or chat history.

## Get started on macOS

1. Download the **macOS arm64 ZIP** from the latest release. The package targets Apple silicon and declares macOS 11 as its minimum version.
2. Unzip it, then open `AgentAtlas.app`. This first release is locally signed and is not Apple-notarized.
3. In **Preferences → Agent sources**, enable the agents you use. Click **Sync**, select a project, and open an output from the gallery or delivery batches.

The current interface is in Simplified Chinese. Source availability depends on the local data provided by each installed agent. [Release downloads](https://github.com/vvanjune/AgentAtlas/releases/latest) · [Apple guidance on opening apps](https://support.apple.com/en-us/102445)

## Build from source

With Node.js 22.5+ and pnpm, run `pnpm install --frozen-lockfile`, then `pnpm build` and `pnpm dev`. Run `pnpm test` for the core and adapter test suites. On an Apple silicon Mac, `pnpm run pack` builds the desktop app.

[Change log](CHANGELOG.md)
