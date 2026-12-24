import { useEffect, useState } from "react";
import {
  ArrowDownToLine,
  CircleCheck,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { commands } from "./api";
import type {
  PetDevice_Serialize as Device,
  PetReport_Serialize as Report,
  PetChange,
} from "./bindings";
import { RecordList } from "./components/RecordList";
import { ModalFrame } from "./components/AssetEditor";
import "./CompanionsPage.css";

const platforms: Record<string, string> = {
  mac: "macOS",
  windows: "Windows",
  linux: "Linux",
};
const bytes = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GiB"
    : Math.ceil(n / 1024 ** 2) + " MiB";
const installed = (d: Device) =>
  d.installed === "?" ? "版本未知" : d.installed || "未安装";
const status = (d: Device, latest: string) => {
  if (d.error) return "检查失败";
  if (d.program || d.styles || d.packs) return "可更新";
  return d.installed === latest && latest ? "已是最新" : "版本待核对";
};
function Preview({
  device: d,
  latest,
  close,
  save,
}: {
  device: Device;
  latest: string;
  close: () => void;
  save: (value: PetChange) => Promise<void>;
}) {
  const [program, setProgram] = useState(Boolean(d.program));
  const [packs, setPacks] = useState(Boolean(d.packs));
  const [styles, setStyles] = useState(Boolean(d.styles));
  const [busy, setBusy] = useState(false);
  const total =
    (packs ? d.packsBytes || 0 : 0) + (styles ? d.stylesBytes || 0 : 0);
  const needed = 2 * total + (program ? 120 : 24) * 1024 ** 2;
  const low = (d.free || 0) <= needed;
  const cancel = () => {
    if (!busy) close();
  };
  return (
    <ModalFrame title={"更新与安装 · " + d.label} close={cancel}>
      <p>
        {platforms[d.platform]} · 当前{installed(d)} · 剩余 {bytes(d.free || 0)}
      </p>
      <label className="mac-choice">
        <input
          type="checkbox"
          checked={program}
          disabled={!d.program || busy}
          onChange={(e) => setProgram(e.target.checked)}
        />
        程序 {latest || "暂时无法查询正式版"}{" "}
        {d.installed === "?" && "· 无法确认已装版本，已阻止覆盖"}
      </label>
      <label className="mac-choice">
        <input
          type="checkbox"
          checked={packs}
          disabled={!d.packs || busy}
          onChange={(e) => setPacks(e.target.checked)}
        />
        基础形象 · {d.packs} 个差异文件
      </label>
      <label className="mac-choice">
        <input
          type="checkbox"
          checked={styles}
          disabled={!d.styles || busy}
          onChange={(e) => setStyles(e.target.checked)}
        />
        画风素材 · {d.styles} 个差异文件
      </label>
      <p className="pet-details">
        所选素材 {bytes(total)}，预计需要 {bytes(needed)}{" "}
        可用空间。按素材体积的两倍、24 MiB 临时空间及可选的 96 MiB
        程序空间预留。
      </p>
      {low && (
        <p role="alert" className="banner error">
          空间不足，请减少勾选或先释放目标磁盘空间。
        </p>
      )}
      <p>
        只向「{d.label}
        」安装。素材取自本地，替换勾选范围内有差异的同名文件，保留其他文件和用户设置。
        {d.running
          ? "桌宠将短暂退出并重新启动。"
          : "当前未检测到桌宠进程，安装后不会自动启动。"}
        请确认目标机没有需要保留的独立修改。
      </p>
      {busy && (
        <p role="status">
          正在校验、安装并回读。大文件传输可能需要几分钟，请保持应用和网络连接。
        </p>
      )}
      <div className="dialog-foot">
        <button disabled={busy} onClick={cancel}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy || low || !(program || packs || styles) || !d.token}
          onClick={() => {
            setBusy(true);
            void save({
              alias: d.alias,
              token: d.token!,
              program,
              packs,
              styles,
            });
          }}
        >
          {busy ? (
            <LoaderCircle className="spin" size={15} />
          ) : (
            <ArrowDownToLine size={15} />
          )}
          确认安装
        </button>
      </div>
    </ModalFrame>
  );
}

function Count({
  name,
  delta,
  total,
}: {
  name: string;
  delta: number | null;
  total: number;
}) {
  return (
    <div>
      <small>{name}</small>
      <span
        className={"mac-tip" + (delta === 0 ? " mac-quiet" : "")}
        tabIndex={0}
        data-tip={
          "本地源共 " +
          total +
          " 个文件。逐文件对比相对路径和 SHA-256，缺失或哈希不同计入待同步。目标机额外文件保留。"
        }
      >
        {delta === 0 ? (
          <>
            <CircleCheck size={13} /> 一致
          </>
        ) : (
          delta + " 待同步"
        )}
      </span>
    </div>
  );
}

