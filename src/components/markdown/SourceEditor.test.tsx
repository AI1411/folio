import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { SourceEditor } from "./SourceEditor";

describe("SourceEditor", () => {
  it("renders textarea with provided content", () => {
    render(<SourceEditor content="# Hello World" onChange={vi.fn()} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("# Hello World");
  });

  it("calls onChange when content is modified", () => {
    const onChange = vi.fn();
    render(<SourceEditor content="" onChange={onChange} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "# Updated" } });
    expect(onChange).toHaveBeenCalledWith("# Updated");
  });

  it("sets spellCheck attribute to false", () => {
    render(<SourceEditor content="" onChange={vi.fn()} />);
    const textarea = screen.getByRole("textbox");
    expect(textarea.getAttribute("spellcheck")).toBe("false");
  });
});

describe("SourceEditor の検索の目印", () => {
  it("一致した箇所に目印を付け、いまの一致を区別する", () => {
    render(
      <SourceEditor
        content={"folio と folio\n"}
        onChange={() => {}}
        matches={[{ start: 0, end: 5 }, { start: 8, end: 13 }]}
        currentMatch={1}
      />
    );
    const marks = screen.getByTestId("source-matches").querySelectorAll("mark");
    expect(Array.from(marks, (m) => m.textContent)).toEqual(["folio", "folio"]);
    expect(marks[0]).not.toHaveAttribute("data-current");
    expect(marks[1]).toHaveAttribute("data-current");
  });
});
