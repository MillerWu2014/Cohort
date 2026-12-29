#!/usr/bin/env node
/**
 * Build self-contained macOS arm64 + Intel (x86_64) DMGs locally,
 * compute SHA256 checksums, and optionally upload them to a GitHub Release tag.
 *
 * Usage:
 *   node scripts/release-macos-local.mjs [--tag v0.5.1] [--upload] [--skip-build]
 *                                        [--targets aarch64-apple-darwin,x86_64-apple-darwin]
 */

import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(REPO_ROOT, "workspace", "frontend");
const TAURI_TARGET_DIR = path.join(FRONTEND_DIR, "src-tauri", "target");
const OUT_DIR = path.join(REPO_ROOT, "artifacts", "macos-release");

const DEFAULT_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"];

function parseArgs(argv) {
  const opts = {
    tag: "",
    upload: false,
    skipBuild: false,
    targets: [...DEFAULT_TARGETS],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--upload") opts.upload = true;
    else if (arg === "--skip-build") opts.skipBuild = true;
    else if (arg === "--tag" && argv[i + 1]) opts.tag = argv[++i];
    else if (arg.startsWith("--tag=")) opts.tag = arg.slice(6);
    else if (arg === "--targets" && argv[i + 1]) {
      opts.targets = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg.startsWith("--targets=")) {
      opts.targets = arg
        .slice(10)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return opts;
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    ...opts,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function findDmgForTarget(target) {
  const dmgDir = path.join(TAURI_TARGET_DIR, target, "release", "bundle", "dmg");
  if (!fs.existsSync(dmgDir)) return null;
  const dmgs = fs
    .readdirSync(dmgDir)
    .filter((name) => name.endsWith(".dmg"))
    .map((name) => path.join(dmgDir, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return dmgs[0] || null;
}

function resolveGhBinary() {
  const candidates = ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh"];
  for (const bin of candidates) {
    const res = spawnSync(bin, ["--version"], { stdio: "ignore" });
    if (res.status === 0) return bin;
  }
  return null;
}

function resolveOriginRepo() {
  const res = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) return "";
  const url = (res.stdout || "").trim();
  const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return match ? match[1] : "";
}

function uploadToRelease(tag, files, repo) {
  const gh = resolveGhBinary();
  if (!gh) {
    console.error("\n[release] GitHub CLI (gh) is not installed.");
    console.error("Install & sign in first: brew install gh && gh auth login");
    console.error(
      `Then upload manually:\n  gh release upload ${tag} ${files.map((f) => JSON.stringify(f)).join(" ")} --clobber${repo ? ` --repo ${repo}` : ""}`,
    );
    process.exit(1);
  }
  const authCheck = spawnSync(gh, ["auth", "status"], { stdio: "ignore" });
  if (authCheck.status !== 0) {
    console.error("\n[release] GitHub CLI is not authenticated. Run: gh auth login");
    process.exit(1);
  }

  const repoArgs = repo ? ["--repo", repo] : [];
  const view = spawnSync(gh, ["release", "view", tag, "--json", "isDraft", ...repoArgs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (view.status === 0) {
    console.log(`[release] Uploading macOS assets to existing Release ${tag}…`);
    run(gh, ["release", "upload", tag, ...files, "--clobber", ...repoArgs]);
    let isDraft = false;
    try {
      isDraft = Boolean(JSON.parse(view.stdout || "{}").isDraft);
    } catch {
      isDraft = false;
    }
    if (isDraft) {
      console.log(`[release] Publishing Draft Release ${tag}…`);
      run(gh, ["release", "edit", tag, "--draft=false", ...repoArgs]);
    }
  } else {
    console.log(`[release] Creating Release ${tag} with macOS assets…`);
    const notes =
      "未签名自包含安装包，内置 Python 3.13（含桌面后端依赖）与 Node.js 22 LTS，无需提前安装 Python 或 Node.js。校验值见 SHA256SUMS-*.txt。";
    run(gh, [
      "release",
      "create",
      tag,
      ...files,
      "--title",
      tag,
      "--notes",
      notes,
      ...repoArgs,
    ]);
  }
}

function main() {
  if (process.platform !== "darwin") {
    throw new Error("scripts/release-macos-local.mjs must be run on macOS.");
  }
  const opts = parseArgs(process.argv.slice(2));
  if (opts.upload && !opts.tag) {
    throw new Error("--upload requires --tag <vX.Y.Z>");
  }

  run(process.execPath, [path.join(REPO_ROOT, "scripts", "sync-registry.js"), "--check"]);

  if (!opts.skipBuild) {
    try {
      for (const target of opts.targets) {
        console.log(`\n[release] Preparing & building ${target}…`);
        run(process.execPath, [
          path.join(REPO_ROOT, "scripts", "prepare-desktop-runtime.mjs"),
          "--target",
          target,
        ]);
        run("npm", [
          "--prefix",
          "workspace/frontend",
          "run",
          "desktop:build",
          "--",
          "--no-sign",
          "--target",
          target,
          "--bundles",
          "app,dmg",
        ]);
      }
    } finally {
      run(process.execPath, [
        path.join(REPO_ROOT, "scripts", "prepare-desktop-runtime.mjs"),
        "--clean",
      ]);
    }
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const collected = [];
  for (const target of opts.targets) {
    const dmg = findDmgForTarget(target);
    if (!dmg) {
      throw new Error(`No .dmg found for ${target}. Run without --skip-build first.`);
    }
    const dest = path.join(OUT_DIR, path.basename(dmg));
    fs.copyFileSync(dmg, dest);
    collected.push(dest);
  }

  const checksumLines = collected
    .sort()
    .map((file) => `${sha256File(file)}  ${path.basename(file)}`);
  const checksumFile = path.join(OUT_DIR, "SHA256SUMS-macos.txt");
  fs.writeFileSync(checksumFile, `${checksumLines.join("\n")}\n`, "utf8");
  collected.push(checksumFile);

  console.log("\n[release] Collected macOS release assets:");
  for (const file of collected) {
    const sizeMiB = (fs.statSync(file).size / (1024 * 1024)).toFixed(2);
    console.log(`  - ${file} (${sizeMiB} MiB)`);
  }

  const repo = resolveOriginRepo();
  if (opts.upload) {
    uploadToRelease(opts.tag, collected, repo);
    console.log(`\n[release] Uploaded macOS assets to GitHub Release ${opts.tag}.`);
  } else if (opts.tag) {
    console.log(
      `\n[release] Ready to upload:\n  gh release upload ${opts.tag} ${collected.map((f) => JSON.stringify(f)).join(" ")} --clobber${repo ? ` --repo ${repo}` : ""}`,
    );
  }
}

main();
