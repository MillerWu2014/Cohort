# AgentTeams M1 详细接口、数据模型与界面设计方案

> 2026-12-24 · 工程与交互设计规格（对应 [V2 产品架构与协作标准](agentteams-architecture-and-standards-v2.md) 的 **M1 里程碑**）
>
> **M1 目标**：在单人 + 本地多 Agent 环境下，围绕「知识 / 方案 / 内容交付类」任务，完整打通 **项目真相（Truth）→ 计划拆解与确认（门禁 ①）→ 自动执行产出隔离草稿 → 自动复核挑刺（ReviewVerdict）→ 最多 1 次自动返工 → 异常升级决策（门禁 ②）→ 证据验收并回写项目真相（门禁 ③）** 的端到端闭环。

---

## 1. 范围边界与现有底座复用策略

### 1.1 M1 做什么 / 不做什么

| 维度 | M1 包含 | 留待 M2 / M3 |
|---|---|---|
| **计划与任务模型** | 完整落库 `ProjectTruth`、`CollabPlan`、`CollabWorkItem`、`CollabRun`、`CollabReview`、`CollabEscalation`（Schema 预留 `depends_on` 与 `synthesize` 角色） | M2 开启多工作项 DAG 真并行派发与多片草稿整合定稿；M3 叠加多人 Owner 与跨人审批 |
| **执行与复核闭环** | 计划确认后自动派发执行 Agent → 自动产出版本化草稿 → 自动派发独立复核 Agent 输出结构化 `ReviewVerdict` → 明确阻断项在预算内（默认 1 次）自动返工并复验 | M2 支持跨工作项并发冲突检测与整合终审 |
| **三道硬门禁** | ① 计划确认卡（可编辑拆解、验收项、分工与参考资料）；② 异常/分歧/越权/超限升级决策卡；③ 验收矩阵核对与真相回写 | M3 支持按工作项路由到不同真人的待处理收件箱 |
| **兼容性底线** | 100% 保留自由对话、`Session`/`Channel` 存储、本地 API `127.0.0.1:18765`、云端 API Key 页签、现有产物与 Git Diff 预览 | 不改动既有 `KanbanTask` / `Workflow` 表结构，避免回归 |

### 1.2 现有代码设施复用与新增对照

| 层次 | 直接复用的现有模块 | M1 新增模块 |
|---|---|---|
| **后端存储** | `Workspace`、`WorkspaceMember`、`Channel`、`FileRecord`、`EventRecord`、`ChannelBrief` | 6 张轻量 `collab_*` / `project_truth_*` 表 + 1 个 SQLite/PostgreSQL 双兼容 Alembic 迁移 |
| **后端接口与管道** | `app/routers/files.py`（草稿文件读写）、`app/routers/events.py` & `pipeline.process`（派发与事件通知）、`app/routers/network.py`（鉴权） | `app/routers/collab.py`（`/v1/collab/*`）、`app/services/collab_orchestrator.py`、`app/services/collab_context.py`、`app/services/collab_parser.py` |
| **本机 Connector** | `packages/agent-connector/src/adapters/base.js` 现有轮询、队列与停止控制 | 最小扩展：透传 `collab` 元数据与 `in_reply_to`、支持 `isolate_session_context` 干净上下文、返回停止确认回执 |
| **桌面前端** | `minimal/App.tsx` 三栏壳、`minimal/ArtifactPanel.tsx`、`minimal/ChangePanel.tsx`（复用 `DiffText` 做草稿版本对比）、`minimal/ExecutionTrail.tsx` | 独立目录 `minimal/collab/`（`PlanStatusBar`、`PlanApprovalCard`、`CollabProgressStrip`、`EscalationCard`、`AcceptanceCard`、`TruthPanel`、`ReviewMatrixPanel`、`collab-api.ts`、`collab-types.ts`），**避免继续膨胀 `App.tsx`** |

### 1.3 M1 固化默认值（均支持在计划中覆盖）

1. **自动返工上限**：默认 `rework_limit = 1`（计划确认卡可调 `0` / `1` / `2`）。
2. **非阻断建议处理**：当所有必选验收条 `pass` 且 `blocking_issues` 为空时，直接判定 `PASS` 进入下一阶段，非阻断建议（`non_blocking_suggestions`）附在验收面板供人决定，不触发无谓返工。
3. **本地参考资料默认范围**：项目绑定目录默认对项目内 Agent 只读开放（`L0`），同时在计划确认卡中**显式列出本工作项绑定的参考附件/相对路径**，用户可在启动前增删；访问绑定范围外路径一律触发 `L3` 越权升级。
4. **单 Agent 降级**：若项目仅接入 1 个可用 Agent，允许用户启动计划但须在门禁 ① 与验收矩阵醒目标注「仅 1 位成员，未启用独立复核」。

---

## 2. 数据库模型设计（SQLite & PostgreSQL 双兼容）

遵循 `workspace/backend/app/models.py` 现有约定：UUID 主键使用 `Text`（或 `UUID(as_uuid=False)` 外键匹配 `workspaces.id`）、JSON 字段使用与现有模型一致的 `JSONB`（SQLite 方言下按现有适配正常建表）、时间戳统一 UTC `DateTime(timezone=True)`。

### 2.1 实体关系总览

```mermaid
erDiagram
    Workspace ||--o{ ProjectTruthEntry : "owns"
    Workspace ||--o{ CollabPlan : "owns"
    CollabPlan ||--o{ CollabWorkItem : "contains"
    CollabWorkItem ||--o{ CollabRun : "executes"
    CollabWorkItem ||--o{ CollabReview : "verified_by"
    CollabPlan ||--o{ CollabEscalation : "pauses_on"
    CollabWorkItem ||--o{ CollabEscalation : "triggers"
    CollabRun ||--o| FileRecord : "outputs_draft"
    CollabReview ||--o| FileRecord : "reviews_draft"
```

### 2.2 表结构明细

