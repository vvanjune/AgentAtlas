# AgentAtlas

**把 AI Agent 的产物、修订版本和原聊天放在同一个项目里管理。**

[下载 macOS 版](https://github.com/vvanjune/AgentAtlas/releases/latest) · [English](README.md)

同一个 Agent 只要用得够久，聊天和产物就会一起变多。一条聊天写初稿，下一条改图，隔几天又重跑出一份结果表。等到继续工作或准备交付时，哪一版可以用、两版差在哪、当时为什么那样改，往往要在聊天记录和文件夹之间来回翻。

AgentAtlas 把这些产物按项目、聊天和交付批次集中起来。找到文件后，可以直接比对保留的版本，也可以回到当时的聊天继续工作。

![AgentAtlas 左右并排对比咖啡馆选址分析图的两个版本](docs/version-comparison.png)

*在版本时间线选择两份修订并排对照。画面使用交互演示中的示例数据。*

## 找到成果、看清修订、回到原聊天

- **统一管理同一个项目的产物。** 按项目、聊天或交付批次浏览图表、文稿、数据表、引文库和脚本，用 **⌘K** 搜索文件名、已索引的 Prompt 和备注。
- **在多版产物中比对修订。** 从图表版本时间线选两版左右并排，或拖动卷帘滑块，查看数值、标注和排版哪里变了。留在磁盘上的不同修订可以进入版本候选。
- **从文件回到当时的对话。** 查看附件或交付批次的来源，有明确会话关联时，一键打开 **Codex** 或 **WorkBuddy** 的原聊天。
- **把交付整理成专题。** 标星确认终稿，把跨聊天的文件收进同一专题，并随溯源清单复制导出。

支持索引 **Codex、WorkBuddy 和 Antigravity** 的本地产物。有多个 Agent 参与同一项目时，也能在同一个项目视图里一起浏览。

索引在本机以只读方式建立。原文件留在原目录，文件和聊天记录留在本机。

## 开始使用

1. 在最新版发布页下载 **macOS arm64 ZIP**。首发包面向 Apple 芯片 Mac，应用标注的最低系统版本为 macOS 11。
2. 解压后打开 `AgentAtlas.app`。首发包采用本地签名，尚无 Apple 公证。
3. 在「偏好设置 → Agent 来源」启用所用的 Agent，点击「同步」，再从项目、画廊或交付批次中打开文件。

不同来源的采集范围取决于 Agent 在本机保留的数据。 [发布下载](https://github.com/vvanjune/AgentAtlas/releases/latest) · [Apple 的应用打开说明](https://support.apple.com/zh-cn/102445)

## 从源码构建

安装 Node.js 22.5+ 与 pnpm。依次运行 `pnpm install --frozen-lockfile`、`pnpm build` 和 `pnpm dev`。用 `pnpm test` 运行测试，在 Apple 芯片 Mac 上用 `pnpm run pack` 打包。

[查看变更日志](CHANGELOG.md)
