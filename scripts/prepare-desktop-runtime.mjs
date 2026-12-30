#!/usr/bin/env node
/**
 * Prepare self-contained Python 3.13 + Node 22 LTS runtimes for AgentTeams desktop bundles.
 *
 * Usage:
 *   node scripts/prepare-desktop-runtime.mjs [--target <rust-triple>] [--clean] [--force]
 *
 * Supported targets:
 *   - aarch64-apple-darwin
 *   - x86_64-apple-darwin
 *   - x86_64-pc-windows-msvc
 *   - x86_64-unknown-linux-gnu
 */

import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const RUNTIME_DIR = path.join(
  REPO_ROOT,
  "workspace",
  "frontend",
  "src-tauri",
  "bundled-runtime",
);
const REQUIREMENTS_FILE = path.join(
  REPO_ROOT,
  "workspace",
  "backend",
  "requirements-desktop.txt",
);

const PYTHON_VERSION = "3.13";
const NODE_VERSION = "22.20.0";

const TARGETS = {
  "aarch64-apple-darwin": {
    os: "macos",
    uvPython: "cpython-3.13-macos-aarch64-none",
    uvPlatform: "aarch64-apple-darwin",
    nodeArchive: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    nodeSha256:
      "cc04a76a09f79290194c0646f48fec40354d88969bec467789a5d55dd097f949",
    nodeMember: `node-v${NODE_VERSION}-darwin-arm64/bin/node`,
    nodeDest: "node/bin/node",
    pythonRelBin: "bin/python3",
    sitePackagesRel: "lib/python3.13/site-packages",
    isWindows: false,
  },
  "x86_64-apple-darwin": {
    os: "macos",
    uvPython: "cpython-3.13-macos-x86_64-none",
    uvPlatform: "x86_64-apple-darwin",
    nodeArchive: `node-v${NODE_VERSION}-darwin-x64.tar.gz`,
    nodeSha256:
      "00df9c5df3e4ec6848c26b70fb47bf96492f342f4bed6b17f12d99b3a45eeecc",
    nodeMember: `node-v${NODE_VERSION}-darwin-x64/bin/node`,
    nodeDest: "node/bin/node",
    pythonRelBin: "bin/python3",
    sitePackagesRel: "lib/python3.13/site-packages",
    isWindows: false,
  },
  "x86_64-unknown-linux-gnu": {
    os: "linux",
    uvPython: "cpython-3.13-linux-x86_64-gnu",
    uvPlatform: "x86_64-unknown-linux-gnu",
    nodeArchive: `node-v${NODE_VERSION}-linux-x64.tar.xz`,
    nodeSha256:
      "00bbd05e306ea68b6e13e17360d0e2f680b493ef95f2fea1c4296ff7437530bc",
    nodeMember: `node-v${NODE_VERSION}-linux-x64/bin/node`,
    nodeDest: "node/bin/node",
    pythonRelBin: "bin/python3",
    sitePackagesRel: "lib/python3.13/site-packages",
    isWindows: false,
  },
  "x86_64-pc-windows-msvc": {
    os: "windows",
    uvPython: "cpython-3.13-windows-x86_64-none",
    uvPlatform: "x86_64-pc-windows-msvc",
    nodeArchive: `node-v${NODE_VERSION}-win-x64.zip`,
    nodeSha256:
      "bb819d6eb8f5bfda294bbc83a7e4ec6539da67c4233d54b0d655b9248b15e29d",
    nodeMember: `node-v${NODE_VERSION}-win-x64/node.exe`,
    nodeDest: "node/node.exe",
    pythonRelBin: "python.exe",
    sitePackagesRel: "Lib/site-packages",
    isWindows: true,
  },
};

function defaultTarget() {
  if (process.platform === "darwin") {
    return process.arch === "arm64"
      ? "aarch64-apple-darwin"
      : "x86_64-apple-darwin";
  }
  if (process.platform === "win32") return "x86_64-pc-windows-msvc";
  return "x86_64-unknown-linux-gnu";
}

