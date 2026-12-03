import { describe, expect, it } from "vitest";
import { resolveToolComments, rewriteToolComment } from "../../src/engine/parser/toolComments";
import { tokenizeProgram } from "../../src/engine/parser/tokenizer";

const resolve = (source: string, machine: "mill" | "lathe" = "mill") =>
  resolveToolComments(tokenizeProgram(source), machine, "haas", {});

describe("tool comments", () => {
  it("creates a complete tool from a plain-language callout with inch fractions", () => {
    const result = resolve('G20\n(T3 1/4" flat end mill, stickout 1 in, flute length 1/2 in, holder 1.25 in)');
    expect(result.drafts).toEqual([]);
    expect(result.tools[3]).toMatchObject({
      type: "flat_endmill", diameter: 6.35, stickout: 25.4, fluteLength: 12.7, holderDiameter: 31.75,
    });
  });

  it("asks for the dimensions required by the declared type and leaves ordinary comments alone", () => {
    const result = resolve("G21\n; T3 6 mm drill, stickout 22\n(T3 change after roughing)");
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toMatchObject({
      id: 3, lineNumber: 2, missing: ["fluteLength", "holderDiameter", "taperAngleDeg"],
      values: { type: "drill", diameter: 6, stickout: 22 },
    });
  });

  it("asks for an explicit unit when neither the comment nor the program gives one", () => {
    const result = resolve("(T3 flat end mill diameter 6 stickout 22 flute length 12 holder 20)");
    expect(result.drafts[0].missing).toEqual(["diameter", "fluteLength", "stickout", "holderDiameter"]);
    expect(result.drafts[0].message).toMatch(/units/i);
  });

  it("keeps a leading decimal point and reads CAM diameter and corner-radius words", () => {
    const result = resolve("G20\n(T3 .25 flat end mill flute .5 stickout 1 holder 1.5)\nG21\n(T4 D=10 CR=1 bull end mill flute 12 stickout 20 holder 28)");
    expect(result.drafts).toEqual([]);
    expect(result.tools[3].diameter).toBe(6.35);
    expect(result.tools[4]).toMatchObject({ diameter: 10, cornerRadius: 1 });
  });

  it("maps a Haas lathe T0101 declaration to tool 1 and requests insert geometry", () => {
    const result = resolve("G21\n(@tool T0101 od turn diameter 12 holder 25 stickout 40 flute length 20)", "lathe");
    expect(result.drafts[0]).toMatchObject({ id: 1, missing: ["cornerRadius", "isoQuadrant"] });
  });

  it("reports conflicting duplicate comments without changing the tool table", () => {
    const result = resolve("G21\n(T3 6 mm flat end mill, flute 10, stickout 20, holder 30)\n; T3 8 mm flat end mill");
    expect(result.tools).toEqual({});
    expect(result.drafts.map((draft) => draft.conflict)).toEqual(["duplicate", "duplicate"]);
  });

  it("requires an explicit choice when the comment conflicts with an existing tool", () => {
    const source = "G21\n(T3 flat end mill diameter 6 flute 10 stickout 20 holder 30)";
    const table = resolve(source).tools;
    const revised = source.replace("diameter 6", "diameter 8");
    const conflict = resolveToolComments(tokenizeProgram(revised), "mill", "haas", table);
    expect(conflict.drafts[0]).toMatchObject({ conflict: "table", differences: ["diameter"] });
    const changed = rewriteToolComment(revised, conflict.drafts[0], "@tool T3 override flat end mill diameter 8 flute 10 stickout 20 holder 30");
    expect(resolveToolComments(tokenizeProgram(changed), "mill", "haas", table).tools[3].diameter).toBe(8);
    expect(table[3].diameter).toBe(6);
  });

  it("rewrites only the selected comment, preserving motion and CRLF", () => {
    const source = "G21\r\nG0 X5 (note) (T3 6 mm drill) ; preserve this\r\nM30";
    const [draft] = resolve(source).drafts;
    expect(rewriteToolComment(source, draft, "@note T3 6 mm drill"))
      .toBe("G21\r\nG0 X5 (note) (@note T3 6 mm drill) ; preserve this\r\nM30");
  });
});