#### 1) `project_truth_entries`（项目真相层）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `tru_<uuid>` |
| `workspace_id` | `UUID FK(workspaces.id) NOT NULL` | 所属本地/团队项目 |
| `kind` | `Text NOT NULL` | `goal` \| `constraint` \| `decision` \| `glossary` \| `style_guide` |
| `title` | `Text NOT NULL` | 简短标题（≤ 120 字） |
| `content` | `Text NOT NULL` | 正文约定或决策结论（≤ 4000 字） |
| `status` | `Text NOT NULL DEFAULT 'active'` | `active` \| `superseded` \| `archived` |
| `version` | `Integer NOT NULL DEFAULT 1` | 每次更新递增，用于 Context Pack 快照校验 |
| `supersedes_id` | `Text NULL` | 替代的旧条目 ID，保留决策演进链 |
| `source_plan_id` | `Text NULL` | 来源计划 ID（如从验收回写或裁决写入） |
| `source_event_id` | `Text NULL` | 来源消息/事件 ID |
| `confirmed_by` | `Text NOT NULL` | 确认人（如 `human:local@localhost`） |
| `confirmed_at` | `DateTime NOT NULL` | 确认时间 |
| `created_at` / `updated_at` | `DateTime NOT NULL` | 创建/更新时间 |

- 索引：`(workspace_id, status, kind)`。

#### 2) `collab_plans`（协作计划）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `pln_<uuid>` |
| `workspace_id` | `UUID FK(workspaces.id) NOT NULL` | 所属项目 |
| `channel_name` | `Text NOT NULL` | 挂载的主会话名（复用 `Channel.name`） |
| `title` | `Text NOT NULL` | 计划标题 |
| `goal_text` | `Text NOT NULL` | 用户原始目标描述 |
| `status` | `Text NOT NULL DEFAULT 'draft'` | `draft` \| `approved` \| `running` \| `needs_human` \| `ready_for_acceptance` \| `accepted` \| `cancelled` |
| `planner_agent` | `Text NULL` | 负责拆解的 Agent 实例名（`agent_name`） |
| `rework_limit` | `Integer NOT NULL DEFAULT 1` | 默认单任务自动返工上限（0–2） |
| `max_concurrency` | `Integer NOT NULL DEFAULT 1` | **M1 固定为 1，M2 放开至 3** |
| `truth_snapshot_version` | `Integer NOT NULL DEFAULT 0` | 门禁 ① 确认时锁定的项目真相版本号 |
| `owner_email` | `Text NOT NULL` | 人类负责人（单人默认 `local@localhost`，多人直接复用） |
| `root_event_id` | `Text NULL` | 触发创建计划的用户消息事件 ID |
| `final_artifact_file_id` | `Text NULL` | 验收通过的最终交付 `FileRecord.id` |
| `exported_relative_path` | `Text NULL` | 若已导出到本地项目目录，记录相对路径 |
| `created_at` / `updated_at` | `DateTime NOT NULL` | 创建/更新时间 |

- 索引：`(workspace_id, channel_name, status)`。

#### 3) `collab_work_items`（工作项）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `wi_<uuid>` |
| `plan_id` | `Text FK(collab_plans.id) NOT NULL` | 所属计划 |
| `workspace_id` | `UUID NOT NULL` | 冗余便于越权校验与查询 |
| `position` | `Integer NOT NULL DEFAULT 0` | 展示与默认顺序 |
| `title` | `Text NOT NULL` | 工作项标题 |
| `objective` | `Text NOT NULL` | 具体交付要求与边界说明 |
| `role` | `Text NOT NULL DEFAULT 'execute'` | `execute` \| `synthesize`（M2 启用） |
| `depends_on` | `JSONB NOT NULL DEFAULT '[]'` | 前置 `work_item_id[]`（M1 默认空或线性，M2 支持 DAG） |
| `executor_agent` | `Text NOT NULL` | 执行者稳定实例标识（`WorkspaceMember.agent_name`） |
| `reviewer_agent` | `Text NULL` | 复核者稳定实例标识（可空仅限单 Agent 降级） |
| `owner_email` | `Text NOT NULL` | 人类责任人（M3 可按项指定不同成员） |
| `input_file_ids` | `JSONB NOT NULL DEFAULT '[]'` | 绑定的项目附件 `FileRecord.id[]` |
| `input_paths` | `JSONB NOT NULL DEFAULT '[]'` | 绑定的本地项目目录相对路径（只读 `L0`） |
| `acceptance_criteria` | `JSONB NOT NULL DEFAULT '[]'` | `[{ "id": "ac_1", "text": "...", "required": true }]` |
| `status` | `Text NOT NULL DEFAULT 'draft'` | `draft` \| `queued` \| `working` \| `in_review` \| `revising` \| `needs_human` \| `verified` \| `accepted` \| `failed` \| `cancelled` |
| `rework_count` | `Integer NOT NULL DEFAULT 0` | 已自动返工次数 |
| `rework_limit` | `Integer NOT NULL DEFAULT 1` | 本工作项返工上限（默认继承计划） |
| `latest_draft_version` | `Integer NOT NULL DEFAULT 0` | 最新草稿版本号 |
| `latest_draft_file_id` | `Text NULL` | 最新隔离草稿对应的 `FileRecord.id` |
| `latest_verdict_id` | `Text NULL` | 最新复核结论 `CollabReview.id` |
| `created_at` / `updated_at` | `DateTime NOT NULL` | 创建/更新时间 |

- 索引：`(plan_id, position)`、`(workspace_id, status)`。

#### 4) `collab_runs`（单次派发与运行轨迹）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `run_<uuid>` |
| `plan_id` | `Text FK(collab_plans.id) NOT NULL` | 所属计划 |
| `work_item_id` | `Text NULL` | 关联工作项（`plan` 拆解阶段可为空） |
| `workspace_id` | `UUID NOT NULL` | 所属项目 |
| `run_kind` | `Text NOT NULL` | `plan` \| `execute` \| `review` \| `revise` |
| `attempt` | `Integer NOT NULL DEFAULT 1` | 同阶段重试/返工序号 |
| `agent_name` | `Text NOT NULL` | 实际执行 Agent 实例名 |
| `trigger_event_id` | `Text NULL` | 派发给 Agent 的 `EventRecord.id` |
| `reply_event_id` | `Text NULL` | Agent 最终回复的 `EventRecord.id` |
| `handoff_payload` | `JSONB NULL` | 符合 V2 标准四的完整 Handoff JSON |
| `context_pack_meta` | `JSONB NULL` | 注入摘要（`truth_version`, `input_refs`, `egress_provider`） |
| `status` | `Text NOT NULL DEFAULT 'queued'` | `queued` \| `working` \| `completed` \| `failed` \| `stop_requested` \| `cancelled` |
| `output_file_id` | `Text NULL` | 本次运行产出的草稿 `FileRecord.id` |
| `output_version` | `Integer NULL` | 本次运行产出的草稿版本号 |
| `summary` | `Text NULL` | 产物摘要 |
| `assumptions` | `JSONB NOT NULL DEFAULT '[]'` | 本次声明的待核实假设列表 |
| `error_message` | `Text NULL` | 失败或解析异常说明 |
| `started_at` / `finished_at` | `DateTime NULL` | 开始/结束时间 |

