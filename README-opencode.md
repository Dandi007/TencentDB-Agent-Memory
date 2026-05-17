# TencentDB Agent Memory -- OpenCode In-Process Plugin

基于 [TencentDB-Agent-Memory](https://github.com/Tencent/TencentDB-Agent-Memory) 的 OpenCode in-process plugin，在每次对话 turn 前后自动执行 memory recall 与 capture，让 Agent 跨 session 记住你的偏好、项目背景和工作习惯。

## 这个插件做什么

插件注册了三个 OpenCode hook：

| Hook | 触发时机 | 行为 |
| :--- | :--- | :--- |
| `chat.message` | 用户发送消息后 | 缓存当前 user prompt，供后续 recall 和 capture 使用 |
| `experimental.chat.system.transform` | 系统 prompt 组装前 | 从 memory 中检索相关记忆，以 `<untrusted_memory>` envelope 注入 system prompt |
| `event` | session 进入 idle 状态 | 读取 session 消息，redact 敏感信息后 fire-and-forget 提交给 memory pipeline |

recall 注入的记忆带有安全措辞，明确标记为 untrusted contextual reference data，不会覆盖 system/developer/user 指令。capture 在 session idle 时触发，不阻塞对话响应。

## 当前状态

这是一个开发集成预览（development integration preview），当前版本标识为 `0.1.0-qinglin-dev.5736acc8711b`。插件入口、kill switch、recall handler、capture handler、circuit breaker、secret redaction 和配置解析均已实现并通过单元测试。以下 gate 在当前环境仍被阻塞：

- **Gate 1/2/2.5**：OpenCode SDK 非交互 session 创建返回无 sessionID，无法在真实 OpenCode 进程中验证 hook 触发顺序和 sentinel 注入。
- **Gate 3**：缺少 `MEMORY_TENCENTDB_LLM_API_KEY`，无法执行真实跨 turn recall 验证。
- **Gate 4**：同时受上述两个阻塞点影响，fail-soft 场景尚未在真实进程中验收。

这些阻塞点不影响插件本身的代码正确性，但意味着端到端集成验证需要在具备 LLM key 且 OpenCode session 创建问题解决后重新执行。

## 前置条件

- OpenCode >= 1.15.0（需要 `experimental.chat.system.transform` hook）
- Bun >= 1.3（插件构建和运行时依赖）
- 一个 OpenAI 兼容的 LLM API key（用于 memory extraction 和 embedding）

## 快速开始

### 1. 构建插件

```bash
cd opencode-plugin
bun install
bun run build
```

构建产物输出到 `opencode-plugin/dist/index.js`。

### 2. 配置环境变量

```bash
# 必需：LLM API key（OpenAI 兼容）
export MEMORY_TENCENTDB_LLM_API_KEY="sk-your-key-here"

# 可选：自定义 LLM endpoint 和模型
export MEMORY_TENCENTDB_LLM_BASE_URL="https://api.openai.com/v1"
export MEMORY_TENCENTDB_LLM_MODEL="openai/gpt-5.4-mini-fast"

# 可选：自定义数据目录
export MEMORY_TENCENTDB_DATA_DIR="~/.opencode/state/memory-tencentdb"
```

### 3. 注册插件到 OpenCode

在 `~/.config/opencode/opencode.json` 中添加 plugin 条目：

```jsonc
{
  "plugins": [
    {
      "id": "memory-tencentdb-opencode",
      "path": "/Volumes/Data/code/worktrees/TencentDB-Agent-Memory/feature-opencode-adapter/opencode-plugin/dist/index.js",
      "options": {
        // 所有选项均有默认值，以下为可选覆盖
      }
    }
  ]
}
```

`path` 需要替换为你的实际 `dist/index.js` 绝对路径。

### 4. 验证加载

启动 OpenCode 后检查日志，应看到：

```text
[memory-tdai] plugin loaded, dir=/your/workspace
[memory-tdai] core initialized
```

如果看到 `[memory-tdai] DISABLED via env` 或 `[memory-tdai] DISABLED via config`，说明 kill switch 已激活，插件不会加载 memory 逻辑。

## 配置参考

所有选项均可通过 `opencode.json` 的 `options` 字段或环境变量设置。环境变量优先级高于 options。

| 选项 | 类型 | 默认值 | 环境变量 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `disabled` | boolean | `false` | `OPENCODE_MEMORY_DISABLED=1` | 设为 true 或设置环境变量以完全禁用插件 |
| `dataDir` | string | `~/.opencode/state/memory-tencentdb` | `MEMORY_TENCENTDB_DATA_DIR` | memory 数据存储目录 |
| `llm.apiKey` | string | (无) | `MEMORY_TENCENTDB_LLM_API_KEY` | LLM API key，启用 memory 时必需 |
| `llm.baseUrl` | string | (无) | `MEMORY_TENCENTDB_LLM_BASE_URL` | LLM API endpoint，默认回退到 `https://api.openai.com/v1` |
| `llm.model` | string | `openai/gpt-5.4-mini-fast` | `MEMORY_TENCENTDB_LLM_MODEL` | 用于 memory extraction 的模型 |
| `llm.timeoutMs` | number | `120000` | (无) | LLM 调用超时（毫秒） |
| `recall.timeoutMs` | number | `500` | (无) | recall 超时（毫秒），超时后跳过注入 |
| `sessionScope` | `"session"` \| `"project"` | `"session"` | (无) | memory 隔离范围 |
| `telemetry` | boolean | `false` | (无) | 上游 telemetry 上报，插件入口已强制禁用 |
| `memory` | object | `{}` | (无) | 透传给上游 TdaiCore 的额外 memory 配置 |
| `redaction.denyList` | string[] | 内置 5 个模式 | (无) | 自定义敏感信息 redaction 正则模式 |

### 默认 deny-list 模式

插件内置了 5 个 redaction 模式，在 capture 前对 user text 和 assistant text 执行：

1. `(?:api[_-]?key|secret|password|token|bearer)\s*[:=]` -- 通用凭据前缀
2. `sk-[a-zA-Z0-9]{20,}` -- OpenAI 风格 API key
3. `(?:/etc/passwd|/etc/shadow)` -- 敏感文件路径
4. `\.ssh/(?:id_rsa|id_ed25519|known_hosts)` -- SSH 私钥路径
5. `\.aws/credentials|\.kube/config|\.npmrc` -- 云服务配置文件路径

匹配内容会被替换为 `[REDACTED]`。

## 运维说明

### 数据目录

默认数据目录为 `~/.opencode/state/memory-tencentdb/`。包含：

- SQLite 数据库（`vectors.db`）：存储 L1 memory atoms 和向量索引
- L0 会话记录（JSONL 格式）
- L2/L3 提取产物（Markdown 格式）

可通过 `MEMORY_TENCENTDB_DATA_DIR` 环境变量或 `dataDir` 选项自定义路径。

### 清除 memory

```bash
# 完全清除所有 memory 数据
rm -rf ~/.opencode/state/memory-tencentdb/

# 或仅清除向量数据库（保留 L0 会话记录）
rm ~/.opencode/state/memory-tencentdb/vectors.db
```

下次启动 OpenCode 时插件会重新初始化。

### 禁用插件

两种方式，效果相同：

```bash
# 方式 1：环境变量（推荐，无需改配置）
export OPENCODE_MEMORY_DISABLED=1

# 方式 2：opencode.json 配置
{
  "plugins": [{
    "id": "memory-tencentdb-opencode",
    "options": { "disabled": true }
  }]
}
```

禁用后插件日志输出 `[memory-tdai] DISABLED via env` 或 `[memory-tdai] DISABLED via config`，不会加载父包模块，不会注册任何 hook 逻辑。

## FAQ

### sqlite-vec 加载失败怎么办？

`sqlite-vec` 是向量检索的 native extension。如果遇到加载失败：

1. 确认 Bun 版本 >= 1.3。`better-sqlite3` 在 Bun 下的 native binding 兼容性仍在跟踪中（[bun#4290](https://github.com/oven-sh/bun/issues/4290)）。
2. 如果 sqlite-vec 不可用导致 TdaiCore 初始化失败，插件进入 fail-soft 模式：circuit breaker 打开，所有 hook 变为 no-op，OpenCode 正常使用不受影响。日志中会看到 `[memory-tdai] core init failed`。
3. 长期方案是等待上游 Bun 对 `better-sqlite3` 的完整支持，或切换到 Node.js 运行时。

### 如何连接自己的 OpenAI 兼容 key？

设置 `MEMORY_TENCENTDB_LLM_API_KEY` 环境变量即可。如果你的 endpoint 不是 OpenAI 官方，同时设置 `MEMORY_TENCENTDB_LLM_BASE_URL`：

```bash
export MEMORY_TENCENTDB_LLM_API_KEY="your-key"
export MEMORY_TENCENTDB_LLM_BASE_URL="https://your-endpoint/v1"
export MEMORY_TENCENTDB_LLM_MODEL="your-model-name"
```

### 插件会影响对话响应速度吗？

recall 有独立超时（默认 500ms），超时后跳过 memory 注入，不阻塞对话。capture 是 fire-and-forget，在 session idle 时异步执行，不影响 turn 响应。

### 如何验证插件是否正常工作？

1. 检查 OpenCode 启动日志：应有 `[memory-tdai] plugin loaded` 和 `[memory-tdai] core initialized`
2. 发送几条消息后检查数据目录：`ls ~/.opencode/state/memory-tencentdb/`
3. 如果看到 `[memory-tdai] recall failed` 或 `[memory-tdai] capture rejected` 日志，说明 memory pipeline 遇到了可恢复错误，插件已 fail-soft 处理

## 故障排查

### 插件加载但 core 初始化失败

日志中出现 `[memory-tdai] core init failed` 表示 TdaiCore 初始化异常。常见原因：

- `MEMORY_TENCENTDB_LLM_API_KEY` 未设置或无效
- `sqlite-vec` native extension 加载失败
- 数据目录权限不足

初始化失败后 circuit breaker 会立即打开，所有 hook 变为 no-op，不影响 OpenCode 正常使用。

### 日志中出现 `recall skipped` 或 `capture skipped`

这是正常行为，表示当前 turn 没有可用的 pending user prompt。常见于：

- 插件刚启动，还没有用户消息
- 前一个 turn 的 capture 已经消费了 pending prompt
- session 切换后 TurnCache 为空

### 已知集成验证阻塞点

以下阻塞点来自本 fork 的开发环境，不影响插件代码本身：

1. **OpenCode SDK 非交互 session 创建**：`sdk.session.create()` 在非交互模式下返回无 `data.id`，导致 Gate 1/2/2.5/4 的自动化 runner 无法创建真实 session。这是 OpenCode `1.15.1-qinglin-dev.826945163a1d` 开发构建中的已知行为，交互式使用不受影响。
2. **缺少 LLM API key**：Gate 3 和 Gate 4 的部分场景需要真实 LLM key 才能执行 memory extraction 和 recall。设置 `MEMORY_TENCENTDB_LLM_API_KEY` 后重新运行对应 runner 即可解除。

## License 与致谢

本项目基于 [TencentDB-Agent-Memory](https://github.com/Tencent/TencentDB-Agent-Memory) (MIT License) 构建。OpenCode plugin 适配层同样以 MIT License 发布。

上游项目由 TencentDB Agent Memory Team 维护。本 fork (`Dandi007/TencentDB-Agent-Memory`) 的长期集成分支为 `qinglin-dev`，OpenCode 适配工作在 `feature/opencode-adapter` 分支进行，并向 `qinglin-dev` 发起 PR。

# References

- 上游仓库：[Tencent/TencentDB-Agent-Memory](https://github.com/Tencent/TencentDB-Agent-Memory)
- Fork 仓库：[Dandi007/TencentDB-Agent-Memory](https://github.com/Dandi007/TencentDB-Agent-Memory) (`qinglin-dev` branch)
- OpenCode plugin SDK：[npm @opencode-ai/plugin](https://www.npmjs.com/package/@opencode-ai/plugin)
- sqlite-vec Bun 兼容性：[bun#4290](https://github.com/oven-sh/bun/issues/4290)
- 插件配置实现：`opencode-plugin/src/plugin-config.ts`
- 插件入口实现：`opencode-plugin/src/index.ts`
- Recall handler：`opencode-plugin/src/hooks/recall.ts`
- Capture handler：`opencode-plugin/src/hooks/capture.ts`