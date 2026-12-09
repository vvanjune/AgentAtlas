# AgentAtlas 变更日志

## 2026-12-08 · WorkBuddy 标题与原聊天跳转

- [WorkBuddy 适配器](packages/adapters/src/workbuddy-adapter.ts) 优先使用 WorkBuddy 保存的手动标题，再使用数据库标题、聊天记录的 AI 标题或首条用户请求。对带有附件索引与 Codex 引用说明的标题，提取 `My request` 后的请求，保留引用链接的可读名称。缺少有效文本的记录显示「未命名 WorkBuddy 对话」。
- 聊天记录中的旧 AI 标题不会覆盖手动标题。同步时重新处理历史标题，并更新关联附件的搜索索引。标题更新保留原来的项目、模型、归档状态和会话 ID。
- [聊天链接查询](packages/core/src/db.ts) 和 [Electron 接口](packages/desktop/electron/main.ts) 复用同一入口，从已索引的会话记录构造 Codex 或 WorkBuddy 原聊天链接。WorkBuddy 使用 `workbuddy://chat/<uuid>`。树画布、大纲、交付批次与附件溯源都有原聊天入口，批次页与溯源支持复制链接。缺少有效 UUID 的记录没有跳转入口。
- [路径提取](packages/adapters/src/extractors/artifact-extractor.ts) 保留反引号里的完整本地路径，包括目录或文件名中的空格。
- 验证了本机 387 条 WorkBuddy 记录。42 条带上下文前缀的标题得到清理，198 条普通手动标题全部保留。9 项测试和类型检查通过。用打包版在附件溯源点「打开原聊天」，确认 WorkBuddy 5.11.3 显示了指定聊天。
- 打包路径为 `packages/desktop/release/mac-arm64/AgentAtlas.app`。

## 2026-12-08 · 交付批次精修、采集修复与打包统一

