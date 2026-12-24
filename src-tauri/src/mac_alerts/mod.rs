//! Per-user macOS update reminders. Neither inventory records nor the webview can
//! provide SSH commands, host options or new destinations.
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{collections::HashSet, path::Path};
use tauri::Manager;

type Result<T> = std::result::Result<T, String>;
const TARGET_FILE: &str = "mac-update-targets.json";

#[derive(Debug, Serialize, Deserialize, Type)]
#[serde(deny_unknown_fields)]
pub struct AlertTarget {
    alias: String,
    label: String,
    model: String,
}

#[derive(Debug, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
enum AgentState {
    Off,
    On,
    Pending,
    Conflict,
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct AlertStatus {
    model: String,
    version: String,
    download: Option<bool>,
    install: Option<bool>,
    regular: Option<String>,
    major: Option<String>,
    deferred: u8,
    badge: bool,
    legacy: bool,
    unknown: bool,
    agent: AgentState,
}

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
enum AlertAction {
    Hide,
    Watch,
    Restore,
    Enable,
    Disable,
}

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AlertChange {
    action: AlertAction,
    expected: AlertStatus,
    reset_legacy: bool,
    refresh_dock: bool,
}

fn targets(dir: &Path) -> Result<Vec<AlertTarget>> {
    let mut list = vec![AlertTarget {
        alias: "local".into(),
        label: "本机".into(),
        model: String::new(),
    }];
    let bytes = match std::fs::read(dir.join(TARGET_FILE)) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(list),
        Err(_) => return Err("无法读取本机 Mac 清单".into()),
    };
    let remotes: Vec<AlertTarget> =
        serde_json::from_slice(&bytes).map_err(|_| format!("请检查 {TARGET_FILE} 的 JSON 格式"))?;
    let mut seen = HashSet::from(["local".to_string()]);
    for entry in remotes {
        let alias = &entry.alias;
        if !alias.starts_with(|c: char| c.is_ascii_alphabetic())
            || alias.len() > 64
            || !alias
                .bytes()
                .all(|v| v.is_ascii_alphanumeric() || matches!(v, b'-' | b'_'))
            || !seen.insert(alias.to_ascii_lowercase())
            || !entry.model.starts_with("Mac")
            || !entry.model.contains(',')
            || !entry
                .model
                .bytes()
                .all(|v| v.is_ascii_alphanumeric() || v == b',')
            || entry.label.trim().is_empty()
            || entry.label.chars().any(char::is_control)
        {
            return Err(format!(
                "请检查 {TARGET_FILE} 中的 SSH 别名、重复项、名称或机型"
            ));
        }
        list.push(entry);
    }
    Ok(list)
}

#[tauri::command]
#[specta::specta]
pub fn mac_alert_targets(app: tauri::AppHandle) -> Result<Vec<AlertTarget>> {
    if !cfg!(target_os = "macos") {
        return Ok(vec![]);
    }
    targets(&app.path().app_data_dir().map_err(|e| e.to_string())?)
}

