import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useSearchStore } from "../../stores/searchStore";
import { TextViewer } from "./TextViewer";

let text = "";
let truncated = false;
vi.mock("../../lib/textCommands", () => ({
  readText: async () => ({ text, encoding: "UTF-8", truncated, size: text.length }),
}));

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  truncated = false;
  text = "10:00 INFO start\nERROR user 1\n  at f\nERROR user 2\n";
  act(() => useSearchStore.getState().close());
});

it("まとめた件数を出し、元の行へ移り、追記で件数が変わる", async () => {
  const { rerender } = render(<TextViewer filePath="/a.log" />);
  fireEvent.click(await screen.findByRole("button", { name: "まとめる" }));
  fireEvent.change(screen.getByLabelText("表示するレベル"), { target: { value: "error" } });
  expect(screen.getByText("2 件")).toBeInTheDocument();
  expect(screen.getByText("1 種類")).toBeInTheDocument();

  text += "ERROR user 3\n";
  rerender(<TextViewer filePath="/a.log" reloadCount={1} />);
  fireEvent.click(await screen.findByText("3 件"));
  fireEvent.click(screen.getByText("4 行目"));
  await waitFor(() => expect(screen.getByTestId("text-viewer-body")).toBeInTheDocument());
  expect(document.querySelector("[data-target-line]")?.textContent).toBe("ERROR user 2");
});

it("大きなログでは、一部だけの件数だと知らせる", async () => {
  truncated = true;
  render(<TextViewer filePath="/a.log" />);
  fireEvent.click(await screen.findByRole("button", { name: "まとめる" }));
  expect(screen.getByText(/件数と時刻も、この範囲だけ/)).toBeInTheDocument();
  // 末尾から読んだときは行番号が無いが、その行の本文へは移れる
  fireEvent.click(screen.getByRole("button", { name: "末尾を表示" }));
  fireEvent.click(await screen.findByText("2 件"));
  await waitFor(() => expect(screen.queryByText(/行目$/)).toBeNull());
  fireEvent.click(screen.getByText("ERROR user 2"));
  await waitFor(() => expect(screen.getByTestId("text-viewer-body")).toBeInTheDocument());
});