- **打包路径统一**：移除旧的额外构建目录 `packages/desktop/release/delivery-batches/` 与残留 `.pnpm-store/`，重新构建并仅保留唯一正式应用 `packages/desktop/release/mac-arm64/AgentAtlas.app`。
- **修复 Codex 最终回复纯文本路径误降级**：[codex-adapter.ts](packages/adapters/src/codex-adapter.ts) 中 `agentMessage` 仅对 `phase === 'commentary'` 或用户输入文件降级为 `viewed`，不再把 `phase === 'final_answer'` 里的纯文本/反引号产出路径误降级或删掉原有 `referenced` 事件，并跳过已由 `recordReplyDelivery` 收录的重复路径。
- **优化 `artifact-manifest.json` 发现性能**：[manifest-backfill.ts](packages/adapters/src/extractors/manifest-backfill.ts) 补全大目录黑名单，限制深扫深度（≤ 4）、目录预算（≤ 400）与耗时熔断（≤ 250ms），触发上限的大型项目自动进入 10 分钟增量冷却（全量同步可立即重扫）；清理旧版清单事件改为单条 SQL。
- **修复非 Codex 批次误标与交互短板**：
  - [types.ts](packages/core/src/types.ts) 与 [db.ts](packages/core/src/db.ts) 为 `DeliveryBatchDTO` 新增 `agentType` 与 `canOpenChat`，Antigravity / WorkBuddy 关联的正式清单保留真实 `sessionId` 和会话标题，不再误显示「原聊天待关联」。
  - [DeliveryBatchesView.tsx](packages/desktop/src/components/DeliveryBatchesView.tsx) 与 [App.tsx](packages/desktop/src/App.tsx) 拆出 `dataVersion` 仅在真实数据变化时刷新，消除点筛选/标星/改备注时的白屏闪烁；左侧「产出类型 / 文件用途 / 状态与健康度」筛选实时联动交付批次并提供一键展开全部；为附件行补齐迷你缩略图、右键菜单、悬停空格 Quick Look 和终稿星标切换。
  - `⌘\` 视图切换快捷键与偏好设置「启动默认工作区视图」([SettingsModal.tsx](packages/desktop/src/components/SettingsModal.tsx)、[main.ts](packages/desktop/electron/main.ts)) 同步支持三态 `gallery` / `canvas` / `deliveries`。
- **验证**：`pnpm build`、`pnpm typecheck` 与 `pnpm test`（`core` 6 项 + `adapters` 3 项，含纯文本最终回复与非 Codex 批次回归断言）全部通过。

## 2026-12-08 · 交付批次与 Codex 原聊天

版本号仍为 `0.1.0`。正式 macOS 构建位于 `packages/desktop/release/mac-arm64/AgentAtlas.app`。

### 用户可见变化

- 顶部新增「交付批次」。选中左侧项目可缩小范围，也可搜索批次名、项目名、聊天名或文件名。点击附件可在溯源抽屉查看原路径、用途和来源。同批次的正式成果和随附材料都有角色标识。
- 有明确 Codex 来源的批次和附件支持「打开原聊天」与「复制链接」。缺 ID 或对应聊天尚未入库的清单显示「原聊天待关联」。已提供真实 ID 的清单会在聊天入库后重新关联。
- 批次中已重新检查的文件可显示「文件失联」或「登记后有变动」。后者比较首次登记时的文件修改时间与大小。
- 专题每次导出到独立目录，默认复制。展开整条聊天时按交付证据筛选文件，去掉曾经固定的 200 项上限。仅查看过的输入不会随聊天项打包，手动加入专题的文件可按原方式导出。详细溯源中的本机原路径、Prompt 与命令由复选框控制。JSON 清单中的 `contentHash` 对应本次导出文件实际字节的 SHA-256。硬链接选项仍可用，界面注明它与源文件共享内容。

### 实现入口

| 位置 | 改动 |
| --- | --- |
| [packages/core/src/db.ts](packages/core/src/db.ts) 和 [types.ts](packages/core/src/types.ts) | 新增 `delivery_batches`，为 `artifact_events` 增加 `batch_id`、`turn_id` 和 `delivery_file_stamp`。启动时追加 SQLite 表和列。`listDeliveryBatches` 按项目、Agent 和事件角色查询；`getSessionDeliveryFiles` 用于专题导出。 |
| [manifest-backfill.ts](packages/adapters/src/extractors/manifest-backfill.ts) | 清单批次按清单路径取得稳定 ID，事件按批次和文件路径取得稳定 ID。相同清单的重新绑定会更新关联。清单在项目目录内分层发现，也可从已知附件目录发现。用清单状态、匹配到的会话和文件状态决定是否重处理。新版首次扫描时移除本清单可识别的旧关联。 |
| [codex-adapter.ts](packages/adapters/src/codex-adapter.ts) | 开始将消息的 `phase` 和工具的 `status` 用于判断来源。批次可来自 `final_answer` 里的本地 Markdown 文件链接。增量检查比较聊天时间和历史表行数、条目序号及可用的更新序号。移除 Codex 从聊天时间窗直接认领同目录文件的路径，清理相应旧索引事件，生成图片的兜底扫描可读子目录。 |
| [artifact-extractor.ts](packages/adapters/src/extractors/artifact-extractor.ts) | 先提取 Markdown 链接目标，再补充纯文本路径。支持常见的空格、括号、转义及路径编码，并补充命令输出中带空格的保存路径。 |
| [App.tsx](packages/desktop/src/App.tsx)、[DeliveryBatchesView.tsx](packages/desktop/src/components/DeliveryBatchesView.tsx) 和 [ProvenanceDrawer.tsx](packages/desktop/src/components/ProvenanceDrawer.tsx) | 批次入口、项目范围、批次附件列表与溯源抽屉联动。从某个批次打开文件时，抽屉优先展示该批次对应的原聊天。 |
| [Electron 主进程](packages/desktop/electron/main.ts)、[预加载脚本](packages/desktop/electron/preload.cts) 和 [IPC 类型](packages/desktop/electron/ipc-types.ts) | 新增批次查询、打开聊天与复制链接接口。主进程从内部会话 ID 查找 Codex 外部 UUID，再构造 `codex://threads/<thread-id>`。后台监听加入 Codex 历史 SQLite 文件及 WAL。 |
| [exporter.ts](packages/adapters/src/exporter.ts) 和 [CollectionModals.tsx](packages/desktop/src/components/CollectionModals.tsx) | 独立导出目录、按会话交付证据选文件、敏感溯源字段开关及导出文件校验值。 |

### 验证记录

- Core、adapters 与 desktop 类型检查通过。两套 Vitest 共 9 项通过。适配器测试覆盖含空格路径、深层目录清单、会话迟到后的重新关联、历史库单独更新、文件变更与失联，以及专题复制导出的文件筛选和隔离。
- macOS arm64 构建通过本机签名校验。用隔离数据库启动打包应用，验证了批次页显示、选中附件和原聊天入口可见。macOS 接收当前 Codex 聊天的链接也经过单独验证。
- 复现测试时，可在仓库根目录使用下面的命令，将测试目录放在当前工作区。桌面冒烟测试使用 `AGENT_ATLAS_DATA_DIR` 隔离数据库和 Electron 配置，并用 `ATLAS_SMOKE_DIR` 记录结果。

```sh
./node_modules/.bin/tsc -p packages/core/tsconfig.json
./node_modules/.bin/tsc -p packages/adapters/tsconfig.json
ATLAS_TEST_DIR="$PWD" ./node_modules/.bin/vitest run --cache=false
```

### 接手时保留的边界

- Codex 链接定位到原聊天。条目中已记录的 `turn_id` 可用于溯源，当前桌面入口没有跳到某一轮的功能。Antigravity 与 WorkBuddy 暂无原生聊天跳转入口。
- 批次与附件事件是一对多关系。同一路径可出现在多个批次，批次记录保存的是来源和登记时的文件状态。原地覆盖后可提示变动，应用不会自动保留旧文件内容。
- 缺少会话 ID 的清单保留为项目级待关联记录。旧资料只有 README、脚本或构建记录时，仍可在原索引视图查找。历史证据未达到批次条件时，不会凭目录和时间把它包装成某条聊天的正式交付。