function parseArgs(argv) {
  const opts = { target: defaultTarget(), clean: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--clean") opts.clean = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--target" && argv[i + 1]) opts.target = argv[++i];
    else if (arg.startsWith("--target=")) opts.target = arg.slice(9);
  }
  return opts;
}

function cacheDir() {
  return (
    process.env.AGENTTEAMS_RUNTIME_CACHE ||
    path.join(os.homedir(), ".cache", "agentteams-runtime")
  );
}

function preferChinaMirrors() {
  const region = (process.env.OPENAGENTS_DOWNLOAD_REGION || "").toLowerCase();
  if (region === "cn") return true;
  if (region === "global") return false;
  if (process.env.GITHUB_ACTIONS === "true") return false;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    if (/Shanghai|Chongqing|Urumqi|Harbin|PRC/i.test(tz)) return true;
  } catch {}
  return false;
}

function findUv() {
  const candidates = [
    process.env.OPENAGENTS_UV,
    "uv",
    path.join(os.homedir(), ".local", "bin", "uv"),
    path.join(os.homedir(), ".cargo", "bin", "uv"),
    "/opt/homebrew/bin/uv",
    "/usr/local/bin/uv",
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ["--version"], { stdio: "ignore" });
    if (res.status === 0) return bin;
  }
  throw new Error(
    "uv is required to prepare bundled Python runtimes. Install it via https://docs.astral.sh/uv/getting-started/installation/",
  );
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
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

function downloadWithFallback(urls, destPath, expectedSha256) {
  if (fs.existsSync(destPath)) {
    if (!expectedSha256 || sha256File(destPath) === expectedSha256) {
      console.log(`[runtime] Reusing cached ${path.basename(destPath)}`);
      return;
    }
    fs.unlinkSync(destPath);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  let lastErr = null;
  for (const url of urls) {
    console.log(`[runtime] Downloading ${url}`);
    const curl = spawnSync(
      "curl",
      ["-fL", "--retry", "3", "--connect-timeout", "20", "-o", tmpPath, url],
      { stdio: "inherit" },
    );
    if (curl.status !== 0 || !fs.existsSync(tmpPath)) {
      lastErr = new Error(`Failed to download ${url}`);
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
      continue;
    }
    if (expectedSha256) {
      const actual = sha256File(tmpPath);
      if (actual !== expectedSha256) {
        lastErr = new Error(
          `SHA256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`,
        );
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
        continue;
      }
    }
    fs.renameSync(tmpPath, destPath);
    return;
  }
  throw lastErr || new Error(`Failed to download ${path.basename(destPath)}`);
}

function removeTree(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

export function removeEntry(entryPath) {
  let stat;
  try {
    stat = fs.lstatSync(entryPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
  if (stat.isSymbolicLink() || stat.isFile()) {
    try {
      fs.unlinkSync(entryPath);
      return;
    } catch {
      // On Windows NTFS directory junctions, unlinkSync may fail; fall back to rmSync.
    }
  }
  fs.rmSync(entryPath, { recursive: true, force: true });
}

export function removeMinorVersionLinks(pyCacheDir, uvPython) {
  if (!fs.existsSync(pyCacheDir)) return [];
  const removed = [];
  for (const entry of fs.readdirSync(pyCacheDir)) {
    if (entry === uvPython || /^cpython-\d+\.\d+-/.test(entry)) {
      removeEntry(path.join(pyCacheDir, entry));
      removed.push(entry);
    }
  }
  return removed;
}

function cleanStagedRuntime() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  for (const entry of fs.readdirSync(RUNTIME_DIR)) {
    if (entry === ".keep") continue;
    removeTree(path.join(RUNTIME_DIR, entry));
  }
}

function stripPythonBloat(pythonDir, isWindows) {
  const relPaths = isWindows
    ? [
        "include",
        "tcl",
        "Scripts",
        "Lib/test",
        "Lib/tkinter",
        "Lib/idlelib",
        "Lib/turtledemo",
        "Lib/ensurepip",
        "Lib/venv",
        "Lib/lib2to3",
        "Lib/pydoc_data",
      ]
    : [
        "include",
        "share",
        "lib/tcl8",
        "lib/tcl8.6",
        "lib/tk8.6",
        "lib/itcl4.2.3",
        "lib/itcl4.2.4",
        "lib/itcl4.3.0",
        "lib/tdbc1.1.5",
        "lib/tdbc1.1.7",
        "lib/tdbc1.1.9",
        "lib/tdbcmysql1.1.5",
        "lib/tdbcodbc1.1.5",
        "lib/tdbcpostgres1.1.5",
        "lib/thread2.8.9",
        `lib/python${PYTHON_VERSION}/test`,
        `lib/python${PYTHON_VERSION}/tkinter`,
        `lib/python${PYTHON_VERSION}/idlelib`,
        `lib/python${PYTHON_VERSION}/turtledemo`,
        `lib/python${PYTHON_VERSION}/ensurepip`,
        `lib/python${PYTHON_VERSION}/venv`,
        `lib/python${PYTHON_VERSION}/pydoc_data`,
      ];

  for (const rel of relPaths) {
    removeTree(path.join(pythonDir, rel));
  }

  // Also remove any versioned tcl/tk/itcl/tdbc libs on Unix
  if (!isWindows) {
    const libDir = path.join(pythonDir, "lib");
    if (fs.existsSync(libDir)) {
      for (const name of fs.readdirSync(libDir)) {
        if (
          /^(lib)?(tcl|tk|itcl|tdbc|thread)\b/i.test(name) ||
          name === "pkgconfig"
        ) {
          removeTree(path.join(libDir, name));
        }
      }
    }
  }

  // Strip __pycache__, *.pyc, and *.a static archives to keep DMG small
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === "__pycache__" || entry.name === "tests") {
          removeTree(full);
        } else {
          walk(full);
        }
      } else if (
        entry.name.endsWith(".pyc") ||
        entry.name.endsWith(".pyo") ||
        entry.name.endsWith(".a")
      ) {
        fs.unlinkSync(full);
      }
    }
  };
  walk(pythonDir);
}

