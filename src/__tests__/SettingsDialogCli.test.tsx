import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsDialog } from "../components/SettingsDialog";
import { useToastStore } from "../stores/toastStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function respond(installed: boolean, install: () => Promise<boolean>) {
  invoke.mockImplementation((command: string) =>
    command === "is_cli_installed" ? Promise.resolve(installed) : install()
  );
}

describe("設定の folio コマンド", () => {
  beforeEach(() => {
    invoke.mockReset();
    useToastStore.setState(useToastStore.getInitialState());
  });

  it("インストールすると、済みの表示に変わる", async () => {
    respond(false, () => Promise.resolve(true));
    render(<SettingsDialog onClose={() => {}} />);
    const button = await screen.findByRole("button", { name: "インストール" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("インストール済み")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("install_cli");
  });

  it("すでに入っていれば、ボタンを出さない", async () => {
    respond(true, () => Promise.resolve(true));
    render(<SettingsDialog onClose={() => {}} />);
    expect(await screen.findByText("インストール済み")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "インストール" })).toBeNull();
  });

  it.each([
    ["キャンセルしたら知らせずに戻る", () => Promise.resolve(false), 0],
    ["失敗したら理由を知らせる", () => Promise.reject("別のコマンドがあります"), 1],
  ])("%s", async (_name, install, toasts) => {
    respond(false, install);
    render(<SettingsDialog onClose={() => {}} />);
    const button = await screen.findByRole("button", { name: "インストール" });
    await vi.waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await vi.waitFor(() => expect(button).toBeEnabled());
    expect(useToastStore.getState().toasts).toHaveLength(toasts);
  });
});