- 索引：`(plan_id, work_item_id, started_at)`、`(trigger_event_id)`。

#### 5) `collab_reviews`（复核结论与验收证据）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `rev_<uuid>` |
| `plan_id` | `Text NOT NULL` | 所属计划 |
| `work_item_id` | `Text FK(collab_work_items.id) NOT NULL` | 被审工作项 |
| `run_id` | `Text FK(collab_runs.id) NOT NULL` | 对应的复核 `CollabRun.id` |
| `reviewed_file_id` | `Text NOT NULL` | 被审草稿的 `FileRecord.id` |
| `reviewed_version` | `Integer NOT NULL` | 被审草稿版本号 |
| `reviewer_agent` | `Text NOT NULL` | 复核 Agent 实例名 |
| `verdict` | `Text NOT NULL` | `PASS` \| `NEEDS_REVISION` \| `ESCALATE_CONFLICT` |
| `criteria_results` | `JSONB NOT NULL DEFAULT '[]'` | `[{ criterion_id, status: pass\|fail\|unverified, evidence_ref, note }]` |
| `blocking_issues` | `JSONB NOT NULL DEFAULT '[]'` | `[{ issue_id, type, location, action_required }]` |
| `non_blocking_suggestions` | `JSONB NOT NULL DEFAULT '[]'` | `string[]` |
| `conflict_points` | `JSONB NOT NULL DEFAULT '[]'` | `[{ topic, executor_view, reviewer_view, evidence_refs }]` |
| `is_stale` | `Boolean NOT NULL DEFAULT FALSE` | 草稿出现更新版本后自动置 `true` |
| `created_at` | `DateTime NOT NULL` | 创建时间 |

#### 6) `collab_escalations`（硬门禁 ② 升级决策卡）

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | `Text PK` | `esc_<uuid>` |
| `workspace_id` | `UUID NOT NULL` | 所属项目 |
| `plan_id` | `Text FK(collab_plans.id) NOT NULL` | 所属计划 |
| `work_item_id` | `Text NULL` | 触发的工作项 |
| `run_id` | `Text NULL` | 触发的运行记录 |
| `kind` | `Text NOT NULL` | `conflict` \| `permission` \| `rework_exceeded` \| `missing_input` \| `agent_error` |
| `status` | `Text NOT NULL DEFAULT 'open'` | `open` \| `resolved` \| `dismissed` |
| `title` | `Text NOT NULL` | 卡片标题（一句话说明需要人拍板什么） |
| `summary` | `Text NOT NULL` | 背景与影响说明 |
| `positions` | `JSONB NOT NULL DEFAULT '[]'` | 各方观点与证据 `[{ actor, stance, evidence_ref }]` |
| `options` | `JSONB NOT NULL DEFAULT '[]'` | 可选裁决项 `[{ id, label, action, payload }]` |
| `resolution` | `JSONB NULL` | 用户提交的裁决 `{ action, option_id?, directive?, new_agent?, write_to_truth? }` |
| `resolved_by` | `Text NULL` | 裁决人 |
| `created_at` / `resolved_at` | `DateTime` | 创建/裁决时间 |

- 索引：`(workspace_id, status, created_at)`。

---

## 3. 后端 REST API 详细设计（`/v1/collab/*`）

### 3.1 通用契约（与仓库现有路由完全一致）

- **Base URL**：`http://127.0.0.1:18765/v1/collab`
- **认证与项目定位**：
  - Header：`X-Workspace-Token` 或 `Authorization: Bearer ...`
  - GET / DELETE：`?network=<workspace_id_or_slug>`
  - POST / PATCH / PUT：请求体携带 `"network": "<workspace_id_or_slug>"`
- **统一返回信封**：
  - 成功：`{ "code": 0, "message": "success", "data": { ... } }`
  - 失败：`{ "code": 400|401|403|404|409|422, "message": "...", "data": { "error_code": "..." } }`
- **幂等保护**：所有写操作（`POST /plans`、`approve`、`accept`、`resolve`、`retry`）支持请求头 `Idempotency-Key`（或 body `idempotency_key`），防止弱网/双击造成重复创建计划或重复派发 Agent。

---

### 3.2 项目真相（Truth）接口

#### `GET /v1/collab/truth`
查询当前项目的真相列表与全局真相版本号。
- **Query**：`network`（必填）、`kind`（可选）、`status`（默认 `active`，可传 `all`）
- **Response `data`**：
```json
{
  "truth_version": 4,
  "entries": [
    {
      "id": "tru_01",
      "kind": "decision",
      "title": "首期坚持纯本地与局域网架构",
      "content": "不引入官方云同步与外部账号体系，项目资料保存在 ~/.teams/。",
      "status": "active",
      "version": 1,
      "supersedes_id": null,
      "source_plan_id": "pln_01",
      "confirmed_by": "human:local@localhost",
      "confirmed_at": "2026-12-24T12:00:00Z"
    }
  ]
}
```

#### `POST /v1/collab/truth`
新增一条项目真相（人工直接录入，或从决策沉淀）。
- **Body**：`{ "network": "...", "kind": "goal|constraint|decision|glossary|style_guide", "title": "...", "content": "...", "supersedes_id": null, "source_plan_id": null }`
- **行为**：若 `supersedes_id` 存在，自动将旧条目标记为 `superseded`，并返回新条目与最新 `truth_version`。

#### `PATCH /v1/collab/truth/{entry_id}`
编辑或归档项目真相条目。
- **Body**：`{ "network": "...", "title"?: "...", "content"?: "...", "status"?: "active|archived", "create_revision"?: true }`
- **说明**：对已确认的 `decision` 条目，若 `create_revision: true` 则保留旧版本为 `superseded` 并新建替代记录，保持可追溯。

---

### 3.3 协作计划与硬门禁 ① 接口

