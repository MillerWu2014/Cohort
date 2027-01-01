mod file_actions;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State};

#[derive(Default)]
struct Services {
    api: Option<Child>,
    connector: Option<Child>,
}
#[derive(Default)]
struct Runtime {
    bridge_tasks: Mutex<Vec<u32>>,
    services: Mutex<Services>,
    preferences: Mutex<Preferences>,
}
#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    minimize_to_tray: bool,
    #[serde(default)]
    language: String,
}
fn home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .expect("User home directory is required")
}
#[cfg_attr(not(windows), allow(dead_code))]
fn strip_windows_verbatim_str(raw: &str) -> Option<String> {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        if !rest.is_empty() {
            return Some(format!(r"\\{rest}"));
        }
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        // Strip \\?\ for standard drive paths (e.g. D:\...) under MAX_PATH so
        // Node.js v22, Python, and Windows Explorer do not choke on verbatim paths.
        if bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/')
            && rest.len() < 248
        {
            return Some(rest.to_string());
        }
    }
    None
}
pub(crate) fn simplify_windows_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(raw) = path.to_str() {
            if let Some(stripped) = strip_windows_verbatim_str(raw) {
                return PathBuf::from(stripped);
            }
        }
    }
    path
}
fn source(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let path = match name {
            "backend" => root.join("workspace/backend"),
            "agent-connector" => root.join("packages/agent-connector"),
            _ => root.join(name),
        };
        if path.exists() {
            return Ok(simplify_windows_path(path));
        }
    }
    let path = simplify_windows_path(
        app.path()
            .resource_dir()
            .map_err(|e| e.to_string())?
            .join(name),
    );
    if path.exists() {
        Ok(path)
    } else {
        Err(format!("Missing bundled runtime: {name}"))
    }
}
const PYTHON_IMPORT_CHECK: &str =
    "import uvicorn, fastapi, websockets, sqlalchemy, alembic, multipart, httpx, openai, dotenv";

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = command;
    }
}
fn bundled_runtime_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        let local = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("bundled-runtime");
        if local.exists() {
            return Some(simplify_windows_path(local));
        }
    }
    let dir = simplify_windows_path(app.path().resource_dir().ok()?.join("runtime"));
    dir.exists().then_some(dir)
}
fn bundled_python(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = bundled_runtime_root(app)?;
    let candidates = if cfg!(windows) {
        vec![root.join("python/python.exe")]
    } else {
        vec![
            root.join("python/bin/python3"),
            root.join("python/bin/python"),
        ]
    };
    candidates.into_iter().find(|p| p.is_file())
}
fn bundled_node(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = bundled_runtime_root(app)?;
    let candidates = if cfg!(windows) {
        vec![root.join("node/node.exe"), root.join("node/bin/node.exe")]
    } else {
        vec![root.join("node/bin/node"), root.join("node/node")]
    };
    candidates.into_iter().find(|p| p.is_file())
}
fn login_shell_path_dirs() -> &'static Vec<PathBuf> {
    static DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();
    DIRS.get_or_init(|| {
        #[cfg(unix)]
        {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
            let mut cmd = Command::new(shell);
            cmd.args(["-lc", "printf %s \"$PATH\""])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            if let Ok(output) = cmd.output() {
                if output.status.success() {
                    let raw = String::from_utf8_lossy(&output.stdout);
                    return std::env::split_paths(raw.trim())
                        .filter(|p| !p.as_os_str().is_empty())
                        .collect();
                }
            }
        }
        Vec::new()
    })
}
fn version_dirs_desc(parent: &Path, sub: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(entries) = fs::read_dir(parent) {
        for entry in entries.flatten() {
            let candidate = if sub.is_empty() {
                entry.path()
            } else {
                entry.path().join(sub)
            };
            if candidate.is_dir() {
                dirs.push(candidate);
            }
        }
    }
    dirs.sort_by(|a, b| b.cmp(a));
    dirs
}
fn candidate_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && seen.insert(dir.clone()) {
            out.push(dir);
        }
    };
    let home = home();
    push(teams_root().join("nodejs/bin"));
    push(teams_root().join("nodejs"));
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            for ver in ["Python313", "Python312", "Python314"] {
                push(local.join("Programs/Python").join(ver));
            }
        }
        for ver in ["Python313", "Python312", "Python314"] {
            push(PathBuf::from("C:/Program Files").join(ver));
        }
        push(PathBuf::from("C:/Program Files/nodejs"));
        if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
            for dir in version_dirs_desc(&appdata.join("nvm"), "") {
                push(dir);
            }
        }
        push(home.join("miniconda3"));
        push(home.join("anaconda3"));
        push(home.join(".volta/bin"));
        push(home.join(".local/bin"));
    } else {
        for dir in [
            PathBuf::from("/opt/homebrew/opt/python@3.13/bin"),
            PathBuf::from("/opt/homebrew/opt/python@3.12/bin"),
            PathBuf::from("/usr/local/opt/python@3.13/bin"),
            PathBuf::from("/usr/local/opt/python@3.12/bin"),
            PathBuf::from("/Library/Frameworks/Python.framework/Versions/3.13/bin"),
            PathBuf::from("/Library/Frameworks/Python.framework/Versions/3.12/bin"),
            PathBuf::from("/Library/Frameworks/Python.framework/Versions/3.14/bin"),
            PathBuf::from("/opt/homebrew/opt/node@22/bin"),
            PathBuf::from("/usr/local/opt/node@22/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            home.join("miniconda3/bin"),
            home.join("anaconda3/bin"),
            home.join("miniforge3/bin"),
            home.join("mambaforge/bin"),
            PathBuf::from("/opt/miniconda3/bin"),
            PathBuf::from("/opt/anaconda3/bin"),
            home.join(".pyenv/shims"),
            home.join(".volta/bin"),
            home.join(".asdf/shims"),
            home.join(".local/share/mise/shims"),
            home.join(".local/bin"),
        ] {
            push(dir);
        }
        for dir in version_dirs_desc(&home.join(".nvm/versions/node"), "bin") {
            push(dir);
        }
        for dir in version_dirs_desc(&home.join(".fnm/node-versions"), "installation/bin") {
            push(dir);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            push(dir);
        }
    }
    for dir in login_shell_path_dirs() {
        push(dir.clone());
    }
    out
}
fn is_windows_store_stub(path: &Path) -> bool {
    cfg!(windows)
        && path
            .to_string_lossy()
            .to_ascii_lowercase()
            .contains("microsoft\\windowsapps")
}
fn is_macos_system_python_stub(path: &Path) -> bool {
    cfg!(target_os = "macos")
        && macos_clt_missing()
        && (path == Path::new("/usr/bin/python3") || !path.is_absolute())
}
fn executable_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    if cfg!(windows) {
        let exe = dir.join(format!("{name}.exe"));
        if exe.is_file() && !is_windows_store_stub(&exe) {
            return Some(exe);
        }
    }
    let path = dir.join(name);
    if path.is_file() && !is_windows_store_stub(&path) {
        Some(path)
    } else {
        None
    }
}
fn candidate_binaries(names: &[&str], override_key: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |p: PathBuf| {
        if seen.insert(p.clone()) {
            out.push(p);
        }
    };
    if let Some(path) = std::env::var_os(override_key) {
        let path = PathBuf::from(path);
        if !path.as_os_str().is_empty() {
            push(path);
        }
    }
    for dir in candidate_dirs() {
        for name in names {
            if let Some(path) = executable_in_dir(&dir, name) {
                push(path);
            }
        }
    }
    out
}
fn binary(name: &str, override_key: &str) -> PathBuf {
    let names: &[&str] = if cfg!(windows) && name == "python3" {
        &["python", "python3"]
    } else {
        &[name]
    };
    if let Some(found) = candidate_binaries(names, override_key).into_iter().next() {
        return found;
    }
    // Bootstrap migration with the old portable Node only before migration completes.
    if name == "node" && !teams_root().join(".teams-migration-v1.json").exists() {
        for dir in [
            home().join(".openagents/nodejs/bin"),
            home().join(".openagents/nodejs"),
        ] {
            let path = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            if path.exists() {
                return path;
            }
        }
    }
    name.into()
}
fn version_parts(text: &str) -> Option<(u32, u32)> {
    let start = text.find(|c: char| c.is_ascii_digit())?;
    let mut nums = text[start..]
        .split(|c: char| !c.is_ascii_digit())
        .filter(|part| !part.is_empty());
    let major = nums.next()?.parse().ok()?;
    let minor = nums.next()?.parse().ok()?;
    Some((major, minor))
}
fn tool_version(path: &Path) -> Option<(u32, u32)> {
    if is_macos_system_python_stub(path) || is_windows_store_stub(path) {
        return None;
    }
    let mut cmd = Command::new(path);
    hide_window(&mut cmd);
    let output = cmd
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    version_parts(&text)
}
fn macos_clt_missing() -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    static MISSING: OnceLock<bool> = OnceLock::new();
    *MISSING.get_or_init(|| {
        // `--version` still works when the tools are absent. `-p` does not,
        // and calling the python3 stub then opens an install dialog.
        !Command::new("/usr/bin/xcode-select")
            .arg("-p")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    })
}
fn managed_python() -> PathBuf {
    let root = teams_root().join("runtime/venv");
    if cfg!(windows) {
        root.join("Scripts/python.exe")
    } else {
        root.join("bin/python3")
    }
}
fn python_version_supported(major: u32, minor: u32) -> bool {
    major == 3 && (12..=14).contains(&minor)
}
fn python_version_min(major: u32, minor: u32) -> bool {
    major > 3 || (major == 3 && minor >= 12)
}
fn python_version_ok(path: &Path) -> bool {
    tool_version(path)
        .map(|(major, minor)| python_version_min(major, minor))
        .unwrap_or(false)
}
fn node_version_ok(path: &Path) -> bool {
    tool_version(path)
        .map(|(major, _)| major >= 18)
        .unwrap_or(false)
}
fn python_imports(path: &Path) -> bool {
    if is_macos_system_python_stub(path) || is_windows_store_stub(path) {
        return false;
    }
    let mut cmd = Command::new(path);
    hide_window(&mut cmd);
    cmd.args(["-c", PYTHON_IMPORT_CHECK])
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}
fn bundled_python_fast_ready(path: &Path) -> bool {
    // Bundled Python is smoke-tested at build time. Checking its site-packages
    // directly avoids spawning a ~1.5s Python import subprocess on every boot.
    let root = if cfg!(windows) {
        path.parent()
    } else {
        path.parent().and_then(|bin| bin.parent())
    };
    let Some(root) = root else {
        return python_imports(path);
    };
    let has_core = |site_packages: &Path| {
        site_packages.join("fastapi").is_dir() && site_packages.join("uvicorn").is_dir()
    };
    if cfg!(windows) {
        if has_core(&root.join("Lib/site-packages")) {
            return true;
        }
    } else if let Ok(entries) = fs::read_dir(root.join("lib")) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with("python3")
                && has_core(&entry.path().join("site-packages"))
            {
                return true;
            }
        }
    }
    python_imports(path)
}
fn resolve_node(app: &tauri::AppHandle) -> Option<PathBuf> {
    if let Some(override_path) = std::env::var_os("OPENAGENTS_NODE").map(PathBuf::from) {
        if override_path.is_file() && node_version_ok(&override_path) {
            return Some(override_path);
        }
    }
    if let Some(bundled) = bundled_node(app) {
        return Some(bundled);
    }
    for path in candidate_binaries(&["node"], "OPENAGENTS_NODE") {
        if node_version_ok(&path) {
            return Some(path);
        }
    }
    if !teams_root().join(".teams-migration-v1.json").exists() {
        for dir in [
            home().join(".openagents/nodejs/bin"),
            home().join(".openagents/nodejs"),
        ] {
            let path = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            if path.is_file() && node_version_ok(&path) {
                return Some(path);
            }
        }
    }
    None
}
fn launch_node(app: &tauri::AppHandle) -> PathBuf {
    resolve_node(app).unwrap_or_else(|| binary("node", "OPENAGENTS_NODE"))
}
fn path_with_dir(existing: Option<&std::ffi::OsStr>, dir: &Path) -> Option<std::ffi::OsString> {
    if dir.as_os_str().is_empty() {
        return None;
    }
    let mut dirs: Vec<PathBuf> = existing
        .map(std::env::split_paths)
        .map(|iter| iter.filter(|p| !p.as_os_str().is_empty()).collect())
        .unwrap_or_default();
    let already_present = dirs.iter().any(|entry| {
        if cfg!(windows) {
            entry
                .to_string_lossy()
                .eq_ignore_ascii_case(&dir.to_string_lossy())
        } else {
            entry == dir
        }
    });
    if !already_present {
        dirs.push(dir.to_path_buf());
    }
    std::env::join_paths(dirs).ok()
}
fn command_for_node(node: &Path) -> Command {
    let mut command = Command::new(node);
    hide_window(&mut command);
    if let Some(dir) = node.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Some(path) = path_with_dir(std::env::var_os("PATH").as_deref(), dir) {
            command.env("PATH", path);
        }
    }
    command
}
fn node_command(app: &tauri::AppHandle) -> Command {
    let node = launch_node(app);
    command_for_node(&node)
}
fn system_python_candidates() -> Vec<(PathBuf, (u32, u32))> {
    let names: &[&str] = if cfg!(windows) {
        &["python3.13", "python3.12", "python", "python3"]
    } else {
        &["python3.13", "python3.12", "python3", "python"]
    };
    let mut found = Vec::new();
    for path in candidate_binaries(names, "OPENAGENTS_PYTHON") {
        if let Some(ver) = tool_version(&path) {
            if python_version_min(ver.0, ver.1) {
                found.push((path, ver));
            }
        }
    }
    found
}
fn system_python() -> Option<PathBuf> {
    let candidates = system_python_candidates();
    // Prefer 3.12–3.14 (prebuilt binary wheels widely available) over 3.15+.
    if let Some((path, _)) = candidates
        .iter()
        .find(|(_, (maj, min))| python_version_supported(*maj, *min))
    {
        return Some(path.clone());
    }
    candidates.into_iter().next().map(|(path, _)| path)
}
fn launch_python(app: &tauri::AppHandle) -> PathBuf {
    if let Some(override_path) = std::env::var_os("OPENAGENTS_PYTHON").map(PathBuf::from) {
        if override_path.is_file() {
            return override_path;
        }
    }
    if let Some(bundled) = bundled_python(app) {
        if bundled_python_fast_ready(&bundled) {
            return bundled;
        }
    }
    let managed = managed_python();
    if managed.is_file() && python_imports(&managed) {
        return managed;
    }
    for (path, _) in system_python_candidates() {
        if python_imports(&path) {
            return path;
        }
    }
    if let Some(bundled) = bundled_python(app) {
        return bundled;
    }
    if managed.is_file() && python_version_ok(&managed) {
        return managed;
    }
    system_python().unwrap_or_else(|| binary("python3", "OPENAGENTS_PYTHON"))
}
fn output_tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    let count = text.chars().count();
    if count <= 500 {
        text.to_string()
    } else {
        text.chars().skip(count - 500).collect()
    }
}
fn open_https(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(url).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd").args(["/C", "start", "", url]).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("xdg-open").arg(url).status();
    if status.map_err(|e| format!("无法打开下载页面：{e}"))?.success() {
        Ok(())
    } else {
        Err("无法打开下载页面".into())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeReport {
    node: bool,
    python: bool,
    python_ready: bool,
    bundled_node: bool,
    bundled_python: bool,
    node_path: Option<String>,
    python_path: Option<String>,
}
fn runtime_report(app: &tauri::AppHandle) -> RuntimeReport {
    let resolved_node = resolve_node(app);
    let is_bundled_node = bundled_node(app)
        .as_ref()
        .is_some_and(|b| resolved_node.as_ref() == Some(b));

    let bundled_py = bundled_python(app);
    let bundled_py_ready = bundled_py
        .as_ref()
        .is_some_and(|p| bundled_python_fast_ready(p));
    let managed = managed_python();
    let managed_ready = !bundled_py_ready && managed.is_file() && python_imports(&managed);
    let system_ready = if bundled_py_ready || managed_ready {
        None
    } else {
        system_python_candidates()
            .into_iter()
            .map(|(p, _)| p)
            .find(|p| python_imports(p))
    };
    let python_ready = bundled_py_ready || managed_ready || system_ready.is_some();
    let resolved_python = if bundled_py_ready {
        bundled_py.clone()
    } else if managed_ready {
        Some(managed.clone())
    } else if system_ready.is_some() {
        system_ready
    } else {
        bundled_py
            .clone()
            .or_else(|| managed.is_file().then_some(managed.clone()))
            .or_else(system_python)
    };
    let python = bundled_py_ready
        || resolved_python
            .as_ref()
            .is_some_and(|p| python_version_ok(p));
    RuntimeReport {
        node: resolved_node.is_some(),
        python,
        python_ready,
        bundled_node: is_bundled_node,
        bundled_python: bundled_py_ready,
        node_path: resolved_node.map(|p| p.to_string_lossy().into_owned()),
        python_path: resolved_python.map(|p| p.to_string_lossy().into_owned()),
    }
}
#[tauri::command]
async fn runtime_status(app: tauri::AppHandle) -> Result<RuntimeReport, String> {
    tauri::async_runtime::spawn_blocking(move || runtime_report(&app))
        .await
        .map_err(|e| e.to_string())
}
fn validate_https_url(raw: &str) -> Result<&str, String> {
    let url = raw.trim();
    if url.is_empty()
        || !url.starts_with("https://")
        || url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("仅支持打开有效的 https:// 链接".into());
    }
    Ok(url)
}
#[tauri::command]
fn open_runtime_install(target: String) -> Result<(), String> {
    let url = match target.as_str() {
        "node" => "https://nodejs.org/en/download",
        "python" => "https://www.python.org/downloads/release/python-3139/",
        _ => return Err("未知的运行环境".into()),
    };
    open_https(url)
}
#[tauri::command]
fn send_notification(title: String, body: String) -> Result<(), String> {
    let clean_title = title.trim();
    let clean_body = body.trim();
    if clean_title.is_empty() && clean_body.is_empty() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let script = "on run argv\n  display notification (item 1 of argv) with title (item 2 of argv)\nend run";
        let _ = Command::new("osascript")
            .args([
                "-e",
                script,
                "--",
                if clean_body.is_empty() {
                    clean_title
                } else {
                    clean_body
                },
                if clean_title.is_empty() {
                    "Cohort"
                } else {
                    clean_title
                },
            ])
            .spawn();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (clean_title, clean_body);
    }
    Ok(())
}
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let checked = validate_https_url(&url)?;
    open_https(checked)
}
fn emit_runtime_progress(app: &tauri::AppHandle, stage: &str, message: &str, detail: &str) {
    let _ = app.emit(
        "runtime-setup-progress",
        json!({
            "stage": stage,
            "message": message,
            "detail": detail,
        }),
    );
}
fn desktop_requirements(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let backend = source(app, "backend")?;
    let desktop = backend.join("requirements-desktop.txt");
    if desktop.is_file() {
        return Ok(desktop);
    }
    let full = backend.join("requirements.txt");
    if full.is_file() {
        return Ok(full);
    }
    Err("找不到后端依赖清单".into())
}
fn find_uv_binary() -> Option<PathBuf> {
    candidate_binaries(&["uv"], "OPENAGENTS_UV")
        .into_iter()
        .find(|p| p.is_file())
}
fn prefer_cn_mirrors(app: &tauri::AppHandle) -> bool {
    if let Ok(prefs) = app.state::<Runtime>().preferences.lock() {
        if prefs.language == "en" {
            return false;
        }
        if prefs.language == "zh-CN" {
            return true;
        }
    }
    let lang = std::env::var("LC_ALL")
        .or_else(|_| std::env::var("LANG"))
        .unwrap_or_default()
        .to_ascii_lowercase();
    lang.starts_with("zh_cn") || lang.starts_with("zh-cn") || lang.is_empty()
}
fn run_pip_attempt(
    uv: Option<&Path>,
    managed: &Path,
    requirements: &Path,
    index_url: Option<(&str, &str)>,
    clear_proxy: bool,
) -> Result<std::process::Output, String> {
    let mut cmd = if let Some(uv_bin) = uv {
        let mut c = Command::new(uv_bin);
        c.args(["pip", "install", "--python"])
            .arg(managed)
            .args(["--prefer-binary", "-r"])
            .arg(requirements);
        if let Some((url, _)) = index_url {
            c.args(["--index-url", url]);
        }
        c
    } else {
        let mut c = Command::new(managed);
        c.args([
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "--prefer-binary",
            "-r",
        ])
        .arg(requirements);
        if let Some((url, host)) = index_url {
            c.args(["-i", url, "--trusted-host", host]);
        }
        c
    };
    hide_window(&mut cmd);
    cmd.env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1");
    if clear_proxy {
        for key in [
            "http_proxy",
            "https_proxy",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "all_proxy",
            "ALL_PROXY",
        ] {
            cmd.env_remove(key);
        }
    }
    cmd.output().map_err(|e| format!("无法安装后端依赖：{e}"))
}
fn prepare_python_inner(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(bundled) = bundled_python(app) {
        if python_imports(&bundled) {
            emit_runtime_progress(app, "done", "已就绪内置 Python 运行环境", "");
            return Ok(());
        }
    }
    emit_runtime_progress(app, "detect", "正在检测 Python 运行环境…", "");
    let base = system_python().ok_or("未找到 Python 3.12 或 3.13 运行环境")?;
    let requirements = desktop_requirements(app)?;
    let venv = teams_root().join("runtime/venv");
    let managed = managed_python();
    if !managed.is_file() {
        emit_runtime_progress(app, "venv", "正在创建隔离的 Python 环境…", "");
        let mut cmd = Command::new(&base);
        hide_window(&mut cmd);
        let status = cmd
            .args(["-m", "venv"])
            .arg(&venv)
            .status()
            .map_err(|e| format!("无法创建 Python 环境：{e}"))?;
        if !status.success() || !managed.is_file() {
            return Err("无法创建 Python 环境。请安装官方 Python 3.13 后重试。".into());
        }
    }
    let uv = find_uv_binary();
    let cn = prefer_cn_mirrors(app);
    let attempts: Vec<(&str, Option<(&str, &str)>, bool)> = if cn {
        vec![
            (
                "阿里云镜像（直连）",
                Some(("https://mirrors.aliyun.com/pypi/simple/", "mirrors.aliyun.com")),
                true,
            ),
            (
                "清华镜像（直连）",
                Some((
                    "https://pypi.tuna.tsinghua.edu.cn/simple",
                    "pypi.tuna.tsinghua.edu.cn",
                )),
                true,
            ),
            ("PyPI 官方源", None, false),
        ]
    } else {
        vec![
            ("PyPI", None, false),
            (
                "Aliyun mirror",
                Some(("https://mirrors.aliyun.com/pypi/simple/", "mirrors.aliyun.com")),
                true,
            ),
        ]
    };
    let mut last_error = String::new();
    for (label, index, clear_proxy) in attempts {
        emit_runtime_progress(
            app,
            "install",
            &format!("正在通过 {label} 安装后端依赖…"),
            "",
        );
        let output = run_pip_attempt(uv.as_deref(), &managed, &requirements, index, clear_proxy)?;
        if output.status.success() && python_imports(&managed) {
            emit_runtime_progress(app, "done", "后端依赖安装完成", "");
            return Ok(());
        }
        let detail = output_tail(&output.stderr);
        if !detail.is_empty() {
            last_error = detail;
            emit_runtime_progress(
                app,
                "retry",
                &format!("{label} 安装未成功，准备尝试备用源…"),
                &last_error,
            );
        }
    }
    if last_error.is_empty() {
        Err("安装后端依赖失败，请检查网络连接后重试".into())
    } else {
        Err(format!("安装后端依赖失败。{last_error}"))
    }
}
#[tauri::command]
async fn prepare_python(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || prepare_python_inner(&app))
        .await
        .map_err(|e| e.to_string())?
}
const SQLITE_MIGRATION: &str = r#"import sqlite3,sys,os,tempfile,pathlib
src,dst=sys.argv[1:]
if not os.path.exists(dst):
 fd,tmp=tempfile.mkstemp(prefix='.database-migration-',dir=os.path.dirname(dst)); os.close(fd)
 try:
  s=sqlite3.connect(pathlib.Path(src).resolve().as_uri()+'?mode=ro',uri=True)
  d=sqlite3.connect(tmp); s.backup(d); d.close(); s.close(); os.chmod(tmp,0o600)
  try: os.link(tmp,dst)
  except FileExistsError: pass
 finally:
  if os.path.exists(tmp): os.unlink(tmp)