#[tauri::command]
#[specta::specta]
pub async fn mac_alerts(
    app: tauri::AppHandle,
    alias: String,
    change: Option<AlertChange>,
) -> Result<AlertStatus> {
    let target = mac_alert_targets(app)?
        .into_iter()
        .find(|t| t.alias == alias)
        .ok_or("此设备不在本机的 Mac 清单中")?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || mac::execute(&target, change.as_ref()))
            .await
            .map_err(|_| "读取 Mac 更新提醒失败".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (target, change);
        Err("仅支持 macOS 桌面端".into())
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    const SOURCE: &str = concat!(
        "ObjC.import('Foundation');\n",
        include_str!("preferences.js"),
        "\n",
        include_str!("automatic.js"),
        "\n",
        include_str!("controller.js"),
        "\n"
    );

    fn invoke(alias: &str, script: String, timeout: Duration) -> Result<String> {
        let mut command = if alias == "local" {
            let mut c = Command::new("/usr/bin/osascript");
            c.args(["-l", "JavaScript", "-"]);
            c
        } else {
            let mut c = Command::new("/usr/bin/ssh");
            c.args([
                "-T",
                "-oBatchMode=yes",
                "-oStrictHostKeyChecking=yes",
                "-oConnectTimeout=5",
                "-oClearAllForwardings=yes",
                "-oForwardAgent=no",
                "-oForwardX11=no",
                "-oPermitLocalCommand=no",
                "-oRemoteCommand=none",
                "-oControlPath=none",
                "--",
                alias,
                "/usr/bin/osascript -l JavaScript -",
            ]);
            c
        };
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动 macOS 提醒工具")?;
        let mut stdin = child.stdin.take().unwrap();
        thread::spawn(move || {
            let _ = stdin.write_all(script.as_bytes());
        });
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if start.elapsed() < timeout => {
                    thread::sleep(Duration::from_millis(40));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("操作超时，结果未知。请重新读取该 Mac".into());
                }
            }
        }
        let output = child.wait_with_output().map_err(|_| "未收到提醒状态")?;
        if output.status.code() == Some(255) {
            return Err("SSH 连接失败，请检查网络、已验证的主机密钥和免交互登录".into());
        }
        if !output.status.success() || output.stdout.len() > 4096 {
            return Err("Mac 无法运行提醒工具，请检查当前用户的权限".into());
        }
        String::from_utf8(output.stdout).map_err(|_| "Mac 响应格式异常".into())
    }

    pub(super) fn execute(
        target: &AlertTarget,
        change: Option<&AlertChange>,
    ) -> Result<AlertStatus> {
        let request = serde_json::json!({"model":target.model, "change":change});
        let script = format!(
            r#"{SOURCE}
function run() {{
  try {{ return JSON.stringify(controller({request})); }}
  catch (e) {{ return JSON.stringify({{error: String(e.message)}}); }}
}}
"#
        );
        let timeout = match change.map(|c| &c.action) {
            Some(AlertAction::Enable | AlertAction::Disable) => 135,
            _ => 15,
        };
        let response = invoke(&target.alias, script, Duration::from_secs(timeout))?;
        let json: serde_json::Value = serde_json::from_str(&response)
            .map_err(|_| "无法识别 Mac 返回的状态，请检查 SSH 启动消息")?;
        if let Some(error) = json.get("error") {
            return Err(match error.as_str().unwrap_or_default() {
                "model" => "机型与本机清单不符，已停止操作",
                "session" => "无法确认当前 macOS 用户",
                "login" => "请先在目标 Mac 登录对应用户的桌面，再重新操作",
                "authorization" => "目标 Mac 未完成管理员授权或写入失败，请核对当前开关",
                "stale" => "提醒设置已变化，请重新确认",
                "format" => "系统偏好格式无法识别，未覆盖原值",
                "conflict" => "同名登录任务来源不明，未改动",
                "agent" => "登录任务调整失败，请检查目标 Mac 的「登录项与扩展」并刷新状态",
                "dock" => "偏好已回读，但程序坞未刷新。可在下次登录时查看",
                "verify" => "写入后状态与预期不符，请刷新检查",
                _ => "无法读写用户提醒偏好，请检查权限并刷新状态",
            }
            .into());
        }
        serde_json::from_value(json).map_err(|_| "提醒状态不完整".into())
    }
    #[test]
    fn isolated_preferences_preserve_non_update_badges_and_install_policy() {
        let dir = super::tests::sandbox();
        let root = serde_json::to_string(&dir).unwrap();
        let script = format!(
            "{SOURCE}\nconst sandbox = {root};\n{}",
            include_str!("fixture.js")
        );
        let result = invoke("local", script, Duration::from_secs(15));
        std::fs::remove_dir_all(dir).unwrap();
        assert_eq!(result.unwrap().trim(), "ok");
    }

    #[test]
    fn read_local_status_and_reject_wrong_model() {
        let mut local = AlertTarget {
            alias: "local".into(),
            label: String::new(),
            model: String::new(),
        };
        let status = execute(&local, None).unwrap();
        assert!(!status.version.is_empty());
        local.model = "MacTest0,0".into();
        assert!(execute(&local, None).unwrap_err().contains("机型"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn sandbox() -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ssot-alerts-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn only_local_and_explicit_non_duplicate_aliases() {
        let dir = sandbox();
        assert_eq!(targets(&dir).unwrap().len(), 1);
        let save = |aliases: &[&str]| {
            let entries = aliases
                .iter()
                .map(|a| serde_json::json!({"alias":a,"model":"MacTest0,0","label":"测试"}))
                .collect::<Vec<_>>();
            std::fs::write(dir.join(TARGET_FILE), serde_json::to_vec(&entries).unwrap()).unwrap();
            targets(&dir)
        };
        assert_eq!(save(&["studio-a"]).unwrap().len(), 2);
        for invalid in ["LOCAL", "--option", "a b", "a;tool", "a@b", "*", "a/b", ""] {
            assert!(save(&[invalid]).is_err());
        }
        assert!(save(&["studio", "Studio"]).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
