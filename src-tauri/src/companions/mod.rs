//! The private source paths and SSH routing are local to the controller Mac.
//! Never accept a host, command, path or download URL from a workspace snapshot.
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::Manager;

type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PetDevice {
    alias: String,
    label: String,
    platform: String,
    #[serde(default)]
    error: bool,
    installed: Option<String>,
    running: Option<bool>,
    free: Option<u64>,
    token: Option<String>,
    program: Option<bool>,
    packs: Option<u32>,
    styles: Option<u32>,
    packs_bytes: Option<u64>,
    styles_bytes: Option<u64>,
}

#[derive(Deserialize, Serialize, Type)]
pub struct PetReport {
    latest: String,
    devices: Vec<PetDevice>,
    packs: u32,
    styles: u32,
}

#[derive(Deserialize, Serialize, Type)]
#[serde(deny_unknown_fields)]
pub struct PetChange {
    alias: String,
    token: String,
    program: bool,
    packs: bool,
    styles: bool,
}

fn run<T: serde::de::DeserializeOwned>(
    config: std::path::PathBuf,
    change: Option<PetChange>,
) -> Result<T> {
    if !cfg!(target_os = "macos") {
        return Err("请在控制端 Mac 上管理桌宠".into());
    }
    if !config.is_file() || config.is_symlink() {
        return Err("本机尚未配置 panepals.json，请在素材源所在 Mac 配置分发清单".into());
    }
    let request = serde_json::json!({
        "config":config,
        "change":change,
        "scripts":{"unix":include_str!("peer.py"),"windows":include_str!("peer.ps1")}
    });
    let mut child = std::process::Command::new("/usr/bin/python3")
        .args(["-I", "-B", "-c", include_str!("manager.py")])
        .env("PATH","/opt/homebrew/opt/openssl@3/bin:/usr/local/opt/openssl@3/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn().map_err(|_| "无法启动桌宠管理工具，请检查 Python 3")?;
    let written = serde_json::to_writer(child.stdin.take().unwrap(), &request);
    let output = child.wait_with_output().map_err(|_| "未收到桌宠检查结果")?;
    if !output.status.success() || written.is_err() {
        return Err("桌宠工具未完成，请检查控制端 Python 3 和 SSH 配置".into());
    }
    let result: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "桌宠检查响应无效")?;
    if let Some(error) = result.get("failure").and_then(|v| v.as_str()) {
        return Err(match error {
            "config" => "请核对控制端 panepals.json 中的路径和设备配置",
            "target" | "stale" => "设备、程序版本或素材有变化，请重新检查后确认",
            "source" => "本地素材不完整、格式不符或包含链接，已停止分发",
            "release" | "downgrade" => {
                "无法验证程序版本、SHA-256 或签名，已停止安装。请检查 gh 和 OpenSSL 3"
            }
            "space" => "目标磁盘空间不足，未开始传输",
            "unchanged" => "所选内容已经一致",
            "verify" | "restart" => "安装后的文件或原有运行状态未通过核验，请重新检查",
            "cleanup" => "无法确认目标临时目录已清理，请检查连接与安装状态",
            _ => "连接、传输或安装未完成，请重新检查设备及剩余空间",
        }
        .into());
    }
    serde_json::from_value(result).map_err(|_| "桌宠检查结果不完整".into())
}

#[tauri::command]
#[specta::specta]
pub async fn pet_report(app: tauri::AppHandle) -> Result<PetReport> {
    let config = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("panepals.json");
    tauri::async_runtime::spawn_blocking(move || run(config, None))
        .await
        .map_err(|_| "桌宠检查中断".to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn pet_install(app: tauri::AppHandle, change: PetChange) -> Result<PetDevice> {
    let config = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("panepals.json");
    tauri::async_runtime::spawn_blocking(move || run(config, Some(change)))
        .await
        .map_err(|_| "桌宠安装中断".to_string())?
}