#### `GET /v1/collab/plans`
查询项目或指定会话下的协作计划概要列表。
- **Query**：`network`（必填）、`channel`（可选）、`status`（可选）
- **Response `data`**：`{ "plans": [PlanSummary], "active_plan_id": "pln_01" | null }`

#### `POST /v1/collab/plans`
发起一个新协作计划（进入 `draft` 状态）。
- **Body**：
```json
{
  "network": "my-project",
  "channel": "session-abc",
  "title": "Q3 增长与改版方案",
  "goal_text": "产出一份含竞品对比、信息架构与风险排期的完整方案，关键数据必须有依据。",
  "mode": "planner_draft",
  "planner_agent": "claude-local-01",
  "default_executor_agent": "claude-local-01",
  "default_reviewer_agent": "codex-local-02",
  "rework_limit": 1,
  "input_file_ids": ["file_101"],
  "input_paths": ["docs/agentteams-product-vision.md"],
  "work_items": []
}
```
- **两种模式**：
  - `mode = "planner_draft"`：后端先落库 `status="draft"` 计划，并立即向 `planner_agent` 派发一次 `run_kind="plan"` 任务（携带项目真相 + 参考资料清单 + 可用 Agent 列表），Planner 返回结构化工作项与验收标准草案后自动填充到 `collab_work_items` 并广播 `workspace.collab.updated`；
  - `mode = "manual"`：直接按 `work_items` 创建草案，立即展示门禁 ① 确认卡。
- **校验**：
  - 同一会话同时只允许 1 个未终结（非 `accepted`/`cancelled`）的活跃计划，冲突返回 `409 PLAN_ALREADY_ACTIVE`；
  - 校验所选 Agent 均属于当前项目且未移除，跨项目 Agent 返回 `403 AGENT_OUT_OF_PROJECT`。

#### `GET /v1/collab/plans/{plan_id}`
获取单个计划的完整工作台视图（前端主渲染接口，单次拉全）。
- **Query**：`network`（必填）
- **Response `data`**：
```json
{
  "plan": {
    "id": "pln_01",
    "channel": "session-abc",
    "title": "Q3 增长与改版方案",
    "goal_text": "...",
    "status": "running",
    "planner_agent": "claude-local-01",
    "rework_limit": 1,
    "truth_snapshot_version": 4,
    "current_truth_version": 4,
    "egress_disclosures": [
      { "agent_name": "codex-local-02", "provider": "openai", "scope": "项目真相 + 2 份绑定资料" }
    ],
    "final_artifact_file_id": null,
    "created_at": "2026-12-24T12:10:00Z"
  },
  "work_items": [
    {
      "id": "wi_01",
      "position": 0,
      "title": "撰写竞品协作模式对比与改版核心方案",
      "objective": "...",
      "role": "execute",
      "depends_on": [],
      "executor_agent": "claude-local-01",
      "reviewer_agent": "codex-local-02",
      "independent_review": true,
      "input_file_ids": ["file_101"],
      "input_paths": ["docs/agentteams-product-vision.md"],
      "acceptance_criteria": [
        { "id": "ac_1", "text": "覆盖 3 款代表竞品的协作模式与权限边界", "required": true },
        { "id": "ac_2", "text": "所有关键数据标注来源或明确标记为假设", "required": true }
      ],
      "status": "in_review",
      "rework_count": 0,
      "rework_limit": 1,
      "latest_draft_version": 1,
      "latest_draft_file_id": "file_draft_01",
      "latest_review": { "...CollabReview..." },
      "runs": [
        { "id": "run_01", "run_kind": "execute", "agent_name": "claude-local-01", "status": "completed", "output_version": 1, "trigger_event_id": "evt_1", "reply_event_id": "evt_2" },
        { "id": "run_02", "run_kind": "review", "agent_name": "codex-local-02", "status": "working", "trigger_event_id": "evt_3" }
      ]
    }
  ],
  "open_escalations": [],
  "truth_candidates_on_accept": [
    { "kind": "decision", "title": "...", "content": "...", "source_work_item_id": "wi_01" }
  ]
}
```

#### `PATCH /v1/collab/plans/{plan_id}`
在 `draft` 状态下修改计划标题、返工上限、工作项列表、验收标准、执行/复核分工与绑定参考资料。
- **约束**：仅允许在 `status == "draft"` 时全量编辑；运行中仅允许修改尚未启动（`draft`/`queued`）的工作项。

#### `POST /v1/collab/plans/{plan_id}/approve`（硬门禁 ①：确认并启动）
- **Body**：`{ "network": "...", "allow_single_agent_without_review"?: false, "acknowledged_egress"?: true }`
- **后端强校验**：
  1. 计划必须处于 `draft` 且至少有 1 个工作项、每项至少有 1 条验收标准；
  2. 所有工作项的 `executor_agent` 必须在本项目内且当前在线（离线返回 `409 AGENT_OFFLINE`，附具体离线成员列表）；
  3. 若 `reviewer_agent == executor_agent`，拒绝返回 `422 REVIEWER_MUST_BE_INDEPENDENT`；若 `reviewer_agent` 为空且 `allow_single_agent_without_review != true`，返回 `422 CONFIRM_NO_INDEPENDENT_REVIEW`；
  4. 锁定 `truth_snapshot_version`，将 `plan.status` 置为 `running`，将首个可执行工作项置为 `working` 并立即生成 `CollabRun(run_kind="execute")` 与派发事件；
  5. 同步更新 `ChannelBrief` 的 `objective` 与 `next_step`。

#### `POST /v1/collab/plans/{plan_id}/cancel`
取消整个计划。
- **行为**：将所有未启动工作项置 `cancelled`；对正在 `working`/`in_review`/`revising` 的 `CollabRun` 发出 `workspace.agent.control(action="stop")`，将对应 run 标记为 `stop_requested`（**未收到执行端回执前不伪装成已停止**）。

---

### 3.4 工作项控制、版本历史与硬门禁 ③ 接口