function prepareNode(spec, cache) {
  const archivePath = path.join(cache, "node", spec.nodeArchive);
  const rel = `v${NODE_VERSION}/${spec.nodeArchive}`;
  const urls = preferChinaMirrors()
    ? [
        `https://cdn.npmmirror.com/binaries/node/${rel}`,
        `https://mirrors.aliyun.com/nodejs-release/${rel}`,
        `https://nodejs.org/dist/${rel}`,
      ]
    : [
        `https://nodejs.org/dist/${rel}`,
        `https://cdn.npmmirror.com/binaries/node/${rel}`,
      ];
  downloadWithFallback(urls, archivePath, spec.nodeSha256);

  const dest = path.join(RUNTIME_DIR, spec.nodeDest);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const extractTmp = fs.mkdtempSync(path.join(os.tmpdir(), "at-node-"));
  try {
    if (spec.nodeArchive.endsWith(".zip")) {
      if (process.platform === "win32") {
        run("powershell", [
          "-NoProfile",
          "-Command",
          `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${extractTmp}' -Force`,
        ]);
      } else {
        run("unzip", ["-q", archivePath, spec.nodeMember, "-d", extractTmp]);
      }
    } else {
      const flags = spec.nodeArchive.endsWith(".tar.xz") ? "-xJf" : "-xzf";
      run("tar", [flags, archivePath, "-C", extractTmp, spec.nodeMember]);
    }
    const extracted = path.join(extractTmp, spec.nodeMember);
    if (!fs.existsSync(extracted)) {
      throw new Error(`Expected extracted Node binary at ${extracted}`);
    }
    fs.copyFileSync(extracted, dest);
    if (!spec.isWindows) {
      fs.chmodSync(dest, 0o755);
    }
  } finally {
    removeTree(extractTmp);
  }
  console.log(`[runtime] Staged Node.js ${NODE_VERSION} -> ${spec.nodeDest}`);
}

