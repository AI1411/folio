import { expect, it } from "vitest";
import { getHighlighter } from "../highlighter";
import { lineNumbers } from "../lineNumbers";

it("色付けした行にも 1 からの行番号を持たせる", async () => {
  const hl = await getHighlighter();
  const root = document.createElement("div");
  root.innerHTML = hl.codeToHtml("a: 1\n\nb: 2", { lang: "yaml", theme: "folio-dark", transformers: [lineNumbers] });
  expect([...root.querySelectorAll(".line")].map((el) => el.getAttribute("data-number"))).toEqual(["1", "2", "3"]);
});