#### `GET /v1/collab/work-items/{work_item_id}/versions`
返回该工作项全部隔离草稿版本及对应复核结论，用于右栏版本切换与 Diff 对比。
- **Response `data`**：
```json
{
  "work_item_id": "wi_01",
  "versions": [
    {
      "version": 1,
      "file_id": "file_draft_01",
      "filename": "drafts/pln_01/wi_01/v1.md",
      "created_by_agent": "claude-local-01",
      "run_id": "run_01",
      "summary": "完成初稿 v1",
      "assumptions": ["竞品 B 定价待复核"],
      "review": { "verdict": "NEEDS_REVISION", "is_stale": true, "blocking_count": 1 }
    },
    {
      "version": 2,
      "file_id": "file_draft_02",
      "filename": "drafts/pln_01/wi_01/v2.md",
      "created_by_agent": "claude-local-01",
      "run_id": "run_03",
      "summary": "补充竞品 B 依据与假设标注",
      "assumptions": ["竞品 B 2026Q2 定价页引用已补充"],
      "review": { "verdict": "PASS", "is_stale": false, "blocking_count": 0 }
    }
  ]
}
```

#### `POST /v1/collab/work-items/{work_item_id}/retry`
对处于 `failed` / `cancelled` 的工作项重新发起当前阶段执行（生成新 `CollabRun`，不覆盖历史记录）。

#### `POST /v1/collab/work-items/{work_item_id}/stop`
向当前工作项活跃 `CollabRun` 对应的 Agent 发送真实停止控制命令，返回 `{ "run_id": "...", "status": "stop_requested", "scope": "channel" }`。

#### `POST /v1/collab/plans/{plan_id}/accept`（硬门禁 ③：验收通过）
- **Body**：
```json
{
  "network": "my-project",
  "work_item_id": "wi_01",
  "truth_entries_to_commit": [
    {
      "kind": "decision",
      "title": "Q3 改版聚焦知识类半自动协作",
      "content": "首期打通单人本地多 Agent 计划确认、自动复核与验收闭环。",
      "supersedes_id": null
    }
  ],
  "export_relative_path": "docs/q3-growth-plan.md"
}
```
- **行为**：
  1. 校验计划处于 `ready_for_acceptance`（或单 Agent 降级执行完成后）；
  2. 将所选最新草稿锁定为 `final_artifact_file_id`，计划与工作项状态更新为 `accepted`；
  3. 批量写入 `truth_entries_to_commit` 到 `project_truth_entries`；
  4. 若提供 `export_relative_path`（仅允许相对路径且防目录穿越），前端或本机桥在用户授权下将定稿内容写入本地项目目录（后端先返回定稿 `file_id` 与目标路径供 Tauri 原生写入或受控写入）。

#### `POST /v1/collab/plans/{plan_id}/request-revision`（硬门禁 ③：提出修改）
- **Body**：
```json
{
  "network": "my-project",
  "work_item_id": "wi_01",
  "feedback": "第 3 节风险排期需要补充对离线场景的降级说明。",
  "failed_criteria_ids": ["ac_2"],
  "reset_rework_budget": true
}
```
- **行为**：沿用原计划与工作项，将旧 `CollabReview` 标为 `is_stale = true`，若 `reset_rework_budget=true` 则重置 `rework_count = 0`，立即派发 `run_kind="revise"`，修订完成后再次自动进入复核。

---

### 3.5 分歧 / 越权升级（硬门禁 ②）接口

#### `GET /v1/collab/escalations`
查询当前项目下待人处理的升级项（驱动左栏「待我处理」角标与列表）。
- **Query**：`network`（必填）、`status`（默认 `open`）

#### `POST /v1/collab/escalations/{escalation_id}/resolve`
提交人类裁决并恢复被阻塞的协作流。
- **Body**：
```json
{
  "network": "my-project",
  "action": "adopt_option",
  "option_id": "opt_keep_local",
  "directive": "坚持纯本地 + 局域网架构，不要引入云端同步章节。",
  "write_to_truth": true,
  "truth_entry": {
    "kind": "decision",
    "title": "方案排除云端同步能力",
    "content": "首期方案完全基于本地与局域网，不设计云端同步架构。"
  },
  "new_agent": null
}
```
- **`action` 支持的五类标准动作**：
  - `adopt_option`：采纳决策卡给出的某一方观点/预设方案 → 触发执行者按裁决修订或直接放行；
  - `custom_directive`：输入自定义裁决意见 → 注入工作项上下文并恢复执行/复核；
  - `grant_once`：针对 `permission` 类越权申请（如读取某份额外文件）批准一次范围授权并恢复执行；
  - `deny_and_fallback`：拒绝越权请求并指示 Agent 在原边界内降级完成；
  - `reassign`：针对离线或持续失败，改派给 `new_agent` 重新执行当前阶段。

---

## 4. 编排引擎、事件协议与 Connector 最小适配

### 4.1 后端编排流转与路由隔离（杜绝误唤醒）

```mermaid
sequenceDiagram
    participant UI as 桌面前端
    participant API as FastAPI /v1/collab
    participant Orch as CollabOrchestrator
    participant Pipe as ONM Pipeline & Events
    participant Conn as Local Connector
    participant CLI as 本机 Agent CLI

    UI->>API: POST /plans/{id}/approve (门禁①)
    API->>Orch: start_plan(plan_id)
    Orch->>Orch: 组装 4 层 Context Pack
    Orch->>Pipe: emit workspace.message.posted (source=system:collab, suppress_mention_routing=true)
    Pipe-->>Conn: poll / stream 收到派发事件
    Conn->>CLI: 以隔离上下文执行 Prompt
    CLI-->>Conn: 返回正文 + json:collab-result 块
    Conn->>Pipe: emit workspace.message.posted (in_reply_to=trigger_event_id, collab={run_id})
    Pipe->>Orch: on_agent_reply(event) 拦截处理（跳过旧自由群聊路由）
    Orch->>Orch: 落库 Draft v1 (FileRecord) + 校验输出
    Orch->>Pipe: 自动派发 Reviewer (run_kind=review)
    Pipe-->>UI: emit workspace.collab.updated
```

**关键防误触发规则（在 `workspace_mod.py` 中落实）**：
1. 凡 `event.metadata.get("collab")` 存在、或 `in_reply_to` 指向活跃 `CollabRun.trigger_event_id` 的消息：
   - **禁止**走自由群聊的正文 `@` 解析；
   - **禁止**触发旧版 `review_handoff.py` 与 `completion_routing.py`；
   - **唯一**由 `CollabOrchestrator.on_agent_reply()` 接管状态推进。