"#;
fn teams_root() -> PathBuf {
    home().join(".teams")
}
fn copy_missing(source: &Path, target: &Path) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }
    let info = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if info.file_type().is_symlink() {
        return Ok(());
    }
    if info.is_dir() {
        if target.exists()
            && !fs::symlink_metadata(target)
                .map_err(|e| e.to_string())?
                .is_dir()
        {
            return Err("Storage destination is not a directory".into());
        }
        fs::create_dir_all(target).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_missing(&entry.path(), &target.join(entry.file_name()))?;
        }
    } else if info.is_file() && !target.exists() {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut output = match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
        {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        let result = std::io::copy(
            &mut fs::File::open(source).map_err(|e| e.to_string())?,
            &mut output,
        );
        if let Err(error) = result {
            let _ = fs::remove_file(target);
            return Err(error.to_string());
        }
    }
    Ok(())
}
fn db_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("OPENAGENTS_DATABASE_PATH") {
        return Ok(path.into());
    }
    let root = teams_root();
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let destination = root.join("local-workspace.sqlite");
    if destination.exists() {
        return Ok(destination);
    }
    let legacy = if cfg!(target_os = "macos") {
        home().join("Library/Application Support/OpenAgents")
    } else if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA").ok_or("APPDATA unavailable")?).join("OpenAgents")
    } else {
        home().join(".config/OpenAgents")
    };
    for directory in [
        legacy,
        app.path().app_data_dir().map_err(|e| e.to_string())?,
        home().join(".openagents"),
    ] {
        let source = directory.join("local-workspace.sqlite");
        if source.exists() {
            // SQLite's backup API includes committed WAL data; never copy a live database file alone.
            let script = SQLITE_MIGRATION;
            let mut cmd = Command::new(launch_python(app));
            hide_window(&mut cmd);
            let status = cmd
                .args(["-c", script])
                .arg(&source)
                .arg(&destination)
                .env("PYTHONNOUSERSITE", "1")
                .env("PYTHONDONTWRITEBYTECODE", "1")
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Could not migrate the existing project database to .teams".into());
            }
            break;
        }
    }
    Ok(destination)
}
fn preferences_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = teams_root().join("preferences.json");
    let legacy = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("preferences.json");
    copy_missing(&legacy, &path)?;
    Ok(path)
}
fn prepare_storage(app: &tauri::AppHandle) -> Result<(), String> {
    // Node is only required to move an older Connector config. Skip spawning
    // Node on every subsequent boot once the migration marker is present.
    if !teams_root().join(".teams-migration-v1.json").exists() {
        if let Some(node) = resolve_node(app) {
            let migration = source(app, "agent-connector")?.join("src/storage-home.cjs");
            let mut cmd = command_for_node(&node);
            let status = cmd
                .arg(migration)
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Could not migrate local configuration to .teams. Close the previous Connector and retry.".into());
            }
        }
    }
    let files = teams_root().join("files");
    let marker = teams_root().join(".files-migrated-v1");
    if !marker.exists() {
        copy_missing(&PathBuf::from("/tmp/openagents_files"), &files)?;
        fs::write(marker, b"1").map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn healthy() -> bool {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(500))
        .build()
        .and_then(|c| c.get("http://127.0.0.1:18765/health").send())
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}
fn start_api_inner(app: &tauri::AppHandle, runtime: &Runtime) -> Result<(), String> {
    prepare_storage(app)?;
    if healthy() {
        return Ok(());
    }
    let mut services = runtime.services.lock().map_err(|e| e.to_string())?;
    if let Some(child) = services.api.as_mut() {
        if child.try_wait().map_err(|e| e.to_string())?.is_none() {
            return Err("本地 API 正在启动，请稍后重试".into());
        }
    }
    let backend = source(app, "backend")?;
    let database = db_path(app)?;
    let pycache_dir = teams_root().join("cache/pycache");
    let _ = fs::create_dir_all(&pycache_dir);
    let mut command = Command::new(launch_python(app));
    hide_window(&mut command);
    command
        .args([
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "0.0.0.0",
            "--port",
            "18765",
        ])
        .current_dir(&backend)
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONPYCACHEPREFIX", &pycache_dir)
        .env("PYTHONUTF8", "1")
        .env("DATABASE_URL", format!("sqlite:///{}", database.display()))
        .env("FILE_STORAGE_BACKEND", "local")
        .env(
            "FILE_STORAGE_PATH",
            std::env::var_os("FILE_STORAGE_PATH")
                .map(PathBuf::from)
                .unwrap_or_else(|| teams_root().join("files")),
        )
        .env("BACKGROUND_JOBS_ENABLED", "true")
        .env("LOCAL_LAN_GUARD", "1")
        .env("LOCAL_WORKSPACE_PORT", "18765")
        .env("FRONTEND_BASE_URL", "http://127.0.0.1:18765")
        .env("PUBLIC_API_BASE", "http://127.0.0.1:18765")
        .env(
            "CORS_ORIGINS",
            "http://127.0.0.1:1420,http://localhost:1420,tauri://localhost,http://tauri.localhost",
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    services.api = Some(
        command
            .spawn()
            .map_err(|e| format!("无法启动 Python API：{e}"))?,
    );
    drop(services);
    for _ in 0..250 {
        if healthy() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(80));
    }
    Err("本地 API 启动超时，请检查 Python 后端依赖".into())
}
#[tauri::command]
async fn start_api(app: tauri::AppHandle, state: State<'_, Runtime>) -> Result<(), String> {
    let handle = app.clone();
    let _ = state;
    tauri::async_runtime::spawn_blocking(move || {
        start_api_inner(&handle, &handle.state::<Runtime>())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn bridge(app: &tauri::AppHandle, action: &str, payload: Value) -> Result<Value, String> {
    let script = source(app, "agent-connector")?.join("src/desktop-bridge.cjs");
    let mut command = node_command(app);
    command
        .arg(script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动 Node.js Connector：{e}"))?;
    let pid = child.id();
    app.state::<Runtime>()
        .bridge_tasks
        .lock()
        .map_err(|e| e.to_string())?
        .push(pid);
    let mut stdin = child.stdin.take().ok_or("Connector stdin unavailable")?;
    let written = stdin
        .write_all(
            json!({"action":action,"payload":payload})
                .to_string()
                .as_bytes(),
        )
        .map_err(|e| e.to_string());
    drop(stdin);
    if let Err(error) = written {
        stop_child(&mut child);
        if let Ok(mut tasks) = app.state::<Runtime>().bridge_tasks.lock() {
            tasks.retain(|id| *id != pid);
        }
        return Err(error);
    }
    let result = child.wait_with_output();
    if let Ok(mut tasks) = app.state::<Runtime>().bridge_tasks.lock() {
        tasks.retain(|id| *id != pid);
    }
    let output = result.map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())
}
fn connector_pid_file() -> PathBuf {
    std::env::var_os("OPENAGENTS_DESKTOP_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| teams_root().join("desktop-local"))
        .join("daemon.pid")
}
fn pid_file_matches(path: &Path, expected_pid: u32) -> bool {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| text.trim().parse::<u32>().ok())
        .map(|pid| pid == expected_pid)
        .unwrap_or(false)
}
fn start_connector(app: &tauri::AppHandle, runtime: &Runtime) -> Result<(), String> {
    let status = bridge(app, "daemon-status", json!({}))?;
    if status["running"] == true {
        return Ok(());
    }
    let child_pid = {
        let mut services = runtime.services.lock().map_err(|e| e.to_string())?;
        let existing_pid = if let Some(existing) = services.connector.as_mut() {
            if existing.try_wait().map_err(|e| e.to_string())?.is_none() {
                Some(existing.id())
            } else {
                services.connector = None;
                None
            }
        } else {
            None
        };
        if let Some(pid) = existing_pid {
            pid
        } else {
            let script = source(app, "agent-connector")?.join("src/desktop-bridge.cjs");
            let mut command = node_command(app);
            command
                .args([script.to_string_lossy().as_ref(), "daemon"])
                .env("OPENAGENTS_ENDPOINT", "http://127.0.0.1:18765")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit());
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                command.process_group(0);
            }
            let child = command
                .spawn()
                .map_err(|e| format!("无法启动 Node.js Connector：{e}"))?;
            let pid = child.id();
            services.connector = Some(child);
            pid
        }
    };
    let pid_file = connector_pid_file();
    for _ in 0..50 {
        if pid_file_matches(&pid_file, child_pid) {
            return Ok(());
        }
        let exited = {
            let mut services = runtime.services.lock().map_err(|e| e.to_string())?;
            if let Some(child) = services.connector.as_mut() {
                if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                    services.connector = None;
                    true
                } else {
                    false
                }
            } else {
                true
            }
        };
        if exited {
            if bridge(app, "daemon-status", json!({}))?["running"] == true {
                return Ok(());
            }
            return Err("本机连接器启动失败，请检查 Node.js 环境".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if bridge(app, "daemon-status", json!({}))?["running"] == true {
        return Ok(());
    }
    Err("本机连接器启动超时，请重试".into())
}
#[tauri::command]
async fn connector(app: tauri::AppHandle, action: String, payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Runtime>();
        match action.as_str() {
            "start" => {
                start_connector(&app, &state)?;
                Ok(json!({"ok":true}))
            }
            "stop" => {
                let mut services = state.services.lock().map_err(|e| e.to_string())?;
                if let Some(mut child) = services.connector.take() {
                    stop_child(&mut child);
                    Ok(json!({"ok":true}))
                } else {
                    Err("连接器由其他进程启动，请在原启动位置停止它".into())
                }
            }
            "enable" => {
                let result = bridge(&app, &action, payload)?;
                start_connector(&app, &state)?;
                Ok(result)
            }
            "configure" => {
                let enabled = payload["enabled"].as_bool().unwrap_or(false);
                let result = bridge(&app, &action, payload)?;
                if enabled {
                    start_connector(&app, &state)?;
                }
                Ok(result)
            }
            "status" | "catalog" | "detail" | "install" | "models" | "probe" | "disable"
            | "rebind" | "changes" => bridge(&app, &action, payload),
            _ => Err("Unsupported connector action".into()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\"'\"'"))
}
#[tauri::command]
async fn connector_login(app: tauri::AppHandle, payload: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plan = bridge(&app, "login-plan", payload)?;
        let executable = plan["binary"].as_str().ok_or("未找到 CLI 命令")?;
        let directory = plan["directory"].as_str().ok_or("未找到工作目录")?;
        let args: Vec<&str> = plan["args"]
            .as_array()
            .ok_or("授权命令无效")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let folder = teams_root().join("cache/cli-login");
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let node_dir = launch_node(&app)
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            #[cfg(not(target_os = "macos"))]
            use std::os::unix::process::ExitStatusExt;
            let file = folder.join(format!("login-{stamp}.command"));
            let mut script = format!("#!/bin/sh\ncd {} || exit 1\n", shell_quote(directory));
            if let Some(dir) = node_dir.as_deref() {
                script.push_str(&format!(
                    "export PATH=\"${{PATH:+$PATH:}}\"{}\n",
                    shell_quote(dir.to_string_lossy().as_ref())
                ));
            }
            if let Some(variables) = plan["clearEnv"].as_array() {
                for name in variables.iter().filter_map(Value::as_str) {
                    if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                        script.push_str(&format!("unset {name}\n"));
                    }
                }
            }
            if let Some(env) = plan["env"].as_object() {
                for (name, value) in env {
                    if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                        script.push_str(&format!(
                            "export {name}={}\n",
                            shell_quote(value.as_str().unwrap_or(""))
                        ));
                    }
                }
            }
            script.push_str(&format!(
                "{} {}\nprintf '\\n授权流程结束，请返回 Cohort 重新检测。\\n'\nrm -- {}\n",
                shell_quote(executable),
                args.iter()
                    .map(|a| shell_quote(a))
                    .collect::<Vec<_>>()
                    .join(" "),
                shell_quote(file.to_string_lossy().as_ref())
            ));
            fs::write(&file, script).map_err(|e| e.to_string())?;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            let status = Command::new("open")
                .args(["-a", "Terminal"])
                .arg(&file)
                .status();
            #[cfg(not(target_os = "macos"))]
            let status = Command::new("x-terminal-emulator")
                .args(["-e", "/bin/sh"])
                .arg(&file)
                .spawn()
                .map(|_| std::process::ExitStatus::from_raw(0));
            if !status
                .map_err(|e| format!("无法打开授权终端：{e}"))?
                .success()
            {
                return Err("无法打开授权终端，请手动运行界面中的登录命令".into());
            }
        }
        #[cfg(windows)]
        {
            let quote = |v: &str| format!("'{}'", v.replace('\'', "''"));
            let file = folder.join(format!("login-{stamp}.ps1"));
            let mut script = format!("Set-Location -LiteralPath {}\n", quote(directory));
            if let Some(dir) = node_dir.as_deref() {
                script.push_str(&format!(
                    "$env:PATH = \"$env:PATH;\" + {}\n",
                    quote(dir.to_string_lossy().as_ref())
                ));
            }
            if let Some(variables) = plan["clearEnv"].as_array() {
                for name in variables.iter().filter_map(Value::as_str) {
                    if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                        script.push_str(&format!(
                            "Remove-Item Env:{name} -ErrorAction SilentlyContinue\n"
                        ));
                    }
                }
            }
            if let Some(env) = plan["env"].as_object() {
                for (name, value) in env {
                    if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                        script.push_str(&format!(
                            "$env:{name}={}\n",
                            quote(value.as_str().unwrap_or(""))
                        ));
                    }
                }
            }
            script.push_str(&format!(
                "& {} {}\nRead-Host '完成后返回 Cohort 重新检测'\n",
                quote(executable),
                args.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ")
            ));
            fs::write(&file, script).map_err(|e| e.to_string())?;
            Command::new("cmd")
                .args(["/C", "start", "", "powershell", "-NoProfile", "-File"])
                .arg(file)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