function preparePython(spec, cache, uv) {
  const pyCacheDir = path.join(cache, "python");
  fs.mkdirSync(pyCacheDir, { recursive: true });

  // Clean stale minor-version links (e.g. cpython-3.13-windows-x86_64-none)
  // before invoking uv: on Windows, actions/cache tar restores NTFS junctions
  // as non-directory entries, causing uv to fail with os error 267.
  removeMinorVersionLinks(pyCacheDir, spec.uvPython);

  console.log(`[runtime] Installing standalone Python (${spec.uvPython})`);
  const installArgs = [
    "python",
    "install",
    "--install-dir",
    pyCacheDir,
    "--no-bin",
    spec.uvPython,
  ];
  const installRes = spawnSync(uv, installArgs, { stdio: "inherit" });
  if (installRes.status !== 0) {
    console.warn(
      `[runtime] uv python install failed (${installRes.status}); clearing cached Python directory and retrying once…`,
    );
    removeTree(pyCacheDir);
    fs.mkdirSync(pyCacheDir, { recursive: true });
    run(uv, installArgs);
  }

  // Drop minor-version links after installation so CI caches never archive
  // NTFS junctions that break on subsequent Windows runs.
  removeMinorVersionLinks(pyCacheDir, spec.uvPython);

  const installedDirs = fs
    .readdirSync(pyCacheDir, { withFileTypes: true })
    .filter(
      (d) =>
        (d.isDirectory() || d.isSymbolicLink()) &&
        d.name.startsWith(`cpython-${PYTHON_VERSION}.`) &&
        d.name.includes(
          spec.uvPython.replace(`cpython-${PYTHON_VERSION}-`, ""),
        ),
    )
    .map((d) => d.name)
    .sort()
    .reverse();

  if (!installedDirs.length) {
    throw new Error(
      `Could not find installed standalone Python for ${spec.uvPython} in ${pyCacheDir}`,
    );
  }
  const srcPython = path.join(pyCacheDir, installedDirs[0]);
  const dstPython = path.join(RUNTIME_DIR, "python");
  removeTree(dstPython);
  fs.cpSync(srcPython, dstPython, { recursive: true, verbatimSymlinks: true });

  const sitePackages = path.join(dstPython, spec.sitePackagesRel);
  fs.mkdirSync(sitePackages, { recursive: true });

  const indexArgs = preferChinaMirrors()
    ? ["--index-url", "https://mirrors.aliyun.com/pypi/simple/"]
    : [];

  console.log(
    `[runtime] Installing desktop backend dependencies for ${spec.uvPlatform}`,
  );
  const env = { ...process.env };
  if (preferChinaMirrors()) {
    for (const k of [
      "http_proxy",
      "https_proxy",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "all_proxy",
      "ALL_PROXY",
    ]) {
      delete env[k];
    }
  }
  const pipArgs = [
    "pip",
    "install",
    "--target",
    sitePackages,
    "--python-platform",
    spec.uvPlatform,
    "--python-version",
    PYTHON_VERSION,
    "--only-binary",
    ":all:",
    "--no-compile",
    "-r",
    REQUIREMENTS_FILE,
    ...indexArgs,
  ];
  const res = spawnSync(uv, pipArgs, { stdio: "inherit", env });
  if (res.status !== 0 && indexArgs.length) {
    console.warn("[runtime] Mirror install failed, retrying official PyPI…");
    run(uv, pipArgs.slice(0, -2));
  } else if (res.status !== 0) {
    throw new Error("Failed to install desktop backend dependencies via uv");
  }

  stripPythonBloat(dstPython, spec.isWindows);
  console.log(
    `[runtime] Staged Python ${installedDirs[0]} -> runtime/python`,
  );
  return installedDirs[0];
}