2. 派发给 Agent 的消息设置 `payload.message_type = "collab_dispatch"`（或带 `metadata.collab.hidden_in_main_stream = true`），这样主会话流里只显示紧凑的进度条与门禁卡片，**不会把几千字的 Context Pack Prompt 直接倾倒在用户聊天框里**；用户点开某次运行的「查看详情」仍可审计完整输入输出。

### 4.2 结构化输出协议与解析容错（适配所有本地 CLI）

为了不强依赖任何单一厂商的 Function Calling，M1 采用 **「自然语言正文 + 尾部标准化栅栏块」** 协议：

- **Executor / Reviser 输出约定**：正文直接写草稿 Markdown，末尾附带：
  ````markdown
  ```json:collab-result
  {
    "summary": "一句话概括本版改动",
    "assumptions": ["列出尚未验证的假设"],
    "truth_candidates": [
      { "kind": "decision", "title": "...", "content": "..." }
    ],
    "permission_request": null
  }
  ```
  ````
  编排器剥离尾部栅栏块后，将干净的 Markdown 正文直接保存为隔离草稿 `drafts/<plan_id>/<work_item_id>/v<n>.md`（`FileRecord`）。
- **Reviewer 输出约定**：末尾输出符合 V2 标准四的 ` ```json:collab-verdict ` 块（包含 `verdict`, `criteria_results[]`, `blocking_issues[]`, `non_blocking_suggestions[]`, `conflict_points[]`）。
- **强约束与容错**：
  - 后端严格校验：若 `criteria_results` 中任一必选条为 `fail`，即便模型输出 `PASS`，后端强制改判 `NEEDS_REVISION`；
  - 若 Agent 回复未包含合法 JSON 栅栏块：后端自动发 **1 次轻量格式纠偏请求**（要求只补发结构化 JSON 块，不重写正文）；若仍解析失败，则不静默卡死，直接生成 `kind="agent_error"` 的**升级决策卡（门禁 ②）**，附原始回复全文供用户选择「重试」或「人工放行」。

### 4.3 Connector 最小改动清单（`packages/agent-connector`）

仅需 3 处向后兼容的小改动，所有既有适配器（Claude Code、Codex、Gemini CLI 等）即可立刻接入 M1：

1. **隔离上下文开关（`adapters/base.js`）**：当收到 `msg.metadata?.collab?.isolate_session_context === true` 时，跳过 `buildThreadHistory` / 原生历史拼装，直接把后端组装好的 4 层 Context Pack 作为干净单轮输入交给适配器，避免历史闲聊干扰计划任务。
2. **关联元数据回传（`adapters/base.js` & `workspace-client.js`）**：发送状态事件、工具轨迹与最终回复时，自动原样附带 `in_reply_to: msg.eventId` 以及 `collab: { plan_id, work_item_id, run_id }`。
3. **停止回执事件**：执行 `stop` 控制动作后，无论成功终止或任务已结束，均向后端回发 `workspace.agent.control.ack`（`{ target_run_id, channel, stopped: true|false, reason }`），由后端更新 `CollabRun.status` 为 `cancelled` 并广播 `workspace.collab.updated`。

---

## 5. 桌面端界面与交互详细设计

严格延续 `workspace/frontend/minimal/` 现有极简单色视觉语言与三栏骨架，**不引入重型看板路由**，所有协作体验自然长在现有项目会话与右侧抽屉里。

### 5.1 全局三栏布局演进

```text
┌─────────────────────┬─────────────────────────────────────────────┬───────────────────────────────┐
│ 左栏 (Sidebar)       │ 中栏 (Primary Pane)                         │ 右栏 (RightWorkbenchPanel)     │
├─────────────────────┼─────────────────────────────────────────────┼───────────────────────────────┤
│ [项目切换器]         │ [会话顶栏] Q3 增长与改版方案  [成员 3] [面板]│ [真相] [验收●] [产物] [文件]   │
│                     ├─────────────────────────────────────────────┼───────────────────────────────┤
│ ● 待我处理 (1)      │ [PlanStatusBar · 40px 吸顶，仅计划活跃时显] │ 版本: [v2 (最新) ▾] [对比 v1] │
│   └ 分歧待裁决 · Q3 │  ● 复核中 · 步骤 3/4 · 小陈正在复核 v2 [停]│                               │
│                     ├─────────────────────────────────────────────┤ ■ 验收矩阵 (2/2 通过)         │
│ 会话                │ [消息流 message-stream]                     │  ✓ 覆盖 3 款竞品模式与权限    │
│  ▸ Q3 增长与改版 🟡 │  ┌─ PlanApprovalCard (已确认·折叠摘要) ──┐ │    依据: v2#L18-L95 [定位]    │
│  · 自由讨论         │  └───────────────────────────────────────┘ │  ✓ 关键数据标注来源或假设     │
│                     │  ┌─ CollabProgressStrip (折叠时间线) ────┐ │    依据: v2#L62-L88 [定位]    │
│ 工作区              │  │ ✓ 小林 完成初稿 v1 (14:02)    [看稿]  │ │                               │
│  · 文件             │  │ ↻ 小陈 复核发现 1 项缺依据    [明细]  │ │ ▸ 非阻断建议 (1)            │
│  · 定时任务         │  │ ✓ 小林 自动修订 v2 (14:05)    [对比]  │ │ ▸ 待核实假设 (1)            │
│  · 技能             │  │ ⋯ 小陈 复验 v2 中…            [轨迹]  │ │                               │
│                     │  └───────────────────────────────────────┘ │ ───────────────────────────── │
│                     │  ┌─ EscalationCard / AcceptanceCard ─────┐ │ [草稿正文 / Diff 预览区]      │
│                     │  └───────────────────────────────────────┘ │  (点击上方 [定位] 自动滚动)   │
│                     ├─────────────────────────────────────────────┤                               │
│                     │ [Composer] [+ 发起协作计划] [自动/指定/仅记]│ [提出修改]       [验收通过]   │
└─────────────────────┴─────────────────────────────────────────────┴───────────────────────────────┘
```

### 5.2 核心交互组件规格

#### 组件 A：发起协作计划入口（Composer 扩展）
- 在项目会话（已绑定本地目录或项目空间）的 Composer 工具栏左侧增加轻量按钮 **`发起计划`**（自由对话模式下点击则先提示「转为项目后可开启多 Agent 协作计划」）。
- 点击后在输入框上方展开紧凑的发起条：
  - 目标输入框（可把当前草稿自动带入）；
  - 可选指定 **规划 Agent**（默认选项目首位在线 Agent）；
  - 可选快捷勾选本地参考文件/附件；
  - 提交后立即调用 `POST /v1/collab/plans(mode="planner_draft")`，流内展示「规划 Agent 正在读取项目真相并拆解任务与验收标准…」，也可点击「跳过拆解，手动填写」立刻切换到空编辑卡。

#### 组件 B：`PlanApprovalCard`（硬门禁 ①：计划确认卡）
居中嵌在消息流中，确认前为**完整编辑态**，确认启动后自动折叠为一行可展开的**已锁定快照摘要**：
- **顶部**：计划标题（可编辑）+ 关联项目真相版本标签（如 `已注入项目真相 v4 · 5 条` — 点击可展开右栏「真相」核对）。
- **工作项配置区**（M1 主推单工作项清晰配置，也支持 `+ 添加工作项` 按序推进）：
  - 工作项标题与交付说明；
  - **分工行**：`执行者 [小林 · claude-local-01 ▾]` → `复核者 [小陈 · codex-local-02 ▾]`（下拉仅列本项目在线/可用实例，自动禁止两者选同一实例；若仅 1 个 Agent 则展示黄色提醒「无独立复核」）；
  - **验收标准列表（可增删改）**：每条支持勾选 `必选` 与内联编辑文案；
  - **绑定参考资料**：Tag 列表展示本项引用的附件与本地相对路径，支持 `+ 绑定资料` / `× 移除`。
- **策略与外发提示行**：
  - `自动返工上限：[0] [1 · 推荐] [2]`；
  - 若执行或复核 Agent 使用外部云端模型，显示灰底提示条：`外发提示：小陈（OpenAI）将接收项目真相与 2 份绑定资料`。
- **底部按钮**：主按钮 **`确认并启动`**、次按钮 **`重新拆解`**、文字按钮 **`取消计划`**。

#### 组件 C：`CollabProgressStrip`（半自动推进折叠时间线）
- 将「执行 → 复核 → 自动返工 → 复验」的全过程收拢为一条紧凑、清晰的状态时间线，**不让中间提示词与多轮复核长文刷爆主聊天流**。
- 每一行显示：`状态图标 + Agent 名 + 动作结论 + 时间 + 快捷链接（[看稿] / [对比] / [评审明细] / [执行轨迹]）`。
- 点击 `[执行轨迹]` 复用现有 `ExecutionTrail` 展开工具调用与思考过程；点击 `[看稿]` / `[对比]` 直接在右栏定位到对应版本或 Diff。

#### 组件 D：`EscalationCard`（硬门禁 ②：分歧 / 越权 / 超限决策卡）
- 当后端产生 `open` 状态的 `CollabEscalation` 时，在流底渲染带琥珀色左侧竖条的卡片，同时左栏「待我处理」角标 +1：
  - **头部徽章**：`分歧待裁决` / `越权待审批` / `返工已达上限` / `缺少输入材料` / `执行异常`；
  - **冲突/详情区**：并列展示执行者与复核者的立场摘要及可点击的证据链接（或展示越权请求的具体路径/动作）；
  - **裁决区**：
    - 预设单选项（如「采纳执行者意见」「采纳复核者意见要求修订」「批准本次读取」「拒绝并降级继续」「改派给其他成员」）；
    - 补充指示输入框（可选或自定义裁决时必填）；
    - 勾选框：`☐ 将此决定同步记入「项目真相」`（分歧类默认勾选，越权类默认不勾选）；
  - **主按钮**：`提交裁决并继续`。

#### 组件 E：`AcceptanceCard`（硬门禁 ③）与右栏 `ReviewMatrixPanel`
- 进入 `ready_for_acceptance` 时，流内出现简洁的 `AcceptanceCard`，同时右栏自动切到 **`验收`** 标签页：
  - **顶部版本条**：切换 `v1` / `v2` / `对比 v1 → v2`（直接复用 `ChangePanel.tsx` 的 `DiffText` 渲染 Markdown 文本差异）；
  - **验收矩阵**：逐条展示 `✓ 通过` / `✗ 未通过` / `? 未验证` / `↻ 需复验`，每条附复核理由与 `[定位]` 按钮（点击将右栏下方 Markdown 预览滚动到对应段落）；
  - **风险提示折叠区**：单独列出 `待核实假设 (N)` 与 `非阻断优化建议 (N)`，让用户一眼看清哪些内容是 Agent 推测而非实证；
  - **吸底双按钮**：
    - **`验收通过`**：弹出轻量内联确认区，列出系统抽取的 `truth_candidates_on_accept`（默认勾选），以及可选的 `导出到本地目录（如 docs/xxx.md）`，点击「确认定稿」完成闭环；
    - **`提出修改`**：展开精简反馈框（可勾选未满意的验收条），提交后沿用原计划发起定向修订，旧验收结论自动标 `↻ 需复验`。

#### 组件 F：右栏 `TruthPanel`（项目真相面板）
- 任何时候点击右栏 **`真相`** 标签页均可查看与维护项目级单一真相源：
  - 按 5 类标签筛选/分组：`目标`、`约束`、`已确认决策`、`术语与风格`；
  - 支持 `+ 新增条目`、内联编辑、归档，已替代的旧决策可展开「查看历史版本」；
  - 若当前运行中的计划所基于的 `truth_snapshot_version < current_truth_version`，在 `PlanStatusBar` 显示柔和提示条：`项目真相已更新，是否通知当前任务同步最新约定？`（不静默中断运行中任务）。

### 5.3 异常与边界交互规范

| 边界场景 | 界面与后端表现 |
|---|---|
| **规划拆解中用户取消或刷新页面** | 计划已落库 `draft` + `run_kind=plan`，刷新后通过 `GET /v1/collab/plans` 自动恢复等待态；点击取消向 Planner 发 stop |
| **确认启动时某位 Agent 突然离线** | 门禁 ① 不放行，就地标红离线成员，提供「刷新连接状态」或「更换其他在线成员」 |
| **点击「停止」后执行端暂未回执** | 状态栏显示 `正在请求停止（作用范围：本会话）`，按钮置灰防连点，绝不提前伪装为 `已停止` |
| **Agent 未按协议返回 JSON 栅栏块** | 后端自动发 1 次静默格式纠偏；仍失败则弹出 `执行异常` 升级卡，保留原始正文供用户「重试」或「直接作为草稿进入下一步」 |
| **用户修改已验收/已复核草稿后** | 旧 `CollabReview.is_stale` 置 `true`，右栏验收矩阵旧勾自动变为 `↻ 需复验` |
| **项目切换 / 会话切换** | 严格按 `workspace_id + channel_name` 隔离状态，切换即清空旧计划缓存并重新拉取，杜绝跨项目串台 |

### 5.4 前端模块化文件规划（保持 `App.tsx` 轻薄）

```text
workspace/frontend/minimal/collab/
├── collab-types.ts          # Plan / WorkItem / Run / Review / Escalation / Truth 类型定义
├── collab-api.ts            # 封装 /v1/collab/* 请求（复用 workspace token 与错误封装）
├── useCollabWorkspace.ts    # 状态管理 Hook（拉取计划、订阅 collab.updated 事件、维护待处理角标）
├── PlanStatusBar.tsx        # 中栏顶部 40px 计划进度条
├── PlanApprovalCard.tsx     # 门禁 ① 计划拆解与确认卡
├── CollabProgressStrip.tsx  # 流内折叠执行/复核/返工时间线
├── EscalationCard.tsx       # 门禁 ② 分歧/越权/超限决策卡
├── AcceptanceCard.tsx       # 门禁 ③ 验收汇总与真相回写确认卡
├── TruthPanel.tsx           # 右栏「真相」面板
├── ReviewMatrixPanel.tsx    # 右栏「验收」面板（含版本 Diff 与证据跳转）
└── collab.test.ts           # 纯逻辑单测（状态机展示、验收汇总、stale 判断、表单校验）
```

- `App.tsx` 仅做 4 处极薄接入：左栏渲染「待我处理」入口、消息流顶部挂 `PlanStatusBar`、流内挂 4 类协作卡片、右侧 `artifact-pane` 切为统一的 `RightWorkbenchPanel`（内部整合 `TruthPanel`、`ReviewMatrixPanel` 与原有 `ArtifactPanel`）。
- 所有新增文案同步维护在 `workspace/frontend/minimal/translations.ts`（中英文双语）。

---

## 6. M1 研发实施批次与验收清单

> 前提：M0（对应 [agentteams-phase-1-local.md](agentteams-phase-1-local.md) 的 D0–D3：实例身份、确定性发送、请求级状态与真实停止）完成后或并行收尾接入。

| 批次 | 交付内容 | 主要代码入口 | 自测与完成条件 |
|---|---|---|---|
| **B1 · 数据模型与基础 API** | 6 张表 + Alembic 迁移；Truth CRUD、Plan CRUD、门禁 ① `approve` 校验、Escalation 查询 | `models.py`, `alembic/versions/`, `routers/collab.py`, `main.py` | SQLite `:memory:` pytest 全覆盖 CRUD、并发唯一活跃计划冲突、跨项目 Agent 拦截、独立复核校验 |
| **B2 · 编排引擎与 Connector 适配** | 4 层 Context Pack 组装、结构化输出解析与 1 次格式纠偏、`execute → review → auto-rework(≤1) → escalate/ready` 状态机、`workspace_mod.py` 路由隔离、Connector 3 处最小适配 | `services/collab_orchestrator.py`, `collab_context.py`, `collab_parser.py`, `mods/workspace_mod.py`, `packages/agent-connector/src/adapters/base.js` | 用可控模拟适配器跑通完整状态机单测：一次通过、发现阻断项自动返工 1 次后通过、返工超限升级、分歧升级、格式异常降级、正文 `@` 零误唤醒 |
| **B3 · 桌面端三门禁与右栏工作台** | `minimal/collab/` 全套组件、右栏 4 标签集成、Composer 发起入口、中英文文案 | `workspace/frontend/minimal/collab/*`, `ArtifactPanel.tsx`, `Composer.tsx`, `App.tsx`, `translations.ts`, `styles.css` | `npm --prefix workspace/frontend run typecheck:desktop` 与 `minimal` vitest 全绿；窄窗口与深浅色主题正常 |
| **B4 · 双本机真实例端到端验收** | 在 Tauri 桌面端接入 2 个真实本地 CLI（如 Claude + Codex 或同厂商两实例），跑通一份真实方案交付 | 全链路联调 | 通过下方 8 项 M1 验收用例，且自由对话、云端 Key、既有产物预览零回归 |

### M1 端到端验收用例清单

1. **项目真相注入**：先在右栏「真相」添加 2 条硬约束，发起计划后检查派发记录，确认执行者与复核者均收到了相同版本号的真相包。
2. **门禁 ① 拦停与编辑**：Planner 输出计划草案后不会自动执行；用户在确认卡增删验收项、调整执行/复核分工并点击「确认并启动」后才触发执行。
3. **自动复核与 1 次自动返工**：执行者产出缺依据初稿 v1 → 系统自动交给复核者 → 复核者输出 `NEEDS_REVISION` 阻断项 → 系统自动退回执行者产出 v2 → 自动复验 `PASS` 进入「待验收」，全程用户 0 次复制粘贴。
4. **非阻断建议不触发死循环**：复核者全部验收条 `PASS` 且仅附带 2 条文风建议时，直接进入「待验收」并在右栏展示建议。
5. **硬门禁 ② 分歧与超限升级**：模拟复核者输出 `ESCALATE_CONFLICT` 或第 2 次返工仍失败，左栏「待我处理」角标 +1，流内弹出决策卡；用户提交裁决并勾选写入真相后，真相层同步新增条目且任务自动恢复推进。
6. **硬门禁 ③ 证据验收、版本对比与提出修改**：右栏支持 `v1` vs `v2` Diff 对比与证据段落跳转；点击「提出修改」后旧评审自动标 `需复验`；再次通过后点击「验收通过」完成真相回写与本地导出。
7. **防误唤醒与真实停止**：执行者草稿正文包含 `@小陈` 不触发自由群聊路由；运行中点击停止先显示「已发送停止请求」，收到执行端回执后才变更为「已停止」。
8. **既有能力零回归**：自由对话、普通手动点名、云端 API Key 页签、定时任务、文件视图与原有 Git Diff 面板均保持正常工作。