export default function CompanionsPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<Device | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    setMessage("");
    Promise.resolve().then(async () => {
      if (!active) return;
      try {
        const next = await commands.pet_report();
        if (active) setReport(next);
      } catch (e) {
        if (active) {
          setReport(null);
          setError(String(e));
        }
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [refresh]);
  async function save(change: PetChange) {
    setMessage("");
    setError("");
    try {
      const row = await commands.pet_install(change);
      setReport(
        (r) =>
          r && {
            ...r,
            devices: r.devices.map((d) => (row.alias === d.alias ? row : d)),
          },
      );
      setMessage(row.label + " · 已回读所选程序或素材，校验通过。");
    } catch (e) {
      setError(selected?.label + " · " + String(e));
      setReport(
        (r) =>
          r && {
            ...r,
            devices: r.devices.map((d) =>
              d.alias === change.alias ? { ...d, error: true } : d,
            ),
          },
      );
    } finally {
      setSelected(null);
    }
  }
  return (
    <div className="pets-page">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>
              <ShieldCheck size={17} />
              PanePals {report?.latest && "· " + report.latest}
            </h2>
            <p>
              {report
                ? "本地素材源包含 " +
                  report.packs +
                  " 个基础文件、" +
                  report.styles +
                  " 个画风文件"
                : "只读取当前控制端配置的设备和素材源"}
            </p>
          </div>
          <button disabled={loading} onClick={() => setRefresh((i) => i + 1)}>
            <RefreshCw className={loading ? "spin" : ""} size={15} />
            重新检查
          </button>
        </div>
        {error && (
          <div className="banner error" role="alert">
            {error}
          </div>
        )}
        {message && (
          <div className="mac-notice" role="status">
            {message}
          </div>
        )}
        {loading ? (
          <div role="status" className="list-empty">
            <LoaderCircle size={17} className="spin" />{" "}
            正在检查正式版、逐台比对素材…
          </div>
        ) : (
          report && (
            <>
              {!report.latest && (
                <div className="banner error">
                  未能获取正式版。仍可核对和同步本地素材。
                </div>
              )}
              <RecordList
                listKey="pet-devices"
                label="桌宠设备"
                items={report.devices}
                search={(d) =>
                  [
                    d.label,
                    d.alias,
                    platforms[d.platform],
                    d.installed,
                    status(d, report.latest),
                  ].join(" ")
                }
                sortFields={[
                  { key: "name", label: "设备", value: (d) => d.label },
                  {
                    key: "version",
                    label: "程序版本",
                    value: (d) => d.installed || "",
                  },
                  {
                    key: "files",
                    label: "待同步数",
                    value: (d) => (d.packs || 0) + (d.styles || 0),
                  },
                  {
                    key: "space",
                    label: "剩余空间",
                    value: (d) => d.free || 0,
                  },
                ]}
                dimensions={[
                  {
                    key: "platform",
                    label: "系统",
                    value: (d) => platforms[d.platform],
                  },
                  {
                    key: "status",
                    label: "状态",
                    value: (d) => status(d, report.latest),
                  },
                ]}
                empty="没有配置桌宠设备"
              >
                {(rows) =>
                  rows.map((d) => (
                    <article
                      className="pet-device"
                      key={d.alias}
                      aria-label={d.label}
                    >
                      <div>
                        <strong>{d.label}</strong>
                        <small>
                          {platforms[d.platform]} ·{" "}
                          {d.alias === "local" ? "本机" : "SSH"}
                        </small>
                      </div>
                      {d.error ? (
                        <span role="alert" className="pet-failure">
                          检查失败或状态已变化，请检查设备连接后重新检查。
                        </span>
                      ) : (
                        <>
                          <div>
                            <small>已装程序</small>
                            {installed(d)}{" "}
                            <span className="pet-muted">
                              · {d.running ? "运行中" : "未运行"}
                            </span>
                          </div>
                          <Count
                            name="基础形象"
                            delta={d.packs}
                            total={report.packs}
                          />
                          <Count
                            name="画风素材"
                            delta={d.styles}
                            total={report.styles}
                          />
                          <div>
                            <small>剩余空间</small>
                            {bytes(d.free || 0)}
                          </div>
                          <button
                            className={
                              status(d, report.latest) === "可更新"
                                ? "primary"
                                : ""
                            }
                            disabled={status(d, report.latest) !== "可更新"}
                            onClick={() => setSelected(d)}
                          >
                            {status(d, report.latest) === "可更新"
                              ? "更新与安装"
                              : status(d, report.latest)}
                          </button>
                        </>
                      )}
                    </article>
                  ))
                }
              </RecordList>
            </>
          )
        )}
      </section>
      <p className="mac-explain">
        程序只从 GitHub
        正式版或已校验的本地缓存取得。素材只在本机和选定设备间直接传输，不进
        GitHub、云同步或台账。待同步数包含缺失或内容不同的文件，检查不会自动安装。
      </p>
      {selected && report && (
        <Preview
          device={selected}
          latest={report.latest}
          close={() => setSelected(null)}
          save={save}
        />
      )}
    </div>
  );
}