function smokeCheck(target, spec) {
  const canExecute =
    target === defaultTarget() ||
    (process.platform === "darwin" &&
      process.arch === "arm64" &&
      target === "x86_64-apple-darwin");

  const pyBin = path.join(RUNTIME_DIR, "python", spec.pythonRelBin);
  const nodeBin = path.join(RUNTIME_DIR, spec.nodeDest);
  if (!fs.existsSync(pyBin)) {
    throw new Error(`Missing staged Python binary: ${pyBin}`);
  }
  if (!fs.existsSync(nodeBin)) {
    throw new Error(`Missing staged Node binary: ${nodeBin}`);
  }

  if (!canExecute) {
    console.log(
      `[runtime] Cross-target ${target}: verified staged binary layout (execution smoke test skipped on ${defaultTarget()})`,
    );
    return;
  }

  const cleanEnv = {
    PATH: spec.isWindows ? process.env.PATH || "" : "/usr/bin:/bin",
    HOME: os.homedir(),
    PYTHONNOUSERSITE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  const nodeCheck = spawnSync(nodeBin, ["--version"], {
    encoding: "utf8",
    env: cleanEnv,
  });
  if (nodeCheck.status !== 0) {
    if (target === "x86_64-apple-darwin" && process.arch === "arm64") {
      console.warn(
        `[runtime] Skipping x86_64 execution smoke test (Rosetta unavailable): ${nodeCheck.stderr || ""}`,
      );
      return;
    }
    throw new Error(`Bundled Node smoke check failed: ${nodeCheck.stderr}`);
  }
  console.log(`[runtime] Smoke check Node: ${nodeCheck.stdout.trim()}`);

  const pyCheck = spawnSync(
    pyBin,
    [
      "-c",
      "import sys, uvicorn, fastapi, websockets, sqlalchemy, alembic, multipart, httpx, openai, anthropic, dotenv, markdown_it; print(sys.version.split()[0])",
    ],
    { encoding: "utf8", env: cleanEnv },
  );
  if (pyCheck.status !== 0) {
    throw new Error(
      `Bundled Python smoke check failed:\n${pyCheck.stdout}\n${pyCheck.stderr}`,
    );
  }
  console.log(`[runtime] Smoke check Python: ${pyCheck.stdout.trim()} OK`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.clean) {
    cleanStagedRuntime();
    console.log("[runtime] Cleaned bundled-runtime/");
    return;
  }

  const spec = TARGETS[opts.target];
  if (!spec) {
    throw new Error(
      `Unsupported target "${opts.target}". Expected one of: ${Object.keys(TARGETS).join(", ")}`,
    );
  }
  if (!fs.existsSync(REQUIREMENTS_FILE)) {
    throw new Error(`Missing ${REQUIREMENTS_FILE}`);
  }

  const manifestPath = path.join(RUNTIME_DIR, "manifest.json");
  const reqHash = sha256File(REQUIREMENTS_FILE);
  if (!opts.force && fs.existsSync(manifestPath)) {
    try {
      const current = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      const pyBin = path.join(RUNTIME_DIR, "python", spec.pythonRelBin);
      const nodeBin = path.join(RUNTIME_DIR, spec.nodeDest);
      if (
        current.target === opts.target &&
        current.nodeVersion === NODE_VERSION &&
        current.pythonVersion === PYTHON_VERSION &&
        current.requirementsSha256 === reqHash &&
        fs.existsSync(pyBin) &&
        fs.existsSync(nodeBin)
      ) {
        console.log(
          `[runtime] Bundled runtime for ${opts.target} is already up to date.`,
        );
        smokeCheck(opts.target, spec);
        return;
      }
    } catch {}
  }

  const uv = findUv();
  const cache = cacheDir();
  cleanStagedRuntime();
  prepareNode(spec, cache);
  const pythonBuild = preparePython(spec, cache, uv);
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        target: opts.target,
        pythonVersion: PYTHON_VERSION,
        pythonBuild,
        nodeVersion: NODE_VERSION,
        requirementsSha256: reqHash,
        preparedAt: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );
  smokeCheck(opts.target, spec);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
