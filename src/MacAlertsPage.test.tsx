// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
import MacAlertsPage from "./MacAlertsPage";

const ordinary = {
  model: "MacTest0,0",
  version: "15.1",
  download: true,
  install: true,
  regular: null,
  major: null,
  deferred: 0,
  badge: true,
  legacy: false,
  unknown: false,
  agent: "off",
};
const deferred = {
  ...ordinary,
  regular: "2099-01-01T00:00:00.000Z",
  major: "2099-01-01T00:00:00.000Z",
  deferred: 2,
  badge: false,
  legacy: true,
};
const targets = [
  { alias: "local", label: "本机", model: "" },
  { alias: "studio", label: "工作室", model: ordinary.model },
];
const changes = () =>
  invoke.mock.calls.filter(([, args]) => args?.change).map(([, args]) => args);
beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  invoke.mockReset();
  invoke.mockImplementation(async (name, args) => {
    if (name === "mac_alert_targets") return targets;
    if (name !== "mac_alerts") throw Error(name);
    if (!args.change) return args.alias === "local" ? deferred : ordinary;
    if (args.change.action === "disable")
      return { ...ordinary, download: false, install: false };
    return args.change.action === "restore"
      ? ordinary
      : {
          ...deferred,
          legacy: false,
          agent: args.change.action === "watch" ? "on" : "off",
        };
  });
});
afterEach(cleanup);

describe("Mac 更新提醒", () => {
  it("关闭自动下载和安装要单独确认，只提交目标机并读回两项状态", async () => {
    const user = userEvent.setup();
    render(<MacAlertsPage />);
    await user.click(
      await screen.findByRole("button", { name: "调整自动下载和安装 工作室" }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("「工作室」的桌面");
    expect(screen.getByText("开启两项")).toBeDisabled();
    expect(changes()).toHaveLength(0);
    await user.click(screen.getByText("关闭两项"));
    expect(await screen.findByText("关闭 / 关闭")).toBeInTheDocument();
    expect(changes()).toEqual([
      {
        alias: "studio",
        change: {
          action: "disable",
          expected: ordinary,
          resetLegacy: false,
          refreshDock: false,
        },
      },
    ]);
    expect(screen.getByRole("article", { name: "工作室" })).toHaveTextContent(
      "由系统提醒",
    );
    await user.click(
      screen.getByRole("button", { name: "调整自动下载和安装 工作室" }),
    );
    expect(screen.getByText("关闭两项")).toBeDisabled();
    expect(screen.getByText("开启两项")).toBeEnabled();
  });
  it("逐台读取，取消不写，持续隐藏和刷新 Dock 需要主动选择", async () => {
    const user = userEvent.setup();
    render(<MacAlertsPage />);
    const button = await screen.findByRole("button", {
      name: "隐藏提示和红点",
    });
    expect(invoke.mock.calls.map(([, args]) => args?.alias)).toEqual([
      undefined,
      "local",
      "studio",
    ]);
    await user.click(button);
    expect(screen.getByRole("dialog")).toHaveAccessibleName(/工作室/);
    expect(screen.getByLabelText(/登录后持续隐藏/)).not.toBeChecked();
    expect(screen.getByLabelText(/立即刷新/)).not.toBeChecked();
    await user.click(screen.getByText("取消"));
    expect(changes()).toHaveLength(0);
    await user.click(button);
    await user.click(screen.getByLabelText(/登录后持续隐藏/));
    await user.click(screen.getByText("确认隐藏"));
    expect(await screen.findByText("已加载")).toBeInTheDocument();
    expect(changes()).toEqual([
      {
        alias: "studio",
        change: {
          action: "watch",
          expected: ordinary,
          refreshDock: false,
          resetLegacy: false,
        },
      },
    ]);
  });
  it("恢复时默认保留旧的全局角标设置", async () => {
    const user = userEvent.setup();
    render(<MacAlertsPage />);
    const local = within(await screen.findByRole("article", { name: "本机" }));
    await user.click(await local.findByRole("button", { name: "恢复提醒" }));
    expect(screen.getByLabelText(/旧的全局角标/)).not.toBeChecked();
    await user.click(screen.getByText("确认恢复"));
    expect(await local.findByText("由系统提醒")).toBeInTheDocument();
    expect(changes()).toEqual([
      {
        alias: "local",
        change: {
          action: "restore",
          expected: deferred,
          refreshDock: false,
          resetLegacy: false,
        },
      },
    ]);
  });
  it("读取失败可独立重试，写入冲突后重新读取且保留错误", async () => {
    const user = userEvent.setup();
    let offline = true;
    invoke.mockImplementation(async (name, args) => {
      if (name === "mac_alert_targets") return targets;
      if (args.alias === "local") return deferred;
      if (offline) throw Error("目标离线");
      if (args.change) throw Error("提醒设置已变化");
      return ordinary;
    });
    render(<MacAlertsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("目标离线");
    expect(screen.queryByText("隐藏提示和红点")).not.toBeInTheDocument();
    offline = false;
    await user.click(screen.getByRole("button", { name: "刷新 工作室" }));
    await user.click(await screen.findByText("隐藏提示和红点"));
    await user.click(screen.getByText("确认隐藏"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "提醒设置已变化",
    );
    expect(changes()[0].change.action).toBe("hide");
    expect(invoke).toHaveBeenLastCalledWith("mac_alerts", {
      alias: "studio",
      change: null,
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("搜索Mac"), "无此设备");
    expect(screen.getByText("没有符合筛选条件的记录")).toBeInTheDocument();
  });
});
