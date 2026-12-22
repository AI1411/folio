import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ContextMenu } from "../components/ContextMenu";

afterEach(() => vi.restoreAllMocks());

describe("ContextMenu", () => {
  const open = (x: number, y: number) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 200, height: 90 } as DOMRect);
    render(<ContextMenu x={x} y={y} items={[{ label: "a", onClick: () => {} }]} onClose={() => {}} />);
    return screen.getByRole("menu").style;
  };

  it("クリックした位置に開く", () => {
    expect(open(10, 20)).toMatchObject({ left: "10px", top: "20px" });
  });

  it("画面の端では、はみ出さない位置にずらす", () => {
    const style = open(window.innerWidth - 5, window.innerHeight - 5);
    expect(style).toMatchObject({
      left: `${window.innerWidth - 200}px`,
      top: `${window.innerHeight - 90}px`,
    });
  });
});
