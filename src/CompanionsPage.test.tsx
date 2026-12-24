// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
import CompanionsPage from "./CompanionsPage";
const device = {
  alias: "studio",
  label: "工作室",
  platform: "mac",
  installed: "1.0.0",
  running: true,
  token: "checked",
  free: 1024 ** 3,
  program: true,
  packs: 0,
  styles: 8,
  stylesBytes: 200000,
};
const report = {
  latest: "1.1.0",
  packs: 10,
  styles: 12,
  devices: [
    device,
    { ...device, alias: "desk", label: "书房", platform: "linux", free: 128 },
  ],
};
beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  invoke.mockReset().mockImplementation(async (name) => {
    if (name === "pet_report") return report;
    if (name === "pet_install") return { ...device, styles: 0 };
    throw Error(name);
  });
});
afterEach(cleanup);
describe("桌宠管理", () => {
  it("初次只检查，素材单独更新只传已核对设备的选择和校验标识", async () => {
    const user = userEvent.setup();
    render(<CompanionsPage />);
    const row = within(await screen.findByRole("article", { name: "工作室" }));
    await user.click(row.getByText("更新与安装"));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(/基础形象 ·/)).toBeDisabled();
    await user.click(screen.getByLabelText(/程序 1.1.0/));
    await user.click(screen.getByText("确认安装"));
    expect(await screen.findByRole("status")).toHaveTextContent("校验通过");
    expect(invoke).toHaveBeenLastCalledWith("pet_install", {
      change: {
        alias: "studio",
        token: "checked",
        program: false,
        packs: false,
        styles: true,
      },
    });
    expect(row.getAllByText("一致")).toHaveLength(2);
  });
  it("空间不足阻止安装，不影响其他设备筛选", async () => {
    const user = userEvent.setup();
    render(<CompanionsPage />);
    const row = within(await screen.findByRole("article", { name: "书房" }));
    await user.click(row.getByText("更新与安装"));
    expect(screen.getByRole("alert")).toHaveTextContent("空间不足");
    expect(screen.getByText("确认安装")).toBeDisabled();
    await user.click(screen.getByText("取消"));
    await user.type(screen.getByLabelText("搜索桌宠设备"), "工作室");
    expect(screen.queryByText("书房")).not.toBeInTheDocument();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
