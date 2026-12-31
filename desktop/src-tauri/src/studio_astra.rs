//! Local preferences only. No web API can select or launch an executable.
use crate::studio::{preferences, save_setting, service_command, ENABLED};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Settings {
    binary: Option<PathBuf>,
    automatic: bool,
    model: Option<String>,
    effort: Option<String>,
}

const MODELS: &[&str] = &[
    "gpt-6.3-astra",
    "gpt-5.5",
    "gpt-5.4",
    "gpt-5.4-mini",
    "gpt-5",
];
const EFFORTS: &[&str] = &["low", "medium", "high", "xhigh"];
const INVALID: &str = "Astra 设置无效，请恢复默认设置。";

impl Settings {
    fn validate(&self) -> Result<(), String> {
        if self
            .model
            .as_ref()
            .is_some_and(|m| !MODELS.contains(&m.as_str()))
            || self
                .effort
                .as_ref()
                .is_some_and(|e| !EFFORTS.contains(&e.as_str()))
            || self.binary.as_ref().is_some_and(|p| {
                self.automatic
                    || !p.is_absolute()
                    || !p
                        .file_name()
                        .and_then(|f| f.to_str())
                        .is_some_and(|n| n.eq_ignore_ascii_case("codex.exe"))
            })
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
    fn public(&self) -> Value {
        json!({"cli":if self.binary.is_some(){"manual"}else if self.automatic{"auto"}else{"startup"},
          "model":self.model,"effort":self.effort,"models":MODELS,
          "startupBinary":std::env::var_os("STUDIO_CODEX_BIN").is_some(),
          "startupModel":std::env::var_os("STUDIO_CODEX_MODEL").is_some()})
    }
}

#[tauri::command]
pub async fn studio_astra_settings(
    window: WebviewWindow,
    action: String,
    model: Option<String>,
    effort: Option<String>,
) -> Result<Value, String> {
    if !ENABLED || window.label() != "main" {
        return Err("仅桌面版可用。".into());
    }
    let file = preferences()?.join("astra.json");
    let selected = if action == "pick" {
        let Some(choice) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选用可信的 Codex CLI 程序 codex.exe")
            .add_filter("Codex CLI", &["exe"])
            .blocking_pick_file()
        else {
            return Ok(Value::Null);
        };
        let path = choice.into_path().map_err(|_| "请选择本机 codex.exe。")?;
        if !path.is_file()
            || !path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case("codex.exe"))
        {
            return Err("请选择官方 Codex CLI 的 codex.exe 文件。".into());
        }
        Some(path)
    } else {
        None
    };
    let mut config: Settings = if action == "reset" {
        Settings::default()
    } else {
        match std::fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| INVALID)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(_) => return Err("无法读取 Astra 设置。".into()),
        }
    };
    match action.as_str() {
        "read" | "reset" => {}
        "pick" | "auto" | "startup" => {
            config.binary = selected;
            config.automatic = action == "auto";
        }
        "save" => {
            config.model = model;
            config.effort = effort;
        }
        _ => return Err(INVALID.into()),
    }
    config.validate()?;
    if action != "read" {
        save_setting(&file, &serde_json::to_vec(&config).map_err(|_| INVALID)?)?
    }
    Ok(config.public())
}

static LOGIN: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub async fn studio_astra_connect(window: WebviewWindow, login: bool) -> Result<Value, String> {
    if !ENABLED || window.label() != "main" {
        return Err("仅桌面版可用。".into());
    }
    if login && LOGIN.swap(true, Ordering::AcqRel) {
        return Err("正在等待浏览器登录。".into());
    }
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let mut cmd = service_command()?;
        let res = cmd
            .arg(if login {
                "desktop-login"
            } else {
                "desktop-check"
            })
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .map_err(|_| "无法启动本机连接检查。")?;
        if !res.status.success() {
            return Err(if login {
                "未完成登录，请检查浏览器和 Codex CLI。"
            } else {
                "本机检查失败，请核对 Astra 设置。"
            }
            .into());
        }
        serde_json::from_slice(&res.stdout).map_err(|_| "无法读取本机检查结果。".into())
    })
    .await;
    if login {
        LOGIN.store(false, Ordering::Release)
    }
    result.map_err(|_| "本机检查中断。")?
}

#[test]
fn astra_config_limits_binary_and_never_returns_the_path() {
    let d = tempfile::tempdir().unwrap();
    let mut c = Settings {
        binary: Some(d.path().join("private/codex.exe")),
        ..Default::default()
    };
    assert!(c.validate().is_ok());
    assert!(!c.public().to_string().contains("private"));
    c.binary = Some(d.path().join("fake.exe"));
    assert!(c.validate().is_err());
    c.binary = None;
    c.model = Some("private".into());
    assert!(c.validate().is_err());
    c.model = None;
    c.effort = Some("other".into());
    assert!(c.validate().is_err());
    assert!(serde_json::from_str::<Settings>(r#"{"automatic":false,"token":"private"}"#).is_err());
}
