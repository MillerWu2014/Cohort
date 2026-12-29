import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { artifactKind, sessionArtifacts } from "./artifacts";
import { ArtifactPanel, clampInspectorSplit } from "./ArtifactPanel";
import { I18nProvider } from "./i18n";
import type { WorkspaceMessage, WorkspaceFile } from "../lib/types";

const message = (attachments: unknown, sessionId = "chat") =>
  ({
    messageId: "message",
    sessionId,
    metadata: { attachments },
    senderType: "agent",
    senderName: "agent",
    content: "",
    mentions: [],
    targetAgents: null,
    messageType: "chat",
    createdAt: null,
  }) as WorkspaceMessage;

const stored = (id: string, channelName: string, status = "active") =>
  ({ id, filename: `${id}.md`, channelName, status }) as WorkspaceFile;

it("shows existing and newly arrived agent-delivered attachments immediately", () => {
  const original = message([
    { file_id: "a", filename: "people/local/report.md" },
  ]);
  expect(sessionArtifacts("chat", [original], [])).toMatchObject([
    {
      fileId: "a",
      filename: "people/local/report.md",
      producer: "agent",
      kind: "document",
    },
  ]);
  expect(
    sessionArtifacts(
      "chat",
      [original, message([{ fileId: "b", filename: "new.html" }])],
      [],
    ),
  ).toHaveLength(2);
});

it("deduplicates repeated attachments and storage records while merging metadata", () => {
  const file = { fileId: "a", filename: "a.md", size: 2048 };
  const rows = sessionArtifacts(
    "chat",
    [message([file, file, { filename: "a.md" }])],
    [{ ...stored("a", "chat"), uploadedBy: "openagents:codex", size: 2048 }],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    fileId: "a",
    filename: "a.md",
    size: 2048,
    kind: "document",
  });
});

it("scopes strictly to current session and excludes other sessions and trash", () => {
  expect(
    sessionArtifacts(
      "chat",
      [message([{ fileId: "x", filename: "other.md" }], "other")],
      [
        stored("old", "chat"),
        stored("x", "other"),
        stored("deleted", "chat", "deleted"),
      ],
    ),
  ).toMatchObject([{ fileId: "old", filename: "old.md", kind: "document" }]);
});

it("ignores malformed metadata without losing valid filenames", () => {
  expect(
    sessionArtifacts(
      "chat",
      [
        message(null),
        message([null, "bad", {}, { filename: "" }, { filename: "local.md" }]),
      ],
      [],
    ),
  ).toMatchObject([{ fileId: undefined, filename: "local.md", kind: "document" }]);
});

it("excludes human uploads, pasted drafts, prose file links, and source edits", () => {
  const humanUpload = {
    id: "u1",
    filename: "uploaded_files/20261224_screenshot.png",
    channelName: "chat",
    status: "active",
    uploadedBy: "human:user",
    owner: "human:user",
  } as WorkspaceFile;
  const pastedDraft = {
    id: "p1",
    filename: "pasted-text-1.txt",
    channelName: "chat",
    status: "active",
  } as WorkspaceFile;
  const agentUpload = {
    id: "a1",
    filename: "people/local/notes.md",
    channelName: "chat",
    status: "active",
    uploadedBy: "openagents:cursor",
    owner: "openagents:cursor",
    size: 1024,
  } as WorkspaceFile;
  const humanMsg = {
    messageId: "hm1",
    sessionId: "chat",
    metadata: {
      attachments: [{ fileId: "u1", filename: humanUpload.filename }],
    },
    senderType: "human",
    senderName: "Miller",
    content: "看下截图",
    mentions: [],
    targetAgents: null,
    messageType: "chat",
    createdAt: null,
  } as WorkspaceMessage;
  const agentMsg = {
    messageId: "am1",
    sessionId: "chat",
    metadata: {
      tool_call: { name: "edit_file", args: { path: "/repo/src/app.ts" } },
    },
    senderType: "agent",
    senderName: "antigravity",
    content:
      "已定位根因在 [App.tsx](file:///repo/src/App.tsx) 和 [notes.md](file:///repo/docs/notes.md)",
    mentions: [],
    targetAgents: null,
    messageType: "chat",
    createdAt: null,
  } as WorkspaceMessage;
  const recalledAgentMsg = {
    ...message([{ fileId: "r1", filename: "recalled.md" }]),
    metadata: {
      recalled: true,
      attachments: [{ fileId: "r1", filename: "recalled.md" }],
    },
  } as WorkspaceMessage;

  expect(
    sessionArtifacts(
      "chat",
      [humanMsg, agentMsg, recalledAgentMsg],
      [humanUpload, pastedDraft, agentUpload],
    ),
  ).toEqual([
    {
      fileId: "a1",
      filename: "people/local/notes.md",
      contentType: undefined,
      size: 1024,
      producer: "cursor",
      createdAt: null,
      kind: "document",
    },
  ]);
});

