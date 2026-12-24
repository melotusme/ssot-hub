import { useEffect, useState } from "react";
import {
  BellOff,
  Settings2,
  Check,
  Info,
  LoaderCircle,
  Monitor,
  RefreshCw,
} from "lucide-react";
import { commands } from "./api";
import type {
  AlertTarget,
  AlertStatus_Serialize as Status,
  AlertChange,
} from "./bindings";
import { ModalFrame } from "./components/AssetEditor";
import { RecordList } from "./components/RecordList";
import "./MacAlertsPage.css";

type Row = AlertTarget & {
  status?: Status;
  loading?: boolean;
  error?: string;
};
type Selection = {
  target: AlertTarget;
  status: Status;
  mode: "restore" | "hide" | "automatic";
};
const agents = {
  off: "关闭",
  on: "已加载",
  pending: "待加载",
  conflict: "同名任务冲突",
};
function promptState(row: Row) {
  if (row.loading) return "读取中";
  if (!row.status) return "读取失败";
  return ["由系统提醒", "部分延后", "已延后"][row.status.deferred];
}
function badgeState(status: Status) {
  if (status.unknown) return "格式未知";
  if (status.badge) return "检测到更新角标";
  if (status.legacy) return "已有全局设置";
  return "未见更新角标";
}
function switchLabel(value: boolean | null) {
  return value == null ? "未知" : value ? "开启" : "关闭";
}
function policyLabel(status: Status) {
  return switchLabel(status.download) + " / " + switchLabel(status.install);
}
function dates(status: Status) {
  const day = (value: string | null) => value?.slice(0, 10) ?? "无记录";
  return (
    "常规更新 " +
    day(status.regular) +
    " · 大版本升级 " +
    day(status.major) +
    "（UTC）"
  );
}

function Confirmation({
  selection: { target, status, mode },
  close,
  save,
}: {
  selection: Selection;
  close: () => void;
  save: (change: AlertChange) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [refreshDock, setRefreshDock] = useState(false);
  const [resetLegacy, setResetLegacy] = useState(false);
  const watching = status.agent !== "off";
  const [watch, setWatch] = useState(watching);
  const restore = mode === "restore";
  const noChange = restore && !watching && !status.deferred && !resetLegacy;
  const cancel = () => {
    if (!busy) close();
  };
  if (mode === "automatic") {
    const apply = (action: "enable" | "disable") => {
      setBusy(true);
      void save({
        action,
        expected: status,
        resetLegacy: false,
        refreshDock: false,
      });
    };
    return (
      <ModalFrame title={"自动下载与安装 · " + target.label} close={cancel}>
        <p>
          {target.alias === "local" ? "本机" : "远程 Mac · " + target.alias} ·
          macOS {status.version}
          <br />
          自动下载已设为「{switchLabel(status.download)}」，自动安装已设为「
          {switchLabel(status.install)}」。
        </p>
        <p>
          两项设置对这台 Mac
          的所有用户生效。关闭后仍可手动检查和安装更新，不会清除已下载的文件，也不会取消已安排的更新。此处不改动提醒、系统数据文件或安全响应设置。
        </p>
        <p role="status" className="mac-auth">
          {busy ? "等待授权和回读。" : ""}请在
          {target.alias === "local" ? "本机" : "「" + target.label + "」的桌面"}
          完成 macOS 管理员授权。
        </p>
        <div className="dialog-foot">
          {busy && <LoaderCircle className="spin" size={16} />}
          <button disabled={busy} onClick={cancel}>
            取消
          </button>
          <button
            disabled={
              busy || (status.download === true && status.install === true)
            }
            onClick={() => apply("enable")}
          >
            开启两项
          </button>
          <button
            className="primary"
            disabled={
              busy || (status.download === false && status.install === false)
            }
            onClick={() => apply("disable")}
          >
            关闭两项
          </button>
        </div>
      </ModalFrame>
    );
  }
  return (
    <ModalFrame
      title={
        (restore ? "恢复升级提醒" : "隐藏升级提示和红点") + " · " + target.label
      }
      close={cancel}
    >
      <p>
        {target.alias === "local" ? "本机" : "远程 Mac · " + target.alias} ·{" "}
        {status.model} · macOS {status.version}
        <br />
        {dates(status)}
      </p>
      {restore ? (
        <>
          <p>
            清除上面所有设在未来的提醒日期，包括之前手动延后的日期。
            {watching && "同时卸载 SSOT Hub 的持续隐藏任务。"}macOS
            会在下次检查后决定何时再次提醒。
          </p>
          {status.legacy && (
            <label className="mac-choice">
              <input
                type="checkbox"
                checked={resetLegacy}
                onChange={(e) => setResetLegacy(e.target.checked)}
              />
              同时清除旧的全局角标设置。这也可能让与更新无关的红点重新出现。
            </label>
          )}
        </>
      ) : (
        <>
          <p>
            把尚未延后的两类提醒日期设为 2099 年 1 月 1
            日，清除系统设置中已识别的更新角标。已延后的日期保留。系统仍可能重新显示提醒。
          </p>
          <label className="mac-choice">
            <input
              type="checkbox"
              checked={watch}
              onChange={(e) => setWatch(e.target.checked)}
            />
            登录后持续隐藏
          </label>
          <p className="mac-choice-note">
            {watch
              ? "在目标 Mac 安装当前用户的登录任务。登录时及每 15 分钟重新检查一次，退出 SSOT Hub 后仍生效。"
              : watching
                ? "保存后移除当前登录任务，本次仍会隐藏提醒。"
                : "只处理这一次，不添加后台任务。"}
          </p>
        </>
      )}
      <label className="mac-choice">
        <input
          type="checkbox"
          checked={refreshDock}
          onChange={(e) => setRefreshDock(e.target.checked)}
        />
        立即刷新目标 Mac 的程序坞（Dock 将短暂消失并重新启动）
      </label>
      <p className="mac-choice-note">
        不勾选时，缓存的角标可能要到重新登录后才刷新。此操作不会更改系统更新策略。
      </p>
      <div className="dialog-foot">
        <button disabled={busy} onClick={cancel}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy || noChange}
          onClick={() => {
            setBusy(true);
            void save({
              action: restore ? "restore" : watch ? "watch" : "hide",
              expected: status,
              resetLegacy,
              refreshDock,
            });
          }}
        >
          {busy && <LoaderCircle size={15} className="spin" />}
          {restore ? "确认恢复" : "确认隐藏"}
        </button>
      </div>
    </ModalFrame>
  );
}

