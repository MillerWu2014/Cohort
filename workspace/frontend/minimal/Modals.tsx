import { useI18n } from "./i18n";
import { ConnectAgents } from "./ConnectAgents";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  FolderOpen,
  Globe,
  Laptop,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Plus,
  Sun,
} from "lucide-react";
import {
  chooseDirectory,
  extractInviteLink,
  local,
  native,
  nativeAvailable,
  parseInvite,
  inviteRequest,
  type Project,
  type DeviceStatus,
} from "./api";
import type { CloudAgentConfig, WorkspaceAgent } from "../lib/types";
import type { Client, Run } from "./model";
import type { AgentsDrawerTab } from "./onboarding";
import { runtimeModeSummary, type RuntimeStatus } from "./runtime";
import { IconButton, Toggle, Modal } from "./components";
import {
  ACCENT_PRESETS,
  DARK_THEMES,
  FONT_SIZE_PRESETS,
  LIGHT_THEMES,
  resolveAppearance,
  systemPrefersDark,
  type AppearanceMode,
  type AppearanceSettings,
  type DarkThemeId,
  type LightThemeId,
  type ThemePreset,
} from "./themes";
export function ProjectModal({
  convert,
  project,
  device,
  busy,
  run,
  onClose,
  onSaved,
}: {
  convert: boolean;
  project?: Project;
  device: DeviceStatus | null;
  busy: boolean;
  run: Run;
  onClose: () => void;
  onSaved: (p: Project, enabled: string[]) => Promise<void>;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(
    convert ? (project?.name === "Project" ? "" : project?.name || "") : "",
  );
  const [directory, setDirectory] = useState("");
  const [enabled, setEnabled] = useState<string[]>(
    device?.agents.filter((a) => a.ready).map((a) => a.type) || [],
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const resolvedDirectory = nativeAvailable()
        ? await native<string>("resolve_directory", { path: directory })
        : directory;
      const p =
        convert && project
          ? await local<Project>(`/projects/${project.slug}`, "PATCH", {
              directory: resolvedDirectory,
              name,
            })
          : await local<Project>("/projects", "POST", {
              name,
              directory: resolvedDirectory,
            });
      await onSaved(p, enabled);
    });
  };
  return (
    <Modal
      title={convert ? t("将对话转为项目") : t("新建本地项目")}
      subtitle={
        convert
          ? t("保留当前会话及全部消息，绑定目录后继续工作。")
          : t("绑定本地工作目录，一步进入协作。")
      }
      onClose={onClose}
    >
      <form onSubmit={submit} className="form-content">
        <label>
          {" " + t("项目名称") + " "}
          <input
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("例如：Cohort")}
          />
        </label>
        <label>
          {" " + t("本地工作目录") + " "}
          <div className="directory-input">
            <input
              required
              value={directory}
              onChange={(e) => setDirectory(e.target.value)}
              placeholder="/Users/…/Workspace/project"
            />
            <button
              type="button"
              title={t("选择文件夹")}
              onClick={() =>
                void run(async () => {
                  const p = await chooseDirectory();
                  if (p) {
                    setDirectory(p);
                    if (!name) setName(p.split("/").pop() || "");
                  }
                })
              }
            >
              <FolderOpen size={16} />
            </button>
          </div>
          <small>{t("被授权的本机智能体将以该目录作为工作路径。")}</small>
        </label>
        <div className="field-heading">
          {" " + t("启用本机智能体")}{" "}
          <small>
            {device
              ? t("已检测到 {0} 个 CLI", {
                  "0": device.agents.filter((a) => a.installed).length,
                })
              : t("请在桌面应用中检测")}
          </small>
        </div>
        <p className="muted">
          {" " +
            t(
              "下方列出已安装的本机智能体。创建项目后，可在「项目配置」中安装、授权或接入更多类型。",
            ) +
            " "}
        </p>
        <div className="agent-checks">
          {device?.agents
            .filter((a) => a.installed)
            .map((a) => (
              <label key={a.type}>
                <input
                  type="checkbox"
                  checked={enabled.includes(a.type)}
                  onChange={(e) =>
                    setEnabled((s) =>
                      e.target.checked
                        ? [...s, a.type]
                        : s.filter((t) => t !== a.type),
                    )
                  }
                />
                {a.label}
                <small>{a.ready ? t("已授权") : t("待授权或配置")}</small>
              </label>
            ))}
        </div>
        <footer>
          <button type="button" className="secondary-button" onClick={onClose}>
            {" " + t("取消") + " "}
          </button>
          <button
            className="primary-button"
            disabled={busy || !name.trim() || !directory.trim()}
          >
            {busy && <Loader2 className="spin" size={14} />}
            {convert ? t("绑定目录并继续") : t("创建并进入工作台")}
            <ChevronRight size={15} />
          </button>
        </footer>
      </form>
    </Modal>
  );
}
function ProjectIdentity({
  project,
  busy,
  run,
  onSaved,
  onConvert,
}: {
  project?: Project;
  busy: boolean;
  run: Run;
  onSaved: (project: Project) => Promise<void>;
  onConvert: () => void;
}) {
  const { t } = useI18n();
  const remote = !!project?.endpoint;
  const [name, setName] = useState(project?.name || "");
  const [directory, setDirectory] = useState(project?.directory || "");
  useEffect(() => {
    setName(project?.name || "");
    setDirectory(project?.directory || "");
  }, [project?.slug, project?.endpoint, project?.name, project?.directory]);
  if (!project) return null;
  if (!project.directory && !remote)
    return (
      <div className="project-config">
        <p className="muted">{t("绑定目录后，智能体在该目录中工作。")}</p>
        <button type="button" className="secondary-button" onClick={onConvert}>
          <FolderOpen size={15} />
          {" " + t("转为项目") + " "}
        </button>
      </div>
    );
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (remote) return;
    void run(async () => {
      const resolvedDirectory = nativeAvailable()
        ? await native<string>("resolve_directory", { path: directory })
        : directory;
      const saved = await local<Project>(`/projects/${project.slug}`, "PATCH", {
        directory: resolvedDirectory,
        name: name.trim(),
      });
      await onSaved(saved);
    });
  };
  return (
    <form className="project-config" onSubmit={save}>
      {remote && (
        <p className="muted">
          {t("此项目在另一台电脑上，名称和目录只可查看。")}
        </p>
      )}
      <label>
        {" " + t("项目名称") + " "}
        <input
          required
          maxLength={80}
          value={remote ? project.name : name}
          disabled={remote}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        {" " + t("本地工作目录") + " "}
        <div className="directory-input">
          <input
            required
            value={remote ? project.directory : directory}
            disabled={remote}
            onChange={(e) => setDirectory(e.target.value)}
            placeholder="/Users/…/Workspace/project"
          />
          {!remote && (
            <button
              type="button"
              title={t("选择文件夹")}
              onClick={() =>
                void run(async () => {
                  const picked = await chooseDirectory();
                  if (picked) setDirectory(picked);
                })
              }
            >
              <FolderOpen size={16} />
            </button>
          )}
        </div>
        {!remote && (
          <small>{t("被授权的本机智能体将以该目录作为工作路径。")}</small>
        )}
      </label>
      {!remote && (
        <button
          className="primary-button"
          disabled={busy || !name.trim() || !directory.trim()}
        >
          {busy && <Loader2 size={14} className="spin" />}
          {" " + t("保存项目配置") + " "}
        </button>
      )}
    </form>
  );
}
export function AgentsDrawer({
  project,
  client,
  initialTab = "local",
  busy,
  run,
  onClose,
  onPair,
  onRefresh,
  onSaved,
  onConvert,
}: {
  project?: Project;
  client: Client | null;
  initialTab?: AgentsDrawerTab;
  busy: boolean;
  run: Run;
  onClose: () => void;
  onPair: () => void;
  onRefresh: () => Promise<void>;
  onSaved: (project: Project) => Promise<void>;
  onConvert: () => void;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<AgentsDrawerTab>(initialTab),
    [cloud, setCloud] = useState<CloudAgentConfig[]>([]);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [provider, setProvider] = useState("openai"),
    [model, setModel] = useState(""),
    [key, setKey] = useState(""),
    [base, setBase] = useState("");
  const refresh = useCallback(async () => {
    if (client) setCloud(await client.listCloudAgents());
  }, [client]);
  useEffect(() => {
    void run(refresh);
  }, [refresh]);
  const isProject = !!project?.directory || !!project?.endpoint;
  return (
    <Modal
      title={isProject ? t("项目配置") : t("管理智能体")}
      subtitle={
        isProject
          ? t("查看并修改名称、工作目录和已接入的智能体。")
          : t("接入本机 CLI 智能体或配置云端 API Key，立即可开始对话。")
      }
      drawer
      onClose={onClose}
    >
      <ProjectIdentity
        project={project}
        busy={busy}
        run={run}
        onSaved={onSaved}
        onConvert={onConvert}
      />
      <div className="drawer-tabs">
        <button
          className={tab === "local" ? "active" : ""}
          onClick={() => setTab("local")}
        >
          <Laptop size={16} />
          {" " + t("本机智能体") + " "}
        </button>
        <button
          className={tab === "cloud" ? "active" : ""}
          onClick={() => setTab("cloud")}
        >
          <Globe size={16} />
          {" " + t("云端 API Key") + " "}
        </button>
      </div>
      <div className="drawer-content">
        {tab === "local" ? (
          <>
            <ConnectAgents
              project={project}
              client={client}
              onRefresh={onRefresh}
            />
            <div className="pair-prompt">
              <Laptop size={20} />
              <div>
                <strong>{t("接入其他电脑的执行能力")}</strong>
                <p>{t("远程设备配对与加入会话分别授权。")}</p>
              </div>
              <button
                className="subtle-button"
                disabled={!!project?.endpoint}
                onClick={onPair}
              >
                {" " + t("配对设备") + " "}
                <ChevronRight size={14} />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="field-heading">
              {" " + t("已配置云端模型")}
              <small>
                {cloud.length}
                {" " + t("个")}
              </small>
            </div>
            {cloud.map((a) => (
              <div className="agent-row" key={a.agentName}>
                <div className="agent-icon">
                  <Globe size={21} />
                </div>
                <div>
                  <h3>{a.model}</h3>
                  <small>
                    @{a.agentName} · {a.apiKeyMasked}
                  </small>
                </div>
                <Toggle
                  label={t("启用 {0}", { "0": a.agentName })}
                  checked={a.status === "active"}
                  disabled={busy}
                  onChange={(enabled) =>
                    void run(async () => {
                      await client!.updateCloudAgent(a.agentName, {
                        status: enabled ? "active" : "paused",
                      });
                      await refresh();
                    })
                  }
                />
              </div>
            ))}
            <form
              className="cloud-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!client) return;
                void run(async () => {
                  const agentName = model
                    .replace(/[^a-zA-Z0-9_-]/g, "-")
                    .slice(0, 48);
                  const probe = await client.modelProbe({
                    provider: base
                      ? provider === "anthropic"
                        ? "custom-anthropic"
                        : "custom"
                      : provider,
                    model,
                    apiKey: key,
                    baseUrl: base || undefined,
                  });
                  if (!probe.ok)
                    throw new Error(
                      probe.error ||
                        t("模型验证失败，请检查 API Key、模型 ID 和地址"),
                    );
                  await client.addCloudAgent({
                    agentName,
                    provider: base
                      ? provider === "anthropic"
                        ? "custom-anthropic"
                        : "custom"
                      : provider,
                    model,
                    apiKey: key,
                    baseUrl: base || undefined,
                  });
                  setKey("");
                  setModel("");
                  await refresh();
                });
              }}
            >
              <h3>{t("接入新云端模型")}</h3>
              <label>
                {" " + t("提供商") + " "}
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                >
                  <option value="openai">{t("OpenAI 兼容")}</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="google">Google Gemini</option>
                </select>
              </label>
              <label>
                {" " + t("模型 ID") + " "}
                <input
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={t("例如 gpt-4o")}
                />
              </label>
              <label>
                API Key
                <input
                  required
                  type="password"
                  autoComplete="off"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={t("输入模型提供商的 API Key")}
                />
              </label>
              <label>
                {" " + t("API 地址（可选）") + " "}
                <input
                  type="url"
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                  placeholder="https://api.example.com/v1"
                />
              </label>
              <button className="primary-button" disabled={!client || busy}>
                <Plus size={15} />
                {" " + t("验证并添加到当前项目") + " "}
              </button>
              <small>
                {t("由本地 FastAPI 代理请求，密钥不会写入浏览器存储。")}
              </small>
            </form>
          </>
        )}
      </div>
    </Modal>
  );
}
export function SettingsModal({
  project,
  client,
  apiOnline,
  device,
  runtime,
  appearance,
  setAppearance,
  displayName,
  setDisplayName,
  busy,
  run,
  onClose,
  onJoin,
  notice,
  onConnector,
}: {
  project?: Project;
  client: Client | null;
  apiOnline: boolean;
  device: DeviceStatus | null;
  runtime?: RuntimeStatus | null;
  appearance: AppearanceSettings;
  setAppearance: (next: AppearanceSettings) => void;
  displayName: string;
  setDisplayName: (value: string) => void;
  busy: boolean;
  run: Run;
  onClose: () => void;
  onJoin?: () => void;
  notice: (s: string) => void;
  onConnector: (s: boolean) => Promise<void>;
}) {
  const { t, language, setLanguage } = useI18n();
  const [invite, setInvite] = useState(""),
    [autostart, setAutostart] = useState(false),
    [tray, setTray] = useState(false),
    [prefersDark, setPrefersDark] = useState(() => systemPrefersDark());
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function")
      return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setPrefersDark(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  const resolvedAppearance = resolveAppearance(appearance, prefersDark);
  const renderThemeCards = (
    presets: readonly ThemePreset[],
    selectedId: string,
    onSelect: (id: ThemePreset["id"]) => void,
  ) => (
    <div className="theme-swatch-grid">
      {presets.map((preset) => {
        const active = preset.id === selectedId;
        const { paper, rail, surface, line, ink, accent } = preset.preview;
        return (
          <button
            key={preset.id}
            type="button"
            className={active ? "theme-swatch-card active" : "theme-swatch-card"}
            aria-pressed={active}
            onClick={() => onSelect(preset.id)}
          >
            <span
              className="theme-mini-ui"
              style={{ background: paper, borderColor: line }}
              aria-hidden="true"
            >
              <span
                className="theme-mini-rail"
                style={{ background: rail, borderColor: line }}
              >
                <span className="theme-mini-bar" style={{ background: ink }} />
                <span
                  className="theme-mini-bar short"
                  style={{ background: ink }}
                />
                <span
                  className="theme-mini-bar"
                  style={{ background: surface, opacity: 1 }}
                />
              </span>
              <span className="theme-mini-canvas">
                <span className="theme-mini-bar" style={{ background: ink }} />
                <span
                  className="theme-mini-bar short"
                  style={{ background: ink }}
                />
                <span
                  className="theme-mini-pill"
                  style={{ background: accent }}
                />
              </span>
            </span>
            <span className="theme-swatch-meta">
              <span className="theme-swatch-text">
                <strong>{t(preset.label)}</strong>
                <small>{t(preset.description)}</small>
              </span>
              {active && (
                <span className="theme-swatch-check" aria-hidden="true">
                  <Check size={10} />
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
  useEffect(() => {
    if (nativeAvailable())
      void run(async () => {
        const { isEnabled } = await import("@tauri-apps/plugin-autostart");
        setAutostart(await isEnabled());
        const settings = await native<{
          minimizeToTray: boolean;
        }>("preferences");
        setTray(settings.minimizeToTray);
      });
  }, []);
  return (
    <Modal title={t("应用设置")} onClose={onClose}>
      <div className="settings-content">
        <section>
          <div className="field-heading">
            {" " + t("邀请加入当前项目会话") + " "}
            <div className="settings-invite-actions">
              {onJoin && (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={onJoin}
                >
                  <Link2 size={14} />
                  {" " + t("加入他人项目") + " "}
                </button>
              )}
              <button
                type="button"
                className="secondary-button"
                disabled={
                  !client || busy || !project?.directory || !!project?.endpoint
                }
                onClick={() =>
                  void run(async () => {
                    const result = await client!.createInvite("member");
                    setInvite(result.url);
                  })
                }
              >
                <Plus size={14} />
                {" " + t("生成邀请码") + " "}
              </button>
            </div>
          </div>
          <p className="muted">
            {" " + t("同局域网设备可加入项目会话，智能体仍在主机运行。") + " "}
          </p>
          {invite && (
            <div className="invite-code">
              <code>{invite}</code>
              <IconButton
                title={t("复制邀请")}
                onClick={() =>
                  void run(async () => {
                    await navigator.clipboard.writeText(invite);
                    notice(t("邀请已复制"));
                  })
                }
              >
                <Copy />
              </IconButton>
            </div>
          )}
        </section>
        <section>
          <h3>{t("本机连接器与服务")}</h3>
          <div className="setting-row">
            <div>
              <strong>{t("本地 API")}</strong>
              <small>
                {runtimeModeSummary(runtime || null) === "bundled"
                  ? t("127.0.0.1:18766 · 已使用应用内置运行环境")
                  : t("127.0.0.1:18766 · 项目与消息服务")}
              </small>
            </div>
            <span className={`state-label ${apiOnline ? "success" : ""}`}>
              {apiOnline ? t("可用") : t("未连接")}
            </span>
          </div>
          <div className="setting-row">
            <div>
              <strong>{t("运行本机智能体")}</strong>
              <small>
                {runtime && !runtime.node
                  ? t("需先就绪 Node.js 18 或更新版本")
                  : !apiOnline
                    ? t("需先连接本地 API")
                    : t("Agent Connector · 独立检测守护进程状态")}
              </small>
            </div>
            <Toggle
              label={t("运行本机连接器")}
              checked={!!device?.running}
              disabled={
                !nativeAvailable() ||
                busy ||
                (!!runtime && !runtime.node) ||
                (!apiOnline && !device?.running)
              }
              onChange={(v) => void run(() => onConnector(v))}
            />
          </div>
        </section>
        <section>
          <h3>{t("界面与系统偏好")}</h3>
          <div className="setting-row">
            <div>
              <strong>{t("我的名字")}</strong>
              <small>{t("显示在你发出的消息上")}</small>
            </div>
            <input
              aria-label={t("我的名字")}
              value={displayName}
              placeholder={t("我")}
              maxLength={32}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
          <div className="setting-row">
            <strong>{t("界面语言")}</strong>
            <select
              aria-label={t("界面语言")}
              value={language}
              onChange={(e) => setLanguage(e.target.value as "en" | "zh-CN")}
            >
              <option value="en">English</option>
              <option value="zh-CN">简体中文</option>
            </select>
          </div>
          <div className="appearance-panel">
            <div className="appearance-row">
              <div className="appearance-row-label">
                <strong>{t("界面主题")}</strong>
                <small>{t("自动同步至所有项目视图")}</small>
              </div>
              <div
                className="appearance-segmented"
                role="group"
                aria-label={t("界面主题")}
              >
                {(
                  [
                    { id: "light", label: "浅色", icon: <Sun size={12} /> },
                    { id: "dark", label: "深色", icon: <Moon size={12} /> },
                    {
                      id: "system",
                      label: "跟随系统",
                      icon: <Monitor size={12} />,
                    },
                  ] as { id: AppearanceMode; label: string; icon: ReactNode }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={appearance.mode === item.id ? "active" : ""}
                    aria-pressed={appearance.mode === item.id}
                    onClick={() =>
                      setAppearance({ ...appearance, mode: item.id })
                    }
                  >
                    {item.icon}
                    <span>{t(item.label)}</span>
                  </button>
                ))}
              </div>
            </div>

            {appearance.mode === "light" && (
              <div className="appearance-group">
                <div className="appearance-group-head">
                  <strong>{t("浅色主题风格")}</strong>
                  <span>{t("点击色卡实时切换")}</span>
                </div>
                {renderThemeCards(LIGHT_THEMES, appearance.lightPreset, (id) =>
                  setAppearance({
                    ...appearance,
                    lightPreset: id as LightThemeId,
                  }),
                )}
              </div>
            )}

            {appearance.mode === "dark" && (
              <div className="appearance-group">
                <div className="appearance-group-head">
                  <strong>{t("深色主题风格")}</strong>
                  <span>{t("点击色卡实时切换")}</span>
                </div>
                {renderThemeCards(DARK_THEMES, appearance.darkPreset, (id) =>
                  setAppearance({
                    ...appearance,
                    darkPreset: id as DarkThemeId,
                  }),
                )}
              </div>
            )}

            {appearance.mode === "system" && (
              <>
                <div className="appearance-group">
                  <div className="appearance-group-head">
                    <strong>{t("日间主题（浅色）")}</strong>
                    {resolvedAppearance.tone === "light" && (
                      <span className="appearance-live-badge">
                        {t("生效中")}
                      </span>
                    )}
                  </div>
                  {renderThemeCards(
                    LIGHT_THEMES,
                    appearance.lightPreset,
                    (id) =>
                      setAppearance({
                        ...appearance,
                        lightPreset: id as LightThemeId,
                      }),
                  )}
                </div>
                <div className="appearance-group">
                  <div className="appearance-group-head">
                    <strong>{t("夜间主题（深色）")}</strong>
                    {resolvedAppearance.tone === "dark" && (
                      <span className="appearance-live-badge">
                        {t("生效中")}
                      </span>
                    )}
                  </div>
                  {renderThemeCards(DARK_THEMES, appearance.darkPreset, (id) =>
                    setAppearance({
                      ...appearance,
                      darkPreset: id as DarkThemeId,
                    }),
                  )}
                </div>
              </>
            )}

            <div className="appearance-row">
              <div className="appearance-row-label">
                <strong>{t("强调色")}</strong>
                <small>{t("调整按钮与 @ 点名高亮色")}</small>
              </div>
              <div
                className="accent-swatch-row"
                role="group"
                aria-label={t("强调色")}
              >
                {ACCENT_PRESETS.map((item) => {
                  const active = appearance.accent === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        item.swatch
                          ? active
                            ? "accent-swatch active"
                            : "accent-swatch"
                          : active
                            ? "accent-swatch accent-swatch-auto active"
                            : "accent-swatch accent-swatch-auto"
                      }
                      style={
                        item.swatch ? { background: item.swatch } : undefined
                      }
                      title={t(item.label)}
                      aria-label={t(item.label)}
                      aria-pressed={active}
                      onClick={() =>
                        setAppearance({ ...appearance, accent: item.id })
                      }
                    >
                      {active && <Check size={11} />}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="appearance-row">
              <div className="appearance-row-label">
                <strong>{t("正文字号")}</strong>
                <small>{t("调整消息阅读与输入框字号")}</small>
              </div>
              <div
                className="appearance-segmented"
                role="group"
                aria-label={t("正文字号")}
              >
                {FONT_SIZE_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={appearance.fontSize === item.id ? "active" : ""}
                    aria-pressed={appearance.fontSize === item.id}
                    onClick={() =>
                      setAppearance({ ...appearance, fontSize: item.id })
                    }
                  >
                    <span>
                      {t(item.label)} {item.px}px
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="setting-row">
            <strong>{t("开机时启动 Cohort V2")}</strong>
            <Toggle
              label={t("开机自启")}
              checked={autostart}
              disabled={!nativeAvailable() || busy}
              onChange={(v) =>
                void run(async () => {
                  const api = await import("@tauri-apps/plugin-autostart");
                  await (v ? api.enable() : api.disable());
                  setAutostart(v);
                })
              }
            />
          </div>
          <div className="setting-row">
            <strong>{t("关闭窗口时最小化到系统托盘")}</strong>
            <Toggle
              label={t("关闭时最小化到托盘")}
              checked={tray}
              disabled={!nativeAvailable() || busy}
              onChange={(v) =>
                void run(async () => {
                  await native("set_preferences", { minimizeToTray: v });
                  setTray(v);
                })
              }
            />
          </div>
        </section>
        <footer>
          <small>{t("更改自动保存")}</small>
          <button className="primary-button" onClick={onClose}>
            {" " + t("完成") + " "}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export function PairModal({
  client,
  busy,
  run,
  onClose,
}: {
  client: Client | null;
  busy: boolean;
  run: Run;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  return (
    <Modal
      title={t("配对远程算力设备")}
      subtitle={t("将另一台电脑上的 CLI 接入当前项目执行任务。")}
      onClose={onClose}
    >
      <div className="form-content">
        <p className="muted">
          {" " +
            t(
              "此流程授予设备执行能力，独立于项目会话邀请。请只配对你信任的电脑。",
            ) +
            " "}
        </p>
        <button
          className="primary-button"
          disabled={!client || busy}
          onClick={() =>
            void run(async () => {
              const result = await local<{
                code: string;
              }>("/pair", "POST", {
                slug: client!.currentWorkspaceId(),
              });
              setCode(result.code);
            })
          }
        >
          <Plus size={15} />
          {" " + t("生成设备配对码") + " "}
        </button>
        {code && (
          <>
            <div className="pair-code">{code}</div>
            <p className="muted">
              {" " +
                t(
                  "在远程电脑上使用 Agent Connector，指定本机局域网 API 地址后输入配对码。",
                ) +
                " "}
            </p>
            <code className="pair-command">
              agent-connector device connect {code}
              {" " + t("--endpoint http://主机局域网IP:18766") + " "}
            </code>
          </>
        )}
        <footer>
          <button className="secondary-button" onClick={onClose}>
            {" " + t("完成") + " "}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
const ROUTINE_HOURS = Array.from({ length: 24 }, (_, i) => i);
const ROUTINE_MINUTES = Array.from({ length: 60 }, (_, i) => i);
const ROUTINE_TIME_PRESETS: ReadonlyArray<[number, number]> = [
  [9, 0],
  [12, 0],
  [18, 0],
  [21, 0],
];

export function RoutineModal({
  client,
  agents,
  session,
  busy,
  run,
  onClose,
  onSaved,
}: {
  client: Client;
  agents: WorkspaceAgent[];
  session: string;
  busy: boolean;
  run: Run;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(""),
    [message, setMessage] = useState(""),
    [scheduleHour, setScheduleHour] = useState(9),
    [scheduleMinute, setScheduleMinute] = useState(0),
    [source, setSource] = useState(agents[0]?.agentName || "");
  return (
    <Modal
      title={t("新建定时任务")}
      subtitle={t("按本机时区运行，并在新会话中保留结果。")}
      onClose={onClose}
    >
      <form
        className="form-content"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await client.createRoutine({
              name,
              message,
              source: `openagents:${source}`,
              source_channel: session || undefined,
              hour: scheduleHour,
              minute: scheduleMinute,
            });
            onSaved();
          });
        }}
      >
        <label>
          {" " + t("任务名称") + " "}
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("例如：每日代码质量巡检")}
          />
        </label>
        <label>
          {" " + t("执行智能体") + " "}
          <select
            required
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="" disabled>
              {" " + t("选择智能体") + " "}
            </option>
            {agents.map((a) => (
              <option key={a.agentName} value={a.agentName}>
                {a.displayName || a.agentName}
              </option>
            ))}
          </select>
        </label>
        <label>
          {" " + t("任务指令") + " "}
          <textarea
            required
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t("@智能体 检查项目并汇报结果…")}
          />
        </label>
        <div className="form-field">
          <span className="form-field-label">{t("每天运行时间")}</span>
          <div className="routine-time-row">
            <div className="routine-time-selects">
              <select
                aria-label={t("小时")}
                value={scheduleHour}
                onChange={(e) => setScheduleHour(Number(e.target.value))}
              >
                {ROUTINE_HOURS.map((h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, "0")}
                  </option>
                ))}
              </select>
              <span className="routine-time-sep" aria-hidden="true">
                :
              </span>
              <select
                aria-label={t("分钟")}
                value={scheduleMinute}
                onChange={(e) => setScheduleMinute(Number(e.target.value))}
              >
                {ROUTINE_MINUTES.map((m) => (
                  <option key={m} value={m}>
                    {String(m).padStart(2, "0")}
                  </option>
                ))}
              </select>
            </div>
            <div
              className="routine-time-presets"
              role="group"
              aria-label={t("常用时间")}
            >
              {ROUTINE_TIME_PRESETS.map(([h, m]) => {
                const active = scheduleHour === h && scheduleMinute === m;
                const label = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
                return (
                  <button
                    key={label}
                    type="button"
                    className={`routine-time-chip${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => {
                      setScheduleHour(h);
                      setScheduleMinute(m);
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <footer>
          <button type="button" className="secondary-button" onClick={onClose}>
            {" " + t("取消") + " "}
          </button>
          <button className="primary-button" disabled={busy || !source}>
            {" " + t("创建任务") + " "}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
export function JoinModal({
  initialUrl,
  busy,
  run,
  onClose,
  onJoined,
}: {
  initialUrl: string;
  busy: boolean;
  run: Run;
  onClose: () => void;
  onJoined: (p: Project) => Promise<void>;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState(initialUrl),
    [name, setName] = useState(""),
    [autoDetected, setAutoDetected] = useState(false),
    [info, setInfo] = useState<{
      workspaceName: string;
      role: string;
      status: string;
    } | null>(null);
  const inspectLink = useCallback(async (raw: string, fromClipboard: boolean, isActive: () => boolean) => {
    const link = extractInviteLink(raw);
    if (!link) return;
    if (fromClipboard) {
      setUrl(link);
      setAutoDetected(true);
    }
    try {
      const invite = parseInvite(link);
      const data = await inviteRequest<{
        workspaceName: string;
        role: string;
        status: string;
      }>(invite.endpoint, invite.code);
      if (isActive()) setInfo(data);
    } catch {
      // Keep the link filled so the user can retry or inspect any error explicitly.
    }
  }, []);
  useEffect(() => {
    let active = true;
    const isActive = () => active;
    if (initialUrl.trim()) {
      void inspectLink(initialUrl, false, isActive);
    } else if (nativeAvailable()) {
      // Use Tauri native clipboard read instead of navigator.clipboard.readText()
      // so macOS WKWebView never intercepts the modal with a floating "Paste" popover.
      void native<string>("read_clipboard_text")
        .then((text) => {
          if (active && text) void inspectLink(text, true, isActive);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [initialUrl, inspectLink]);
  return (
    <Modal
      title={t("加入局域网项目会话")}
      subtitle={t("加入后可参与对话，执行仍由主机上的智能体完成。")}
      onClose={onClose}
    >
      <form
        className="form-content"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const invite = parseInvite(extractInviteLink(url) || url);
            const result = await inviteRequest<{
              slug: string;
              workspaceName: string;
              memberToken: string;
            }>(invite.endpoint, invite.code, name.trim());
            const identity = await fetch(
              `${invite.endpoint}/v1/workspaces/${result.slug}/me`,
              { headers: { Authorization: `Bearer ${result.memberToken}` } },
            );
            const me = await identity.json();
            if (!identity.ok) throw new Error(t("无法验证会话成员身份"));
            await onJoined({
              slug: result.slug,
              name: result.workspaceName,
              token: "",
              directory: t("远程主机目录"),
              endpoint: invite.endpoint,
              bearer: result.memberToken,
              memberEmail: me.data.email,
            });
          });
        }}
      >
        <label>
          {" " + t("项目邀请链接") + " "}
          <input
            required
            autoFocus={!initialUrl}
            value={url}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData("text/plain") || "";
              const link = extractInviteLink(pasted);
              if (link) {
                e.preventDefault();
                setUrl(link);
                setAutoDetected(false);
                setInfo(null);
                void inspectLink(link, false, () => true);
              }
            }}
            onChange={(e) => {
              setUrl(e.target.value);
              setAutoDetected(false);
              setInfo(null);
            }}
            placeholder="cohort-v2://join?host=…"
          />
          {autoDetected && (
            <small>{t("已从剪贴板自动识别邀请链接")}</small>
          )}
        </label>
        <button
          type="button"
          className="secondary-button"
          disabled={busy || !url.trim()}
          onClick={() =>
            void run(async () => {
              const invite = parseInvite(extractInviteLink(url) || url);
              setInfo(await inviteRequest(invite.endpoint, invite.code));
            })
          }
        >
          {" " + t("查看邀请") + " "}
        </button>
        {info && (
          <>
            <div className="invite-code">
              <strong>{info.workspaceName}</strong>
              <small>
                {info.role} · {info.status}
              </small>
            </div>
            <label>
              {" " + t("你的显示名称") + " "}
              <input
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("在会话中显示的名字")}
              />
            </label>
            <p className="muted">
              {" " +
                t("此次操作仅加入会话。远程设备执行能力需要另行配对授权。") +
                " "}
            </p>
          </>
        )}
        <footer>
          <button type="button" className="secondary-button" onClick={onClose}>
            {" " + t("取消") + " "}
          </button>
          <button
            className="primary-button"
            disabled={!info || !name.trim() || busy}
          >
            {" " + t("加入会话") + " "}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
