# AgentAtlas

**把多个 AI Agent 的产物收进同一个工作台，找得到文件、看得清修订、回得去原聊天。**

[下载 macOS 版](https://github.com/vvanjune/AgentAtlas/releases/latest) · [English](README.md)

一张图可能在 Codex 生成，在 WorkBuddy 改过，相关文稿和脚本又散在 Antigravity 的项目里。AgentAtlas 将 **Codex、WorkBuddy、Antigravity** 的图表、文档、数据表、引文库和代码放到一个本地索引中，让你可以按项目或交付批次找回当时的成果。

![AgentAtlas 左右并排对比咖啡馆选址分析图的两个版本](docs/version-comparison.png)

*交互演示中的版本对比，画面使用示例数据。*

## 下次接着做，能找回上次做到了哪

- **一个视图管理多个 Agent 的产物。** 按项目、聊天或交付批次浏览，在树画布与画廊之间切换，用 **⌘K** 搜文件名、已索引的 Prompt 和备注。
- **对比不同版本的图。** 打开版本时间线，任选两版左右并排，或拖动卷帘滑块查看局部变化。保留在磁盘上的不同修订可以进入版本候选。
- **从成果回到原聊天。** 查看附件和交付批次的溯源信息，有明确来源时可以一键回到 **Codex** 或 **WorkBuddy** 的原聊天。
- **把交付整理成可带走的专题。** 标星确认终稿、跨聊天归集成果，并复制导出文件和溯源清单。

采集采用本地只读索引，原文件保留在原目录。文件和聊天记录留在本机。

## 开始使用

1. 在最新版发布页下载 **macOS arm64 ZIP**。首发包面向 Apple 芯片 Mac，应用标注的最低系统版本为 macOS 11。
2. 解压后打开 `AgentAtlas.app`。首发包采用本地签名，尚无 Apple 公证。
3. 在「偏好设置 → Agent 来源」启用所用的 Agent，点击「同步」，再从项目、画廊或交付批次中打开文件。

不同来源的采集范围取决于 Agent 在本机保留的数据。 [发布下载](https://github.com/vvanjune/AgentAtlas/releases/latest) · [Apple 的应用打开说明](https://support.apple.com/zh-cn/102445)

## 从源码构建

安装 Node.js 22.5+ 与 pnpm。依次运行 `pnpm install --frozen-lockfile`、`pnpm build` 和 `pnpm dev`。用 `pnpm test` 运行测试，在 Apple 芯片 Mac 上用 `pnpm run pack` 打包。

[查看变更日志](CHANGELOG.md)
