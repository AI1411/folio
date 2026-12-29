import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePdfStore } from "../../../stores/pdfStore";
import { PdfViewer } from "../PdfViewer";

vi.mock("../PdfCanvas", () => ({ PdfCanvas: () => null }));
vi.mock("../ThumbnailSidebar", () => ({ ThumbnailSidebar: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve("[]")) }));
vi.mock("../../../lib/pdfLib", () => ({
  loadPdfDocument: () =>
    Promise.resolve({
      numPages: 5,
      destroy: vi.fn(),
      getPage: () => Promise.resolve({ getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }) }),
    }),
  extractPdfInfo: () => Promise.resolve({ page_count: 5, outlines: [] }),
}));

const state = () => usePdfStore.getState().tabs.p;
let scroller: HTMLElement;

async function open(displayMode: "single" | "continuous", scrollHeight: number) {
  usePdfStore.setState({ tabs: {} });
  usePdfStore.getState().initTab("p");
  usePdfStore.getState().setDisplayMode("p", displayMode);
  usePdfStore.getState().setCurrentPage("p", 3);
  const { container } = render(<PdfViewer tabId="p" filePath="/a.pdf" />);
  await waitFor(() => expect(state().pdfDocument).not.toBeNull());
  scroller = container.querySelector<HTMLElement>("[data-place-scroll]")!;
  Object.defineProperties(scroller, { scrollHeight: { value: scrollHeight }, clientHeight: { value: 500 } });
  scroller.scrollTo = ((o: ScrollToOptions) => (scroller.scrollTop = o.top!)) as typeof scroller.scrollTo;
  scroller.scrollBy = ((o: ScrollToOptions) => (scroller.scrollTop += o.top!)) as typeof scroller.scrollBy;
  return container;
}
const press = (key: string, more = {}) => act(() => void fireEvent.keyDown(window, { key, ...more }));

describe("PDF のキー操作", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("続けて表示しているときは、↑↓ とスペースで少しずつ動き、ページは変えない", async () => {
    await open("continuous", 5000);
    press("ArrowDown");
    expect(scroller.scrollTop).toBe(60);
    press(" ");
    expect(scroller.scrollTop).toBe(510);
    press(" ", { shiftKey: true });
    press("ArrowUp");
    expect(scroller.scrollTop).toBe(0);
    expect(state().currentPage).toBe(3);
    press("ArrowRight");
    expect(state().currentPage).toBe(4);
    press("ArrowDown", { metaKey: true });
    expect(scroller.scrollTop).toBe(5000);
  });

  it("1 ページずつの表示では、下端まで来てから次のページへ移る", async () => {
    await open("single", 540);
    press("ArrowDown");
    expect(state().currentPage).toBe(3);
    scroller.scrollTop = 40;
    press("ArrowDown", { repeat: true }); // 押し続けて端に着いたときは止まる
    expect(state().currentPage).toBe(3);
    press("ArrowDown");
    expect(state().currentPage).toBe(4);
    press("End");
    expect(state().currentPage).toBe(5);
    press("ArrowDown");
    expect(state().currentPage).toBe(5);
  });

  it("⌘[ のように組み合わせたキーと、入力欄の中のキーでは動かない", async () => {
    const container = await open("continuous", 5000);
    press("ArrowRight", { metaKey: true });
    press("ArrowDown", { altKey: true });
    container.querySelector("input")!.focus();
    press("ArrowDown");
    expect([scroller.scrollTop, state().currentPage]).toEqual([0, 3]);
  });

  it("倍率を変えると、ページの枠も同時に変わる", async () => {
    const container = await open("continuous", 5000);
    const frame = container.querySelector<HTMLElement>('[data-pdf-page="0"] > div')!;
    await waitFor(() => expect(frame.style.height).toBe("1200px"));
    act(() => usePdfStore.getState().setZoom("p", 2));
    expect(frame.style.height).toBe("2400px");
  });
});
