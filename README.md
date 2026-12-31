# Cohort

**本地优先的多人多 Agent 桌面协作工作台** —— 围绕项目把人类成员、本机 CLI 智能体与云端模型组织在同一工作空间中，实现统一接入、`@` 点名委托、过程可观测、产物与代码差异审查以及局域网多人协作。

采用 **Tauri v2 + React + TypeScript + FastAPI + Node.js Connector** 构建，本机项目 API 运行于 `http://127.0.0.1:18765`，无需 Docker 或托管云服务，内置 **简体中文 / English** 双语界面。

> 下载安装包请前往 [GitHub Releases](https://github.com/MillerWu2014/Cohort/releases) · 开发与打包细节见 [打包指南](BUILDING.md) · 源码导航见 [AGENTS.md](AGENTS.md)

---

## 核心功能

### 1. 多智能体统一接入（本机 CLI + 云端模型）

- **27 款主流本机 CLI 智能体**：内置注册表支持 Claude Code、Codex、Gemini CLI、Antigravity、OpenCode、Cursor、Aider、Cline、GitHub Copilot、Kimi、Qwen Code、Goose、DeepSeek 等，在桌面端即可完成环境探测、一键安装、登录授权、可用模型自动探测与下拉切换、连接测试。
- **云端 API Key 接入**：支持 Anthropic、OpenAI、Google、DeepSeek、OpenRouter、Groq、xAI、Mistral、Perplexity 等云端服务商，通过 API Key 快速添加云端 Agent。
- **原生会话增量恢复**：对支持原生 Session 的本地 CLI，自动实现首次全量窗口注入、后续增量上下文同步、自身回复去重与会话失效后的上下文重建，兼顾速度与上下文一致性。

### 2. 项目协作、自由对话与 `@` 点名委托

- **自由对话与项目空间**：支持先从自由对话开始，按需创建项目并绑定本地工作目录；左侧栏统一管理项目与会话，支持排序、拖拽调整侧栏与右侧预览区宽度。
- **精确 `@` 点名与多 Agent 协作**：在会话中 `@` 一个或多个 Agent 分配任务，支持消息引用、重新请求、完成后交接与复核。
- **划词快捷操作与长文本附件**：在消息内容中划选任意片段，会弹出快捷菜单支持 **「添加到对话」「`@` 问智能体」「复制」**，自动以引用卡片附带到输入框；粘贴长文本时自动转为可预览文本附件，避免刷屏。
- **执行轨迹与随时停止**：实时展示 Agent 思考过程、工具调用步骤与等待状态，支持随时中止正在执行的任务。

### 3. 局域网多人协作与权限边界

- **便捷邀请与自动识别**：主机一键生成 `cohort://join?...` 局域网邀请链接（兼容旧版 `agentteams://`）；同事可通过左侧「项目」标题栏独立入口或「应用设置 → 加入他人项目」打开加入弹窗，**自动识别剪贴板中的邀请链接**并完成校验。
- **会话级可见性控制**：每个项目会话可随时切换 **「对项目成员公开」** 或 **「仅自己可见」**（支持侧边栏右键菜单、会话顶栏胶囊及新建草稿预选），草稿和私人讨论默认不对外暴露。
- **共享项目 Agent**：本地项目内的 Agent 自动向已加入的局域网项目成员开放协作调用，顶部成员胶囊与右侧「成员」面板统一展示人与 Agent 身份。
- **清晰的安全边界**：加入局域网会话、调用 Agent、远程设备配对与访问本地目录彼此独立，项目附件存储与本地绑定目录互不混用。

### 4. 右侧工作区：交付产物、Git 变更与成员面板

- **产物（Artifacts）**：聚焦当前会话由 Agent 产出的交付文件，支持应用内 Markdown、代码语法高亮、KaTeX 数学公式与图片预览，也可一键在系统默认应用或访达中打开。
- **变更（Changes）**：基于独立临时 Git 索引自动计算本轮、当前会话相关文件与整个工作区的统一 Diff，使用 `diff2html` 直观审查代码改动。
- **成员（Members）**：查看当前项目中的人类成员与 Agent 列表、在线/运行状态，并支持一键 `@` 点名。

### 5. 技能中心（Skills Hub）与定时任务（Routines）

- **技能中心**：浏览官方目录技能与项目本地 `.md` 技能，点击技能卡片可在应用内查看详情、阅读本地技能文档或直接跳转 GitHub 源码，并一键安装到本机 Agent。
- **定时任务（Routines）**：为项目配置周期性计划任务，按日程自动触发 Agent 执行巡检、日报汇总或例行检查。

### 6. 开箱即用的自包含安装包

- 正式发布的桌面安装包内置对应架构的 **Python 3.13（含桌面后端精简依赖）** 与 **Node.js 22 LTS**，目标电脑无需预先安装 Python、Node.js 或手动 `pip install`，安装后即可直接使用。

---

## 安装指南

### 方式一：直接下载预构建安装包（推荐）

前往 [GitHub Releases](https://github.com/MillerWu2014/Cohort/releases) 下载最新版本的自包含安装包（每次发布均附带 `SHA256SUMS-*.txt` 校验文件）：

| 平台                               | 安装包文件                            | 说明                                        |
| ---------------------------------- | ------------------------------------- | ------------------------------------------- |
| **macOS (Apple Silicon / M 系列)** | `Cohort_*_aarch64.dmg`                | 自包含，内置 arm64 Python 3.13 + Node.js 22 |
| **macOS (Intel)**                  | `Cohort_*_x64.dmg`                    | 自包含，内置 x64 Python 3.13 + Node.js 22   |
| **Windows (x64)**                  | `Cohort_*_x64-setup.exe` / `.msi`     | 自包含安装包                                |
| **Linux (x64)**                    | `.AppImage` / `.deb` / `.rpm`         | 自包含安装包                                |

#### macOS 安装与首次启动说明

1. 如之前安装过旧版，请先完全退出旧版 Cohort / AgentTeams 与后台 Connector。
2. 双击 `.dmg` 并将 `Cohort.app` 拖入「应用程序（`/Applications`）」。
3. 当前发布包为**未签名**构建，首次启动如遇到 macOS 安全提示：
   - 在访达中右键点击 `Cohort.app` → 选择「打开」；或
   - 打开「系统设置 → 隐私与安全性」→ 在底部点击「仍要打开」。

---

### 方式二：从源码运行与本地打包（开发者）

#### 环境要求

- **Node.js** 22.12+（已验证 Node.js 24.12）
- **Rust** 工具链（含 `cargo`）
- **Python** 3.12–3.14（用于后端依赖与测试）
- macOS 需安装 Xcode Command Line Tools（`xcode-select --install`）

#### 安装依赖并启动桌面端

```bash
# 1. 安装 Connector 依赖
npm --prefix packages/agent-connector ci --ignore-scripts

# 2. 安装后端 Python 依赖
python3 -m pip install -r workspace/backend/requirements.txt

# 3. 安装前端依赖
npm --prefix workspace/frontend ci

# 4. 启动原生桌面应用（自动拉起本机 API）
npm --prefix workspace/frontend run desktop
```

仅在浏览器预览前端界面时，可运行：

```bash
npm --prefix workspace/frontend run dev
```

#### 本地构建安装包

```bash
# 快速调试包（未签名，依赖本机 Python/Node）
npm --prefix workspace/frontend run desktop:build -- --debug --no-sign

# macOS 一键构建双架构自包含 DMG（arm64 + Intel），产物输出到 artifacts/macos-release/
npm --prefix workspace/frontend run release:macos
```

完整构建选项、指定自定义 Python/Node 路径与常见问题排查，见 [打包指南](BUILDING.md)。

---

## 快速上手（使用说明）

### 1. 启动并确认本机环境

- 打开 **Cohort** 后，桌面端会自动启动本机项目 API（`http://127.0.0.1:18765`）。
- 点击左下角 **「应用设置」** 可查看本地 API 与 Connector 运行状态，并随时切换 **简体中文 / English**。

### 2. 接入你的智能体

1. 点击左侧导航进入 **「智能体」** 页面。
2. **本机 CLI 智能体**：选择你使用的工具（如 Claude Code、Codex、Gemini CLI 等），按页面指引完成检测/安装与登录授权，点击 **「连接测试」** 验证可用；可用模型会自动探测并支持下拉选择。
3. **云端智能体**：切换到 **「云端 API Key」** 页签，填入对应服务商的 API Key 即可创建云端 Agent。

### 3. 创建项目并组织会话

- 在左侧 **「项目」** 栏点击 `+` 新建项目，可绑定本机代码仓库或文档目录，并选择要加入该项目的 Agent。
- 也可直接点击 **「新建对话」** 进行自由对话，后续按需转为项目。

### 4. `@` 点名、划词引用与执行控制

- 在输入框输入 `@` 选择一个或多个 Agent 发起任务，例如让开发 Agent 修改代码、再 `@` 复核 Agent 检查改动。
- 执行过程中可直接展开思考与工具调用轨迹；如需调整方向，随时点击停止按钮中止当前执行。
- 选中任意回复中的文本段落，通过浮动菜单点击 **「添加到对话」** 或 **「`@` 问智能体」**，即可精准引用上下文继续追问。

### 5. 查看交付产物、Git 变更与成员

- 点击会话顶栏右侧的切换按钮或成员胶囊，可打开右侧面板：
  - **产物**：预览当前会话中 Agent 生成的文档、报告或图表文件。
  - **变更**：实时查看本轮修改、会话相关文件或整个工作区的 Git Diff。
  - **成员**：查看项目中的所有人类成员与 Agent 状态，点击即可在输入框中快速 `@` 对方。

### 6. 局域网邀请同事一起协作

- **发起邀请**：打开 **「应用设置」** → 点击 **「生成邀请码」**，复制生成的 `cohort://join?...` 链接发送给同一局域网内的同事。
- **控制会话可见范围**：在会话顶栏胶囊或左侧会话右键菜单中，按需切换 **「对项目成员公开」** / **「仅自己可见」**。
- **加入他人项目**：复制同事发来的邀请链接，点击左侧「项目」标题栏旁的链接图标（或 **「应用设置 → 加入他人项目」**），弹窗会自动识别剪贴板链接并展示项目信息，确认即可加入协作。

### 7. 使用技能中心与定时任务

- **技能中心**：进入左侧 **「技能」** 页面浏览目录技能或项目内 `.md` 技能；点击卡片查看详情说明与 GitHub 源码，并一键安装到本机 Agent。
- **定时任务**：进入左侧 **「定时任务」** 页面，为指定项目和 Agent 配置周期计划，实现定时巡检与自动汇报。

---

## 本地数据与隐私边界

所有本地数据默认保存在 `~/.teams/`（与源代码目录分离，可通过环境变量自定义）：

| 路径                              | 内容                          |
| --------------------------------- | ----------------------------- |
| `~/.teams/local-workspace.sqlite` | 本机项目、会话与消息数据库    |
| `~/.teams/desktop-local/`         | 桌面 Connector 配置与本机凭据 |
| `~/.teams/files/`                 | 项目附件与交付产物            |
| `~/.teams/preferences.json`       | 原生偏好设置                  |
| `~/.teams/cache/`                 | 运行环境与会话缓存            |

- 首次启动会自动迁入旧数据目录，不覆盖 `.teams` 已有文件，旧目录保留作备份。
- 绑定的本地项目目录与第三方 CLI 自有配置目录均保持原位。
- 本机数据默认留存在本地；当调用外部模型或第三方 CLI 时，请按实际需要留意发送给对应服务的上下文范围。

---

## 仓库结构

| 目录                            | 职责                                                 |
| ------------------------------- | ---------------------------------------------------- |
| `workspace/frontend/minimal`    | 桌面端 React 界面、状态编排与单元测试                |
| `workspace/frontend/desktop`    | Vite 桌面入口与全局样式                              |
| `workspace/frontend/src-tauri`  | Tauri v2 原生窗口、托盘、进程管理与文件动作          |
| `workspace/frontend/lib`        | 共享项目 API 客户端与类型定义                        |
| `workspace/backend`             | 本机项目 API（FastAPI + SQLAlchemy）、协作路由与迁移 |
| `packages/agent-connector`      | 本机 CLI 适配器、会话恢复、技能安装与桌面桥          |
| `registry/`、`cloud_providers/` | 27 款本机智能体与云端服务商注册表源文件              |
| `scripts/`                      | 注册表同步、自包含运行时准备与 macOS 本地发版脚本    |
| `docs/`                         | 产品愿景、第一阶段设计与架构文档                     |

---

## 开发与验证

从仓库根目录运行常用检查：

```bash
# 前端类型检查与单元测试
npm --prefix workspace/frontend run typecheck:desktop
npm --prefix workspace/frontend test

# Connector 测试与注册表同步校验
npm --prefix packages/agent-connector test
node scripts/sync-registry.js --check

# Tauri Rust 单元测试
cargo test --manifest-path workspace/frontend/src-tauri/Cargo.toml --lib

# 桌面后端默认回归测试
make -C workspace test-backend
```

CI 门禁、双架构打包与完整测试说明详见 [打包指南 · GitHub Actions 说明](BUILDING.md#9-github-actions)。

---

## 相关文档与许可

- [打包与发布指南](BUILDING.md)
- [项目结构与开发导航](AGENTS.md)
- [产品定位与演进方向](docs/agentteams-product-vision.md)
- [第一阶段产品设计与开发计划](docs/agentteams-phase-1-local.md)
- [安全说明](SECURITY.md)

原始项目许可及归属信息保留，详见 [LICENSE](LICENSE) 及各子包许可文件。