it("classifies deliverable kinds from filename and content type", () => {
  expect(artifactKind("spec.md")).toBe("document");
  expect(artifactKind("preview.html")).toBe("web");
  expect(artifactKind("chart.png")).toBe("image");
  expect(artifactKind("metrics.csv")).toBe("data");
  expect(artifactKind("AgentTeams.dmg")).toBe("archive");
  expect(artifactKind("output.bin")).toBe("file");
});

it("renders the deliverable list with producer and size metadata without a split preview before selecting", () => {
  const html = renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ArtifactPanel, {
        artifacts: [
          {
            fileId: "a",
            filename: "people/report.md",
            producer: "codex",
            size: 2048,
            kind: "document",
          },
        ],
        preview: null,
        onOpen: () => {},
        onDismissPreview: () => {},
        onClose: () => {},
      }),
    ),
  );
  expect(html).toContain("report.md");
  expect(html).toContain("Codex · 2.0 KB");
  expect(html).toContain('class="artifact-item artifact-deliverable"');
  expect(html).toContain("Files");
  expect(html).not.toContain(">Changes<");
  expect(html).not.toContain("inspector-resizer");
  expect(html).not.toContain("inspector-preview-pane");
  expect(html).not.toContain("Select a file to view its content");
});

it("splits into two resizable areas with a close-preview button when previewing a file", () => {
  const html = renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ArtifactPanel, {
        artifacts: [{ fileId: "a", filename: "report.md" }],
        preview: {
          name: "report.md",
          text: "# Document content",
          source: "storage",
        },
        onOpen: () => {},
        onDismissPreview: () => {},
        onClose: () => {},
      }),
    ),
  );
  expect(html).toContain("artifact-item");
  expect(html).toContain("inspector-split");
  expect(html).toContain('class="inspector-resizer"');
  expect(html).toContain('aria-orientation="horizontal"');
  expect(html).toContain("inspector-preview-pane");
  expect(html).toContain('title="Close preview"');
  expect(html).toContain("<h1>Document content</h1>");
});

it("clamps the inspector vertical split ratio within safe bounds", () => {
  expect(clampInspectorSplit(5)).toBe(15);
  expect(clampInspectorSplit(95)).toBe(80);
  expect(clampInspectorSplit(42.6)).toBe(43);
  expect(clampInspectorSplit(Number.NaN)).toBe(38);
});

it("switches to the Files tab and opens the parent folder for local file previews", () => {
  const html = renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(ArtifactPanel, {
        artifacts: [],
        preview: {
          name: "cli-models.js",
          text: "const x = 1;",
          source: "Local · packages/agent-connector/src/cli-models.js",
          tab: "files",
          relativePath: "packages/agent-connector/src/cli-models.js",
          revision: 1,
        },
        onOpen: () => {},
        onClose: () => {},
      }),
    ),
  );
  expect(html).toMatch(/aria-pressed="true"[^>]*>Files</);
  expect(html).toContain("cli-models.js");
  expect(html).toContain("const x = 1;");
});
