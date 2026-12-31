//! Local Studio edition. Only the embedded app may start its own child.
use super::Engine;
use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

pub const ENABLED: bool = option_env!("LAPIN_STUDIO_NODE").is_some();

#[derive(Default)]
pub struct ProjectSession(Mutex<Option<Session>>);

struct Session {
    child: Child,
    project: Option<(String, String, PathBuf)>, // address, name and original root
}

impl Drop for ProjectSession {
    fn drop(&mut self) {
        self.stop()
    }
}

impl ProjectSession {
    pub fn stop(&self) {
        // Do not block the desktop event loop if the user closes during a large
        // project verification. OS pipe closure handles that case on exit.
        let Ok(mut guard) = self.0.try_lock() else {
            return;
        };
        if let Some(Session { mut child, .. }) = guard.take() {
            // EOF is also delivered if the desktop process goes away unexpectedly.
            drop(child.stdin.take());
            for _ in 0..60 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub(crate) fn portable() -> bool {
    option_env!("LAPIN_STUDIO_NODE") == Some("portable")
}

pub(crate) fn preferences() -> Result<PathBuf, String> {
    let base = std::env::var_os("LAPIN_PROJECT_USER_DATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .ok_or("未找到用户配置目录。")?;
    let base = PathBuf::from(base);
    if !base.is_absolute() {
        return Err("用户目录必须是绝对路径。".into());
    }
    Ok(base.join(if portable() {
        "Lapin/Studio"
    } else {
        "Lapin/StudioDev"
    }))
}

pub(crate) fn save_setting(file: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = file.parent().ok_or("设置目录无效。")?;
    let error = |_| "无法保存设置，请检查用户目录权限。";
    std::fs::create_dir_all(parent).map_err(error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(bytes).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(file).map_err(|e| error(e.error))?;
    Ok(())
}

fn default_root() -> Result<PathBuf, String> {
    if !portable() {
        return option_env!("LAPIN_PROJECTS_ROOT")
            .map(PathBuf::from)
            .ok_or("未配置工程目录。".into());
    }
    Ok(
        PathBuf::from(std::env::var_os("USERPROFILE").ok_or("未找到用户目录。")?)
            .join("LapinProjects"),
    )
}

fn configured_root() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("LAPIN_PROJECTS_ROOT") {
        return Ok(path.into());
    }
    let settings = preferences()?.join("projects.txt");
    match std::fs::read_to_string(&settings) {
        Ok(path) => Ok(PathBuf::from(path.trim_start_matches('\u{feff}').trim())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => default_root(),
        Err(e) => Err(format!("无法读取工程目录配置。{}", e)),
    }
}

fn root() -> Result<PathBuf, String> {
    if !ENABLED {
        return Err("此构建未启用工程管理。".into());
    }
    let root = configured_root()?;
    if !root.is_absolute() {
        return Err("工程根目录必须是绝对路径。".into());
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}

fn apply_root(folder: &Path, settings: &Path) -> Result<(), String> {
    if !folder.is_absolute() || !folder.is_dir() || folder.join("project.lapinproj").exists() {
        return Err("请选择存放多个工程的上级文件夹，不要选单个工程。".into());
    }
    std::fs::read_dir(folder).map_err(|_| "无法读取该目录。")?;
    let text = folder.to_str().ok_or("无法识别目录名。")?;
    if text.trim() != text || text.contains(['\n', '\r']) {
        return Err("目录名无效。".into());
    }
    save_setting(settings, text.as_bytes())
}

#[tauri::command]
pub async fn studio_change_folder(
    window: tauri::WebviewWindow,
    reset: bool,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    if !ENABLED || window.label() != "main" || std::env::var_os("LAPIN_PROJECTS_ROOT").is_some() {
        return Err("工程目录由启动配置指定。".into());
    }
    let settings = preferences()?.join("projects.txt");
    if reset {
        let folder = default_root()?;
        std::fs::create_dir_all(&folder).map_err(|_| "无法创建默认目录。")?;
        apply_root(&folder, &settings)?;
    } else {
        let mut picker = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择工程根目录（不会移动已有工程）");
        if let Ok(folder) = configured_root() {
            if folder.is_dir() {
                picker = picker.set_directory(folder);
            }
        }
        let Some(file) = picker.blocking_pick_folder() else {
            return Ok(false);
        };
        apply_root(
            &file.into_path().map_err(|_| "请选择本机目录。")?,
            &settings,
        )?;
    }
    Ok(true)
}

fn valid(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && !name.ends_with('.')
        && name.len() <= 480
        && !name.contains(['/', '\\', ':', '\0'])
}

#[test]
fn folder_switch_preserves_projects_and_rejects_bad_roots() {
    let tmp = tempfile::tempdir().unwrap();
    let settings = tmp.path().join("profile/projects.txt");
    let old = tmp.path().join("工程 A");
    let new = tmp.path().join("其他位置");
    let project = old.join("North");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(project.join("project.lapinproj"), b"original").unwrap();
    apply_root(&old, &settings).unwrap();
    for bad in [&new, &project, Path::new("relative")] {
        assert!(apply_root(bad, &settings).is_err());
        assert_eq!(
            std::fs::read_to_string(&settings).unwrap(),
            old.to_str().unwrap()
        );
    }
    std::fs::create_dir(&new).unwrap();
    apply_root(&new, &settings).unwrap();
    assert_eq!(
        std::fs::read_to_string(&settings).unwrap(),
        new.to_str().unwrap()
    );
    assert_eq!(
        std::fs::read(project.join("project.lapinproj")).unwrap(),
        b"original"
    );
    assert!(!new.join("North").exists());
}

#[derive(Serialize, serde::Deserialize)]
pub struct OpenRequest {
    name: String,
    create: bool,
    template: Option<String>,
    folder: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct Library {
    folder: PathBuf,
    names: Vec<String>,
    request: Option<OpenRequest>,
    base: Option<String>,
    opened: Option<String>,
    #[serde(rename = "openedFolder")]
    opened_folder: Option<PathBuf>,
    #[serde(rename = "folderLocked")]
    folder_locked: bool,
    error: Option<String>,
    edition: &'static str,
}

#[tauri::command]
pub fn studio_library(session: State<'_, Arc<ProjectSession>>) -> Result<Library, String> {
    if !ENABLED {
        return Err("此构建未启用工程管理。".into());
    }
    let mut error = None;
    let folder = root().unwrap_or_else(|e| {
        error = Some(e);
        PathBuf::new()
    });
    let mut names = Vec::new();
    let items = if error.is_none() {
        std::fs::read_dir(&folder)
            .map_err(|e| error = Some(e.to_string()))
            .ok()
    } else {
        None
    };
    for item in items.into_iter().flatten().flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if valid(&name)
            && item.file_type().is_ok_and(|v| v.is_dir())
            && item.path().join("project.lapinproj").is_file()
        {
            names.push(name);
        }
    }
    names.sort();
    let session = session.0.lock().unwrap();
    let project = session.as_ref().and_then(|s| s.project.as_ref());
    // Only the first boot can consume a new-window request. Refreshing the
    // library (or the webview) must never replay a project creation.
    let request = if session.is_none() {
        std::env::args()
            .nth(1)
            .and_then(|arg| serde_json::from_str(arg.strip_prefix("--studio-request=")?).ok())
    } else {
        None
    };
    Ok(Library {
        request,
        folder,
        names,
        base: project.map(|p| p.0.clone()),
        opened: project.map(|p| p.1.clone()),
        opened_folder: project.map(|p| p.2.clone()),
        folder_locked: std::env::var_os("LAPIN_PROJECTS_ROOT").is_some(),
        error,
        edition: if portable() { "release" } else { "dev" },
    })
}

// Opening another project must not replace the editor, engine or project lock of this window.
#[tauri::command]
pub fn studio_home(request: Option<OpenRequest>) -> Result<(), String> {
    if !ENABLED {
        return Err("此构建未启用工程管理。".into());
    }
    let mut command = Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
    if let Some(request) = request {
        if !valid(&request.name) {
            return Err("工程名称无效。".into());
        }
        let json = serde_json::to_string(&request).map_err(|e| e.to_string())?;
        command.arg(format!("--studio-request={json}"));
    }
    command
        .env_remove("LAPIN_OPEN")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(serde::Deserialize)]
struct Ready {
    base: String,
    url: String,
}

pub(crate) fn service_command() -> Result<Command, String> {
    let mut command = if portable() {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let dir = exe.parent().ok_or("找不到安装目录。")?.join("runtime");
        for file in [
            "node.exe",
            "service/project.mjs",
            "dotnet/dotnet.exe",
            "engine/host/Lapin.Host.dll",
            "engine/product.json",
            "worker/Studio.Worker.dll",
            "engine/modules/scan/module.json",
        ] {
            if !dir.join(file).is_file() {
                return Err(format!("安装文件缺失，请重新解压完整发行包。{}", file));
            }
        }
        let mut cmd = Command::new(dir.join("node.exe"));
        cmd.current_dir(&dir)
            .arg(dir.join("service/project.mjs"))
            .env("LAPIN_STUDIO_PACKAGED", "1");
        cmd
    } else {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap();
        let mut cmd = Command::new(option_env!("LAPIN_STUDIO_NODE").ok_or("未配置 Node.js。")?);
        cmd.current_dir(repo)
            .args(["--experimental-strip-types", "studio/project.mjs"])
            .env_remove("LAPIN_STUDIO_PACKAGED");
        cmd
    };
    command.env("LAPIN_STUDIO_ASTRA_FILE", preferences()?.join("astra.json"));
    for key in [
        "LAPIN_STUDIO_DEV",
        "LAPIN_DEV_SLOT",
        "LAPIN_STUDIO_WORKER",
        "LAPIN_USER_DIR",
        "LAPIN_PRODUCT_FILE",
        "LAPIN_POINTCLOUD_CACHE",
        "NODE_OPTIONS",
        "NODE_PATH",
        "DOTNET_ROOT",
        "DOTNET_ROOT_X64",
        "DOTNET_ADDITIONAL_DEPS",
        "DOTNET_SHARED_STORE",
        "DOTNET_STARTUP_HOOKS",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    Ok(command)
}

fn launch(target: Option<&Path>, create: bool) -> Result<(Child, Ready), String> {
    let mut command = service_command()?;
    if let Some(dir) = target {
        command
            .arg(if create { "desktop-create" } else { "desktop" })
            .arg(dir);
    } else {
        command.arg("desktop-home");
    }
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let stderr = child.stderr.take().unwrap();
    let output = child.stdout.take().unwrap();
    let err = std::thread::spawn(move || {
        let mut last = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if !line.starts_with('(') {
                last = line.chars().take(320).collect()
            }
        }
        last
    });
    let mut pipe = BufReader::new(output);
    let mut first = String::new();
    let _ = pipe.read_line(&mut first);
    if let Ok(ready) = serde_json::from_str::<Ready>(&first) {
        if (if target.is_some() {
            ready.base.starts_with("http://127.0.0.1:")
        } else {
            ready.base.is_empty()
        }) && ready.url.starts_with("ws://127.0.0.1:")
        {
            std::thread::spawn(move || {
                let _ = std::io::copy(&mut pipe, &mut std::io::sink());
            });
            return Ok((child, ready));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    let message = err.join().unwrap_or_default();
    Err(if message.is_empty() {
        "工程服务启动失败，请检查本机运行环境。".into()
    } else {
        message
    })
}

#[tauri::command]
pub async fn studio_open(
    app: AppHandle,
    session: State<'_, Arc<ProjectSession>>,
    engine: State<'_, Arc<Engine>>,
    name: Option<String>,
    create: bool,
    expected_folder: Option<PathBuf>,
) -> Result<String, String> {
    let folder = if name.is_some() {
        root()?
    } else {
        PathBuf::new()
    };
    if name.is_some() && expected_folder.as_ref() != Some(&folder) {
        return Err("工程目录已更改，请刷新列表后重新选择。".into());
    }
    let target = if let Some(n) = &name {
        if !valid(n) {
            return Err("工程名称无效。".into());
        }
        let dir = folder.join(n);
        if !create && !dir.symlink_metadata().is_ok_and(|m| m.file_type().is_dir()) {
            return Err("请选择工程目录。".into());
        }
        Some(dir)
    } else if create {
        return Err("工程名称无效。".into());
    } else {
        None
    };
    let session = session.inner().clone();
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = session.0.lock().unwrap();
        if let Some(active) = state.as_ref() {
            if active.project.is_some() {
                return Err("此窗口已打开工程。".to_string());
            }
            if target.is_none() {
                return Ok(String::new());
            }
        }
        let (child, ready) = launch(target.as_deref(), create)?;
        let pid = child.id();
        engine.settle(Ok(ready.url));
        // Only retire the unbound home engine once opening has succeeded.
        // Dropping its stdin signals the owner, including on a window exit.
        if let Some(mut home) = state.replace(Session {
            child,
            project: name.map(|n| (ready.base.clone(), n, folder)),
        }) {
            drop(home.child.stdin.take());
            std::thread::spawn(move || {
                let _ = home.child.wait();
            });
        }
        drop(state);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(750));
            let mut guard = session.0.lock().unwrap();
            let Some(Session { child, .. }) = guard.as_mut() else {
                break;
            };
            if child.id() != pid {
                break;
            }
            if matches!(child.try_wait(), Ok(Some(_))) {
                let message = "工程服务已退出，请重新打开工程。";
                engine.settle(Err(message.into()));
                let _ = app.emit("engine-failed", message);
                break;
            }
        });
        Ok(ready.base)
    })
    .await
    .map_err(|e| e.to_string())?
}
