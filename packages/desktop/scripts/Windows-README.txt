AgentAtlas | Windows x64 便携版

1. 将整个 ZIP 解压到可写的新文件夹，建议使用较短的路径。
2. 打开 AgentAtlas.exe。请保留同目录的 resources、locales 和 DLL 文件。
3. 在“偏好设置 → Agent 来源”核对已安装的来源。Ctrl+R 增量同步，Ctrl+K 搜索。
4. 按空格使用系统默认程序预览常见文档。PDF 缩略图取决于本机预览组件。
5. 分享专题归档时推荐“安全复制”。硬链接与原件共享内容。导出前请检查备注、聊天标题和隐私选项。

升级时先退出旧版本，用新目录解压运行。程序文件夹与用户索引分开存放。
首次启动可能需要重建搜索索引。建议先在应用完全退出后备份整个 %USERPROFILE%\.agent-atlas 目录，包含专题、星标与备注。
旧版回退时请使用对应版本的备份。不要用删除索引的方式处理启动问题。

默认数据源
Codex        %USERPROFILE%\.codex
WorkBuddy    %USERPROFILE%\.workbuddy
Antigravity  %USERPROFILE%\.gemini\antigravity
自定义目录可设置 AGENT_ATLAS_CODEX_DIR、AGENT_ATLAS_WORKBUDDY_DIR、AGENT_ATLAS_ANTIGRAVITY_DIR，重启后生效。
原聊天跳转需要本机安装对应应用并注册链接协议。

本版本未进行 Windows 代码签名。运行前请核对下载来源与发布页的 SHA-256。
Windows PowerShell 校验命令（将文件名替换为实际下载的 ZIP）
Get-FileHash -Algorithm SHA256 -LiteralPath ".\AgentAtlas.zip"
