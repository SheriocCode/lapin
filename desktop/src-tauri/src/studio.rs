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
    project: Option<(String, String)>, // service address and name, absent for native home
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

fn configured_root() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("LAPIN_PROJECTS_ROOT") {
        return Ok(path.into());
    }
    if !portable() {
        return option_env!("LAPIN_PROJECTS_ROOT")
            .map(PathBuf::from)
            .ok_or("未配置工程目录。".into());
    }
    let settings = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("未找到用户配置目录。")?)
        .join("Lapin/Studio/projects.txt");
    match std::fs::read_to_string(&settings) {
        Ok(path) => Ok(PathBuf::from(path.trim_start_matches('\u{feff}').trim())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PathBuf::from(
            std::env::var_os("USERPROFILE").ok_or("未找到用户目录。")?,
        )
        .join("LapinProjects")),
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

fn valid(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && !name.ends_with('.')
        && name.len() <= 480
        && !name.contains(['/', '\\', ':', '\0'])
}

#[derive(Serialize, serde::Deserialize)]
pub struct OpenRequest {
    name: String,
    create: bool,
    template: Option<String>,
}

#[derive(Serialize)]
pub struct Library {
    folder: PathBuf,
    names: Vec<String>,
    request: Option<OpenRequest>,
    base: Option<String>,
    opened: Option<String>,
    edition: &'static str,
}

#[tauri::command]
pub fn studio_library(session: State<'_, Arc<ProjectSession>>) -> Result<Library, String> {
    let folder = root()?;
    let mut names = Vec::new();
    for item in std::fs::read_dir(&folder)
        .map_err(|e| e.to_string())?
        .flatten()
    {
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
        std::env::args().nth(1)
            .and_then(|arg| serde_json::from_str(arg.strip_prefix("--studio-request=")?).ok())
    } else {
        None
    };
    Ok(Library {
        request,
        folder,
        names,
        base: project.map(|(base, _)| base.clone()),
        opened: project.map(|(_, name)| name.clone()),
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
    command.env_remove("LAPIN_OPEN")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(serde::Deserialize)]
struct Ready {
    base: String,
    url: String,
}

fn launch(target: Option<&Path>, create: bool) -> Result<(Child, Ready), String> {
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
) -> Result<String, String> {
    let folder = root()?;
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
            project: name.map(|n| (ready.base.clone(), n)),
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