fn checked_path(root: &str, relative: &str) -> Result<PathBuf, String> {
    if root.is_empty() || !Path::new(root).is_absolute() {
        return Err("请选择绝对项目目录".into());
    }
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = fs::canonicalize(root.join(relative)).map_err(|e| e.to_string())?;
    if !path.starts_with(&root) {
        return Err("无法访问项目目录之外的文件".into());
    }
    Ok(simplify_windows_path(path))
}
#[derive(Serialize)]
struct FileEntry {
    name: String,
    path: String,
    directory: bool,
    size: u64,
    modified: u64,
}
#[tauri::command]
fn resolve_directory(path: String) -> Result<String, String> {
    if !Path::new(&path).is_absolute() {
        return Err("请选择绝对目录".into());
    }
    let path = simplify_windows_path(fs::canonicalize(path).map_err(|e| e.to_string())?);
    if !path.is_dir() {
        return Err("工作路径必须是目录".into());
    }
    Ok(path.to_string_lossy().into_owned())
}
#[tauri::command]
fn list_files(root: String, relative: String) -> Result<Vec<FileEntry>, String> {
    let path = checked_path(&root, &relative)?;
    let canonical_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let display_root = simplify_windows_path(canonical_root.clone());
    let mut rows = Vec::new();
    for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let canonical = match fs::canonicalize(entry.path()) {
            Ok(p) if p.starts_with(&canonical_root) => p,
            _ => continue,
        };
        let meta = fs::metadata(&canonical).map_err(|e| e.to_string())?;
        rows.push(FileEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: entry
                .path()
                .strip_prefix(&display_root)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/"),
            directory: meta.is_dir(),
            size: meta.len(),
            modified: meta
                .modified()
                .unwrap_or(SystemTime::now())
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        });
    }
    rows.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(rows)
}
#[tauri::command]
fn read_file(root: String, relative: String) -> Result<String, String> {
    let path = checked_path(&root, &relative)?;
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 2_000_000 {
        return Err("文件超过 2 MB，请使用本地编辑器打开".into());
    }
    fs::read_to_string(path).map_err(|_| "此文件无法作为文本预览".into())
}
#[tauri::command]
fn preferences(state: State<'_, Runtime>) -> Preferences {
    state.preferences.lock().unwrap().clone()
}
#[tauri::command]
fn set_preferences(
    app: tauri::AppHandle,
    state: State<'_, Runtime>,
    minimize_to_tray: bool,
) -> Result<(), String> {
    let mut guard = state.preferences.lock().map_err(|e| e.to_string())?;
    let mut value = guard.clone();
    value.minimize_to_tray = minimize_to_tray;
    let path = preferences_path(&app)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(path, serde_json::to_vec(&value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    *guard = value;
    Ok(())
}
fn tray_menu(
    app: &tauri::AppHandle,
    language: &str,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let zh = language == "zh-CN";
    let show = tauri::menu::MenuItem::with_id(
        app,
        "show",
        if zh {
            "打开 Cohort"
        } else {
            "Open Cohort"
        },
        true,
        None::<&str>,
    )?;
    let quit = tauri::menu::MenuItem::with_id(
        app,
        "quit",
        if zh { "退出" } else { "Quit" },
        true,
        None::<&str>,
    )?;
    tauri::menu::Menu::with_items(app, &[&show, &quit])
}
#[tauri::command]
fn set_language(
    app: tauri::AppHandle,
    state: State<'_, Runtime>,
    language: String,
) -> Result<(), String> {
    if language != "en" && language != "zh-CN" {
        return Err("Unsupported language".into());
    }
    let menu = tray_menu(&app, &language).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id("main-tray") {
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
    }
    let mut guard = state.preferences.lock().map_err(|e| e.to_string())?;
    let mut value = guard.clone();
    value.language = language;
    let path = preferences_path(&app)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(path, serde_json::to_vec(&value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    *guard = value;
    Ok(())
}
fn stop_child(child: &mut Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .args(["-TERM", "--", &format!("-{}", child.id())])
            .status();
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .status();
    }
    for _ in 0..20 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{}", child.id())])
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}
fn cleanup(runtime: &Runtime) {
    if let Ok(mut tasks) = runtime.bridge_tasks.lock() {
        for pid in tasks.drain(..) {
            #[cfg(unix)]
            {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &format!("-{pid}")])
                    .status();
            }
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .status();
            }
        }
    }

    if let Ok(mut services) = runtime.services.lock() {
        for child in [services.connector.take(), services.api.take()] {
            if let Some(mut child) = child {
                stop_child(&mut child);
            }
        }
    }
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .manage(Runtime::default())
        .invoke_handler(tauri::generate_handler![
            start_api,
            runtime_status,
            open_runtime_install,
            open_external_url,
            prepare_python,
            connector,
            connector_login,
            list_files,
            read_file,
            file_actions::file_path,
            file_actions::copy_file_path,
            file_actions::copy_text,
            file_actions::read_clipboard_text,
            file_actions::clipboard_image,
            file_actions::cache_remote_file,
            file_actions::file_applications,
            file_actions::system_file_action,
            resolve_directory,
            preferences,
            set_preferences,
            set_language,
            send_notification
        ])
        .setup(|app| {
            if let Ok(path) = preferences_path(app.handle()) {
                if let Ok(bytes) = fs::read(path) {
                    if let Ok(value) = serde_json::from_slice(&bytes) {
                        *app.state::<Runtime>().preferences.lock().unwrap() = value;
                    }
                }
            }
            let language = app
                .state::<Runtime>()
                .preferences
                .lock()
                .unwrap()
                .language
                .clone();
            let menu = tray_menu(app.handle(), &language)?;
            let icon = if cfg!(target_os = "macos") {
                tauri::include_image!("icons/tray-iconTemplate@2x.png")
            } else {
                tauri::include_image!("icons/tray-icon.png")
            };
            let tray = tauri::tray::TrayIconBuilder::with_id("main-tray");
            let tray = if cfg!(target_os = "macos") {
                tray.icon_templated(icon)
            } else {
                tray.icon(icon)
            };
            tray.tooltip("Cohort")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "quit" => app.exit(0),
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    _ => {}
                })
                .build(app)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                match start_api_inner(&handle, &handle.state::<Runtime>()) {
                    Ok(()) => {
                        let _ = handle.emit("api-ready", true);
                    }
                    Err(e) => {
                        eprintln!("{e}");
                        let _ = handle.emit("api-error", e);
                    }
                }
                // Agents only see a mention while their adapter is polling.
                // Quitting the app stops the connector; the next launch brings it back.
                match start_connector(&handle, &handle.state::<Runtime>()) {
                    Ok(()) => {
                        let _ = handle.emit("connector-ready", true);
                    }
                    Err(e) => {
                        eprintln!("{e}");
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window
                    .state::<Runtime>()
                    .preferences
                    .lock()
                    .unwrap()
                    .minimize_to_tray
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Unable to build Cohort")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                cleanup(&app.state::<Runtime>());
            }
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn blocks_path_escape() {
        let root = std::env::temp_dir().join(format!("oa-path-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        assert!(checked_path(root.to_str().unwrap(), "..").is_err());
        assert!(checked_path("", "anything").is_err());
        fs::remove_dir(root).unwrap();
    }
    #[test]
    #[cfg(unix)]
    fn stops_owned_process_group() {
        use std::os::unix::process::CommandExt;
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 30"]).process_group(0);
        let mut child = command.spawn().unwrap();
        stop_child(&mut child);
        assert!(child.try_wait().unwrap().is_some());
    }
    #[test]
    #[cfg(unix)]
    fn blocks_symlinks_outside_project() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("oa-symlink-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        symlink(std::env::temp_dir(), root.join("outside")).unwrap();
        assert!(checked_path(root.to_str().unwrap(), "outside").is_err());
        fs::remove_file(root.join("outside")).unwrap();
        fs::remove_dir(root).unwrap();
    }
    #[test]
    #[cfg(unix)]
    fn login_arguments_are_shell_data_not_commands() {
        let input = "name'; printf injected; # $(printf injected)";
        let output = Command::new("/bin/sh")
            .args(["-c", &format!("printf %s {}", shell_quote(input))])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8(output.stdout).unwrap(), input);
    }
    #[test]
    fn database_migration_preserves_wal_and_existing_destination() {
        let root = std::env::temp_dir().join(format!("teams-db-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let script = r#"import sqlite3,sys,subprocess,pathlib
root=pathlib.Path(sys.argv[1]); migration=sys.argv[2]
src=root/'old # db.sqlite'; dst=root/'new db.sqlite'
s=sqlite3.connect(src); s.execute('pragma journal_mode=wal'); s.execute('create table messages(body text)'); s.execute("insert into messages values ('preserved')"); s.commit()
assert pathlib.Path(str(src)+'-wal').exists()
subprocess.run([sys.executable,'-c',migration,str(src),str(dst)],check=True)
d=sqlite3.connect(dst); assert d.execute('select body from messages').fetchone()[0]=='preserved'; d.close()
s.execute("update messages set body='legacy changed'"); s.commit()
subprocess.run([sys.executable,'-c',migration,str(src),str(dst)],check=True)
d=sqlite3.connect(dst); assert d.execute('select body from messages').fetchone()[0]=='preserved'; d.close(); s.close()
"#;
        let status = Command::new(binary("python3", "OPENAGENTS_PYTHON"))
            .args(["-c", script])
            .arg(&root)
            .arg(SQLITE_MIGRATION)
            .status()
            .unwrap();
        let _ = fs::remove_dir_all(root);
        assert!(status.success());
    }
    #[test]
    fn storage_copy_preserves_existing_files() {
        let root = std::env::temp_dir().join(format!("teams-files-test-{}", std::process::id()));
        let source = root.join("old");
        let target = root.join("new");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::write(source.join("same"), b"old").unwrap();
        fs::write(target.join("same"), b"new").unwrap();
        fs::write(source.join("missing"), b"preserved").unwrap();
        copy_missing(&source, &target).unwrap();
        assert_eq!(fs::read(target.join("same")).unwrap(), b"new");
        assert_eq!(fs::read(target.join("missing")).unwrap(), b"preserved");
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn reads_runtime_versions() {
        assert_eq!(version_parts("Python 3.13.1"), Some((3, 13)));
        assert_eq!(version_parts("v22.12.0"), Some((22, 12)));
        assert_eq!(version_parts("no digits"), None);
        assert!(python_version_supported(3, 12));
        assert!(python_version_supported(3, 13));
        assert!(python_version_supported(3, 14));
        assert!(!python_version_supported(3, 11));
        assert!(!python_version_supported(3, 15));
    }
    #[test]
    fn matches_connector_pid_file() {
        let root = std::env::temp_dir().join(format!("teams-pid-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let pid_file = root.join("daemon.pid");
        assert!(!pid_file_matches(&pid_file, 12345));
        fs::write(&pid_file, "12345\n").unwrap();
        assert!(pid_file_matches(&pid_file, 12345));
        assert!(!pid_file_matches(&pid_file, 99999));
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn external_url_requires_https_without_whitespace() {
        assert_eq!(
            validate_https_url("https://github.com/anthropics/skills/tree/HEAD/skills/claude-api").unwrap(),
            "https://github.com/anthropics/skills/tree/HEAD/skills/claude-api"
        );
        assert!(validate_https_url("http://github.com/anthropics/skills").is_err());
        assert!(validate_https_url("javascript:alert(1)").is_err());
        assert!(validate_https_url("https://github.com/a b").is_err());
        assert!(validate_https_url("").is_err());
    }
    #[test]
    fn strips_windows_verbatim_prefix_for_drive_and_unc_paths() {
        assert_eq!(
            strip_windows_verbatim_str(
                r"\\?\D:\Program Files\AgentTeams\agent-connector\src\desktop-bridge.cjs"
            )
            .as_deref(),
            Some(r"D:\Program Files\AgentTeams\agent-connector\src\desktop-bridge.cjs")
        );
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\UNC\server\share\project\file.txt").as_deref(),
            Some(r"\\server\share\project\file.txt")
        );
        assert_eq!(
            strip_windows_verbatim_str(r"\\?\Volume{01234567-89ab-cdef}\foo"),
            None
        );
        assert_eq!(strip_windows_verbatim_str(r"D:\normal\path"), None);
        assert_eq!(strip_windows_verbatim_str("/Users/miller/project"), None);
        let too_long = format!(r"\\?\D:\{}", "a".repeat(250));
        assert_eq!(strip_windows_verbatim_str(&too_long), None);
    }
    #[test]
    fn appends_node_dir_to_path_without_duplicates() {
        let bundled = Path::new("/Applications/Cohort.app/Contents/Resources/runtime/node/bin");
        let existing = std::env::join_paths([Path::new("/usr/bin"), Path::new("/bin")]).unwrap();
        let updated = path_with_dir(Some(existing.as_os_str()), bundled).unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&updated).collect();
        assert_eq!(
            parts,
            vec![
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
                bundled.to_path_buf(),
            ]
        );
        let deduped = path_with_dir(Some(updated.as_os_str()), bundled).unwrap();
        assert_eq!(deduped, updated);
        let from_empty = path_with_dir(None, bundled).unwrap();
        assert_eq!(
            std::env::split_paths(&from_empty).collect::<Vec<_>>(),
            vec![bundled.to_path_buf()]
        );
    }
}
