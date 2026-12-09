# AgentAtlas

**Keep your AI project’s files and revisions tied to the chats that produced them.**

[Download for macOS](https://github.com/vvanjune/AgentAtlas/releases/latest) · [简体中文](README.zh-CN.md)

Work with the same AI agent on a project for a while and the history adds up. One chat produces a draft report, the next revises a figure, and another reruns the analysis. When you return a week later, finding the right version can mean opening several chats and folders before you know what changed or why.

AgentAtlas gives that project one local workspace. Find outputs by conversation or delivery batch, compare the revisions you kept, and reopen the original chat when you need the context.

![AgentAtlas comparing two versions of a sample café location analysis](docs/version-comparison.png)

*Two revisions shown side by side, with earlier versions available in the timeline. Sample data from the interactive demo.*

## Find the file, compare revisions, and recover the context

- **Organize a project across conversations.** Browse figures, reports, spreadsheets, reference libraries, and scripts by project, chat, or delivery batch. Use **⌘K** to search filenames, indexed prompts, and notes.
- **Compare versions of a figure.** Pick two revisions from the timeline and inspect them side by side or drag the overlay slider to see exactly where a label, layout, or value changed. AgentAtlas suggests candidates from the files you keep on disk.
- **Open the chat behind the file.** Look up the source of a file or delivery batch, then reopen the linked conversation in **Codex** or **WorkBuddy**.
- **Keep track of what you delivered.** Star final files, group them into collections, and export copies with a provenance manifest.

AgentAtlas indexes local outputs from **Codex, WorkBuddy, and Antigravity**. If several agents work on the same project, their files can appear in one project view.

AgentAtlas builds a local, read-only index. Original files stay in their folders and your files and chat history stay on your Mac.

## Get started on macOS

1. Download the **macOS arm64 ZIP** from the latest release. The package targets Apple silicon and declares macOS 11 as its minimum version.
2. Unzip it, then open `AgentAtlas.app`. This first release is locally signed and is not Apple-notarized.
3. In **Preferences → Agent sources**, enable the agents you use. Click **Sync**, select a project, and open an output from the gallery or delivery batches.

The current interface is in Simplified Chinese. Source availability depends on the local data provided by each installed agent. [Release downloads](https://github.com/vvanjune/AgentAtlas/releases/latest) · [Apple guidance on opening apps](https://support.apple.com/en-us/102445)

## Build from source

With Node.js 22.5+ and pnpm, run `pnpm install --frozen-lockfile`, then `pnpm build` and `pnpm dev`. Run `pnpm test` for the core and adapter test suites. On an Apple silicon Mac, `pnpm run pack` builds the desktop app.

[Change log](CHANGELOG.md)
