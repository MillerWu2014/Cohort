import { useEffect, useState, useRef } from "react";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Puzzle,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { openExternalUrl } from "./api";
import { useI18n } from "./i18n";
import { Markdown } from "./Markdown";
import { SKILL_CATEGORIES } from "./skill-catalog";
import {
  compatibleSkillAgent,
  customSkillToHubSkill,
  isGitHubUrl,
  mergeSkillCatalog,
  skillExternalUrl,
  skillInstallState,
  type HubSkill,
} from "./skills";
import type { WorkspaceAgent, WorkspaceCustomSkill } from "../lib/types";
import type { Client, Preview } from "./model";
import { Empty } from "./components";

export function SkillsHub({
  client,
  skills,
  preview,
}: {
  client: Client;
  skills: WorkspaceCustomSkill[];
  preview: (value: Preview) => void;
}) {
  const { t, language } = useI18n();
  const generation = useRef(0);
  const [tab, setTab] = useState<"catalog" | "project">("catalog");
  const [catalog, setCatalog] = useState(() => mergeSkillCatalog([]));
  const [agents, setAgents] = useState<WorkspaceAgent[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [selected, setSelected] = useState<HubSkill | null>(null);
  const [localDoc, setLocalDoc] = useState<string | null>(null);
  const [localDocLoading, setLocalDocLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    let active = true;
    generation.current++;
    setLoading(true);
    setPending(null);
    setSelected(null);
    setError("");
    setNotice("");
    setCatalog(mergeSkillCatalog([]));
    setAgents([]);
    void Promise.allSettled([
      client.getRegistrySkills(),
      client.listAgents(),
    ]).then(([library, members]) => {
      if (!active) return;
      setFallback(library.status !== "fulfilled");
      if (library.status === "fulfilled")
        setCatalog(mergeSkillCatalog(library.value));
      if (members.status === "fulfilled") setAgents(members.value);
      else setError(t("无法读取智能体列表，请刷新后重试。"));
      setLoading(false);
    });
    const timer = setInterval(() => {
      void client
        .listAgents()
        .then((rows) => {
          if (active) setAgents(rows);
        })
        .catch(() => {});
    }, 5000);
    return () => {
      active = false;
      generation.current++;
      clearInterval(timer);
    };
  }, [client]);

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  useEffect(() => {
    setLocalDoc(null);
    setLocalDocLoading(false);
    if (
      !selected?.isProjectSkill ||
      !selected.localFileId ||
      selected.packageType === "zip"
    ) {
      return;
    }
    let active = true;
    setLocalDocLoading(true);
    void client
      .fetchFile(selected.localFileId)
      .then(async (response) => {
        if (!response.ok) throw new Error(t("无法读取技能文件"));
        const text = await response.text();
        if (active) setLocalDoc(text);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLocalDocLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client, selected?.id, selected?.isProjectSkill, selected?.localFileId, selected?.packageType]);

  const openDetail = (skill: HubSkill) => {
    setSelected(skill);
    setError("");
    setNotice("");
    document
      .querySelector(".workspace-page")
      ?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openThirdParty = async (url: string) => {
    setError("");
    try {
      await openExternalUrl(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const action = async (
    agent: WorkspaceAgent,
    skill: HubSkill,
    remove: boolean,
  ) => {
    const current = generation.current;
    setPending(agent.agentName);
    setError("");
    setNotice("");
    try {
      if (remove) await client.uninstallSkill(agent.agentName, skill.installId);
      else
        await client.installSkill(
          agent.agentName,
          skill.installId,
          skill.versionId,
        );
      const rows = await client.listAgents();
      if (current !== generation.current) return;
      setAgents(rows);
      setNotice(
        remove
          ? t("已发送移除请求，等待智能体确认。")
          : t("已发送安装请求，等待智能体确认。"),
      );
    } catch (e) {
      if (current === generation.current)
        setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current === generation.current) setPending(null);
    }
  };

  const description = (skill: HubSkill) =>
    language === "zh-CN"
      ? skill.descriptionZh || skill.description
      : skill.description;

  const rows = catalog.filter(
    (row) =>
      (category === "all" || row.category === category) &&
      [row.name, row.description, row.descriptionZh, row.author, ...row.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const categories = [...new Set(catalog.map((row) => row.category))];
  const states = {
    available: "安装技能",
    installing: "安装中",
    installed: "已安装",
    failed: "安装失败",
  };
  const categoryTitle = (key: string) => t(SKILL_CATEGORIES[key] || key);

  if (selected) {
    const externalUrl = skillExternalUrl(selected);
    const githubExternal = isGitHubUrl(externalUrl);
    const compatibleOnlineAgents = agents.filter(
      (a) => a.status === "online" && compatibleSkillAgent(a, selected),
    );
    const sourceLabel = selected.sourceRepo
      ? selected.sourcePath
        ? `${selected.sourceRepo}/${selected.sourcePath}`
        : selected.sourceRepo
      : "";
    return (
      <div className="skill-hub skill-detail">
        <div className="skill-detail-bar">
          <button
            type="button"
            className="subtle-button"
            onClick={() => {
              setSelected(null);
              setError("");
              setNotice("");
            }}
          >
            <ArrowLeft size={14} />
            <span>{t("返回技能列表")}</span>
          </button>
          <div className="skill-detail-bar-actions">
            {externalUrl && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => void openThirdParty(externalUrl)}
              >
                <ExternalLink size={14} />
                <span>
                  {githubExternal ? t("在 GitHub 查看") : t("查看外部页面")}
                </span>
              </button>
            )}
            <button
              type="button"
              className="subtle-button"
              onClick={() => {
                void client
                  .listAgents()
                  .then(setAgents)
                  .catch((e) => setError(String(e)));
              }}
            >
              <RefreshCw size={14} />
              <span>{t("刷新状态")}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="connect-error" role="alert">
            {t(error)}
          </div>
        )}
        {notice && (
          <div className="connect-feedback" role="status">
            {t(notice)}
          </div>
        )}

        <header className="skill-detail-hero">
          <div className="skill-icon skill-detail-icon">
            <Puzzle size={22} />
          </div>
          <div className="skill-detail-heading">
            <div className="skill-detail-title-row">
              <h2>{selected.name}</h2>
              <span className="context-badge">
                {selected.isProjectSkill
                  ? t("本地技能")
                  : categoryTitle(selected.category)}
              </span>
              {selected.version && (
                <span className="context-badge">v{selected.version}</span>
              )}
            </div>
            {(selected.author || sourceLabel) && (
              <p className="muted skill-detail-subline">
                {[selected.author, sourceLabel].filter(Boolean).join(" · ")}
              </p>
            )}
            {selected.tags.length > 0 && (
              <div className="catalog-tags">
                {selected.tags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            )}
          </div>
        </header>

        <div className="skill-detail-grid">
          <section className="skill-detail-main">
            <div className="skill-detail-card">
              <h3>{t("技能简介")}</h3>
              <p className="skill-detail-desc">
                {description(selected) || t("暂无简介")}
              </p>
              <dl className="skill-meta-list">
                {selected.author && (
                  <div>
                    <dt>{t("作者")}</dt>
                    <dd>{selected.author}</dd>
                  </div>
                )}
                {sourceLabel && (
                  <div>
                    <dt>{t("来源")}</dt>
                    <dd>
                      <code>{sourceLabel}</code>
                    </dd>
                  </div>
                )}
                {selected.version && (
                  <div>
                    <dt>{t("版本")}</dt>
                    <dd>v{selected.version}</dd>
                  </div>
                )}
                {selected.license && (
                  <div>
                    <dt>{t("协议")}</dt>
                    <dd>{selected.license}</dd>
                  </div>
                )}
                {selected.localFilename && (
                  <div>
                    <dt>{t("文件")}</dt>
                    <dd>
                      <code>{selected.localFilename}</code>
                    </dd>
                  </div>
                )}
                <div>
                  <dt>{t("适用范围")}</dt>
                  <dd>
                    {selected.mirrored
                      ? t("兼容 Claude Code、Codex、Cursor")
                      : t("通用技能目录")}
                  </dd>
                </div>
              </dl>
              {externalUrl && (
                <div className="skill-detail-external">
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => void openThirdParty(externalUrl)}
                  >
                    <ExternalLink size={14} />
                    <span>
                      {githubExternal
                        ? t("在 GitHub 查看完整规范")
                        : t("打开外部详情页")}
                    </span>
                  </button>
                </div>
              )}
            </div>

            {selected.isProjectSkill && (
              <div className="skill-detail-card">
                <div className="field-heading">
                  <h3>{t("技能规范")}</h3>
                  {localDoc !== null && (
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() =>
                        preview({
                          name: selected.name,
                          text: localDoc,
                          source: t("项目技能"),
                        })
                      }
                    >
                      <FileText size={14} />
                      <span>{t("在侧边栏预览")}</span>
                    </button>
                  )}
                </div>
                {selected.packageType === "zip" ? (
                  <p className="muted">
                    {t("ZIP 技能包请安装到智能体后使用。")}
                  </p>
                ) : localDocLoading ? (
                  <p className="muted">
                    <Loader2 size={14} className="spin" /> {t("正在读取…")}
                  </p>
                ) : localDoc !== null ? (
                  <div className="skill-detail-markdown">
                    <Markdown content={localDoc || t("此文件为空")} />
                  </div>
                ) : null}
              </div>
            )}
          </section>

          <aside className="skill-detail-side">
            <div className="skill-detail-card">
              <h3>{t("安装到智能体")}</h3>
              <p className="muted skill-detail-hint">
                {t("由在线智能体安装技能，安装结果以智能体回报为准。")}
              </p>
              {!compatibleOnlineAgents.length ? (
                <p className="muted">
                  {t(
                    "暂无可安装此技能的在线智能体，请先连接智能体并启动 Connector。",
                  )}
                </p>
              ) : (
                compatibleOnlineAgents.map((agent) => {
                  const state = skillInstallState(agent, selected);
                  const installed = state === "installed";
                  return (
                    <div className="setting-row" key={agent.agentName}>
                      <div>
                        <strong>{agent.displayName || agent.agentName}</strong>
                        <small>{t(states[state])}</small>
                      </div>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={!!pending || state === "installing"}
                        onClick={() => void action(agent, selected, installed)}
                      >
                        {pending === agent.agentName ||
                        state === "installing" ? (
                          <Loader2 size={14} className="spin" />
                        ) : installed ? (
                          <Trash2 size={14} />
                        ) : (
                          <Download size={14} />
                        )}{" "}
                        {t(
                          installed
                            ? "移除技能"
                            : state === "failed"
                              ? "重试安装"
                              : states[state],
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="skill-hub">
      <div
        className="connect-filters"
        role="tablist"
        aria-label={t("技能来源")}
      >
        <button
          role="tab"
          aria-selected={tab === "catalog"}
          className={tab === "catalog" ? "active" : ""}
          onClick={() => {
            setTab("catalog");
            setSelected(null);
          }}
        >
          {t("技能目录")} · {catalog.length}
        </button>
        <button
          role="tab"
          aria-selected={tab === "project"}
          className={tab === "project" ? "active" : ""}
          onClick={() => {
            setTab("project");
            setSelected(null);
          }}
        >
          {t("项目技能")} · {skills.length}
        </button>
      </div>
      {error && (
        <div className="connect-error" role="alert">
          {t(error)}
        </div>
      )}
      {notice && (
        <div className="connect-feedback" role="status">
          {t(notice)}
        </div>
      )}
      {tab === "catalog" && (
        <>
          <div className="skill-hub-filters">
            <label className="search-field">
              <Search size={16} />
              <input
                aria-label={t("搜索技能")}
                placeholder={t("搜索技能、用途或作者…")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select
              aria-label={t("技能分类")}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="all">{t("全部分类")}</option>
              {categories.map((key) => (
                <option value={key} key={key}>
                  {categoryTitle(key)}
                </option>
              ))}
            </select>
          </div>
          {loading && (
            <p className="muted">
              <Loader2 size={14} className="spin" /> {t("正在读取技能库…")}
            </p>
          )}
          {fallback && (
            <p className="muted">
              {t("技能库暂不可用，正在显示旧版内置目录。")}
            </p>
          )}
          <div className="skills-grid">
            {rows.map((skill) => {
              const externalUrl = skillExternalUrl(skill);
              return (
                <article
                  className="skill-card skill-card-clickable"
                  key={skill.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openDetail(skill)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openDetail(skill);
                    }
                  }}
                >
                  <div className="skill-top">
                    <div className="skill-icon">
                      <Puzzle size={19} />
                    </div>
                    <div className="skill-top-right">
                      <span className="context-badge">
                        {categoryTitle(skill.category)}
                      </span>
                      {externalUrl && (
                        <button
                          type="button"
                          className="skill-card-ext"
                          title={
                            isGitHubUrl(externalUrl)
                              ? t("在 GitHub 查看")
                              : t("查看外部页面")
                          }
                          aria-label={
                            isGitHubUrl(externalUrl)
                              ? t("在 GitHub 查看")
                              : t("查看外部页面")
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            void openThirdParty(externalUrl);
                          }}
                        >
                          <ExternalLink size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                  <h3>{skill.name}</h3>
                  <p>{description(skill)}</p>
                  <small className="muted">{skill.author}</small>
                  <div className="catalog-tags">
                    {skill.tags.map((tag) => (
                      <span key={tag}>{tag}</span>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={(event) => {
                      event.stopPropagation();
                      openDetail(skill);
                    }}
                  >
                    <Download size={14} />
                    {t("查看详情与安装")}
                  </button>
                </article>
              );
            })}
          </div>
          {!rows.length && (
            <Empty
              icon={<Search />}
              title={t("没有匹配的技能")}
              description={t("尝试其他关键词或分类。")}
            />
          )}
        </>
      )}
      {tab === "project" && (
        <div className="skills-grid">
          {skills.map((skill) => {
            const hubSkill = customSkillToHubSkill(skill);
            return (
              <article
                className="skill-card skill-card-clickable"
                key={skill.id}
                role="button"
                tabIndex={0}
                onClick={() => openDetail(hubSkill)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openDetail(hubSkill);
                  }
                }}
              >
                <div className="skill-top">
                  <div className="skill-icon">
                    <Puzzle size={19} />
                  </div>
                  <span className="context-badge">{t("本地技能")}</span>
                </div>
                <h3>{skill.name}</h3>
                <p>{skill.description || t("项目自定义技能")}</p>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={(event) => {
                    event.stopPropagation();
                    openDetail(hubSkill);
                  }}
                >
                  <Download size={14} />
                  {t("查看详情与安装")}
                </button>
              </article>
            );
          })}
          {!skills.length && (
            <Empty
              icon={<Puzzle />}
              title={t("给智能体一份工作方法")}
              description={t("挂载 Markdown 或 ZIP 格式的本地技能。")}
            />
          )}
        </div>
      )}
    </div>
  );
}