export default function MacAlertsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [generation, setGeneration] = useState(0);
  const [listing, setListing] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Selection | null>(null);
  const update = (alias: string, patch: Partial<Row>) => {
    setRows((items) =>
      items.map((row) => (row.alias === alias ? { ...row, ...patch } : row)),
    );
  };
  async function read(alias: string, previousError = "") {
    update(alias, { loading: true, error: previousError, status: undefined });
    try {
      const status = await commands.mac_alerts(alias, null);
      update(alias, { status, loading: false });
    } catch (e) {
      update(alias, {
        loading: false,
        error: [previousError, String(e)].filter(Boolean).join(" · "),
      });
    }
  }
  useEffect(() => {
    let current = true;
    setListing(true);
    setNotice("");
    setError("");
    setRows([]);
    commands
      .mac_alert_targets()
      .then((targets) => {
        if (!current) return;
        setRows(targets.map((t) => ({ ...t, loading: true })));
        setListing(false);
        for (const target of targets) void read(target.alias);
      })
      .catch((e) => {
        if (current) {
          setError(String(e));
          setListing(false);
        }
      });
    return () => {
      current = false;
    };
  }, [generation]);

  const busy = listing || rows.some((r) => r.loading);
  async function save(change: AlertChange) {
    if (!selected) return;
    const { alias, label } = selected.target;
    setNotice("");
    try {
      const status = await commands.mac_alerts(alias, change);
      update(alias, { status, error: "" });
      setNotice(
        label +
          " · " +
          (change.action === "disable" || change.action === "enable"
            ? "已回读自动下载 / 安装，当前为 " + policyLabel(status)
            : change.action === "restore"
              ? "已回读恢复后的偏好"
              : "已回读隐藏后的偏好") +
          (status.agent === "pending"
            ? "。登录任务尚未加载，请在目标 Mac 登录后复查。"
            : ""),
      );
    } catch (e) {
      await read(alias, String(e));
    } finally {
      setSelected(null);
    }
  }
  return (
    <div className="mac-alerts">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              <Monitor size={17} />
              我的 Mac
            </h2>
            <p>点击自动下载与安装状态可更改设置。打开页面只读取状态。</p>
          </div>
          <button disabled={busy} onClick={() => setGeneration((g) => g + 1)}>
            <RefreshCw size={15} className={busy ? "spin" : ""} />
            刷新全部
          </button>
        </div>
        {error && (
          <div role="alert" className="banner error">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="mac-notice">
            <Check size={15} />
            {notice}
          </div>
        )}
        <RecordList
          listKey="mac-update-alerts"
          label="Mac"
          items={rows}
          search={(r) =>
            [
              r.alias,
              r.label,
              r.status?.model,
              r.status?.version,
              promptState(r),
              r.status && policyLabel(r.status),
            ].join(" ")
          }
          sortFields={[
            { key: "device", label: "设备", value: (r) => r.label },
            {
              key: "version",
              label: "系统版本",
              value: (r) => r.status?.version || "",
            },
            {
              key: "automatic",
              label: "自动下载",
              value: (r) => (r.status ? policyLabel(r.status) : ""),
            },
            { key: "prompts", label: "升级提示", value: promptState },
            {
              key: "agent",
              label: "持续隐藏",
              value: (r) => (r.status ? agents[r.status.agent] : ""),
            },
          ]}
          dimensions={[
            {
              key: "automatic",
              label: "自动下载",
              value: (r) =>
                r.status ? switchLabel(r.status.download) : "未读取",
            },
            { key: "prompts", label: "提示状态", value: promptState },
            {
              key: "scope",
              label: "连接方式",
              value: (r) => (r.alias === "local" ? "本机" : "SSH"),
            },
          ]}
          empty={listing ? "正在读取设备清单…" : "没有可管理的 Mac"}
        >
          {(page) =>
            page.map((row) => {
              const s = row.status;
              const conflict = s?.agent === "conflict";
              return (
                <article
                  key={row.alias}
                  aria-label={row.label}
                  className="mac-device"
                >
                  <div className="mac-device-grid">
                    <div className="mac-name">
                      <strong>{row.label}</strong>
                      <small>
                        {row.alias === "local"
                          ? s?.model
                          : "SSH · " + row.alias}
                        {s && " · macOS " + s.version}
                      </small>
                    </div>
                    {s ? (
                      <>
                        <button
                          className="mac-auto"
                          aria-label={"调整自动下载和安装 " + row.label}
                          onClick={() =>
                            setSelected({
                              target: row,
                              status: s,
                              mode: "automatic",
                            })
                          }
                        >
                          <span>
                            <small>自动下载 / 安装</small>
                            {policyLabel(s)}
                          </span>
                          <Settings2 size={15} />
                        </button>
                        <div>
                          <small>升级提示</small>
                          <span
                            className={
                              "mac-tip" + (s.deferred === 2 ? " mac-quiet" : "")
                            }
                            tabIndex={0}
                            data-tip={dates(s)}
                          >
                            {promptState(row)}
                          </span>
                        </div>
                        <div>
                          <small>系统设置红点</small>
                          <span
                            className="mac-tip"
                            tabIndex={0}
                            data-tip={
                              s.legacy
                                ? "检测到旧的全局角标覆盖，恢复时可单独选择清除。"
                                : "仅读取软件更新角标记录。其他设置的红点和程序坞缓存仍可能可见。"
                            }
                          >
                            {badgeState(s)}
                          </span>
                        </div>
                        <div>
                          <small>持续隐藏</small>
                          <span
                            className="mac-tip"
                            tabIndex={0}
                            data-tip={
                              s.agent === "pending"
                                ? "登录任务文件已存在，尚未加载。请在目标 Mac 登录并检查登录项。"
                                : "当前用户的登录任务每 15 分钟检查一次。已加载仅表示系统已登记任务。"
                            }
                          >
                            {agents[s.agent]}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="mac-wait">
                        {row.loading && (
                          <LoaderCircle size={15} className="spin" />
                        )}
                        {promptState(row)}
                      </div>
                    )}
                    <div className="mac-controls">
                      {s && (
                        <>
                          <button
                            disabled={
                              conflict ||
                              (!s.deferred && !s.legacy && s.agent === "off")
                            }
                            onClick={() =>
                              setSelected({
                                target: row,
                                status: s,
                                mode: "restore",
                              })
                            }
                          >
                            恢复提醒
                          </button>
                          <button
                            className={s.deferred === 2 ? "" : "primary"}
                            disabled={conflict || s.unknown}
                            onClick={() =>
                              setSelected({
                                target: row,
                                status: s,
                                mode: "hide",
                              })
                            }
                          >
                            <BellOff size={14} />
                            {s.deferred === 2 ? "隐藏设置" : "隐藏提示和红点"}
                          </button>
                        </>
                      )}
                      <button
                        className="icon-button"
                        aria-label={"刷新 " + row.label}
                        disabled={row.loading}
                        onClick={() => {
                          setNotice("");
                          void read(row.alias);
                        }}
                      >
                        <RefreshCw size={15} />
                      </button>
                    </div>
                  </div>
                  {row.error && <p role="alert">{row.error}</p>}
                  {conflict && (
                    <p role="alert">
                      同名登录任务来源不明，为保留原任务已暂停提醒设置。
                    </p>
                  )}
                </article>
              );
            })
          }
        </RecordList>
      </section>
      <div className="mac-explain">
        <Info size={16} />
        <p>
          手动打开「软件更新」时，macOS
          仍可能列出可用版本。关闭自动下载不会移除这张卡片。“已延后”表示常规更新与大版本升级的提醒日期都在未来。红点状态来自系统偏好，实际显示还受程序坞缓存影响。macOS
          可能重写这些偏好，已有通知、重要安全提醒和受管理设备的强制提示仍可能出现。
        </p>
      </div>
      {selected && (
        <Confirmation
          selection={selected}
          close={() => setSelected(null)}
          save={save}
        />
      )}
    </div>
  );
}
