import { describe, expect, it } from "vitest";
import { tokenizeProgram } from "../../src/engine/parser/tokenizer";

describe("tokenizeProgram", () => {
  it("strips paren and semicolon comments cleanly and preserves comment text", () => {
    const src = [
      "%",
      "O0001 (MAIN PART)",
      "N10 G90 G21 G17 G54 ; setup line",
      "G0 X10. (move x) Y-5.5 ; trailing comment",
      "(semi ; inside parens stays one comment)",
    ].join("\n");

    const blocks = tokenizeProgram(src);
    expect(blocks).toHaveLength(5);

    expect(blocks[0].isPercent).toBe(true);
    expect(blocks[0].isEmpty).toBe(false);

    expect(blocks[1].programNumber).toBe(1);
    expect(blocks[1].comments).toEqual(["MAIN PART"]);

    expect(blocks[2].blockNumber).toBe(10);
    expect(blocks[2].comments).toEqual(["setup line"]);
    expect(blocks[2].words.map((w) => `${w.letter}${w.value}`)).toEqual([
      "G90",
      "G21",
      "G17",
      "G54",
    ]);

    expect(blocks[3].comments).toEqual(["move x", "trailing comment"]);
    expect(blocks[3].words).toEqual([
      { letter: "G", value: 0, rawValue: "0" },
      { letter: "X", value: 10, rawValue: "10." },
      { letter: "Y", value: -5.5, rawValue: "-5.5" },
    ]);

    expect(blocks[4].comments).toEqual(["semi ; inside parens stays one comment"]);
    expect(blocks[4].words).toEqual([]);
    expect(blocks[4].isEmpty).toBe(true);
  });

  it("parses compact blocks, decimal G-codes, leading dots, and preserves rawValue", () => {
    const src = [
      "g90.1 g54.1 p1",
      "G01X.5Y-.25F+120.",
      "T0101 M08",
      "G76 P010060 Q100 R0.05",
    ].join("\n");

    const blocks = tokenizeProgram(src);
    expect(blocks[0].words).toEqual([
      { letter: "G", value: 90.1, rawValue: "90.1" },
      { letter: "G", value: 54.1, rawValue: "54.1" },
      { letter: "P", value: 1, rawValue: "1" },
    ]);

    expect(blocks[1].words).toEqual([
      { letter: "G", value: 1, rawValue: "01" },
      { letter: "X", value: 0.5, rawValue: ".5" },
      { letter: "Y", value: -0.25, rawValue: "-.25" },
      { letter: "F", value: 120, rawValue: "+120." },
    ]);

    expect(blocks[2].words).toEqual([
      { letter: "T", value: 101, rawValue: "0101" },
      { letter: "M", value: 8, rawValue: "08" },
    ]);

    expect(blocks[3].words).toEqual([
      { letter: "G", value: 76, rawValue: "76" },
      { letter: "P", value: 10060, rawValue: "010060" },
      { letter: "Q", value: 100, rawValue: "100" },
      { letter: "R", value: 0.05, rawValue: "0.05" },
    ]);
  });

  it("parses Siemens syntax without corrupting standard ISO words", () => {
    const src = [
      "; Siemens 840D program",
      "DIAMON",
      "LIMS=2800",
      'T="ENDMILL_10" D1',
      "G2 X20 Y20 CR=10.5 F400",
      "CYCLE81(10, 0, 2, -15)",
      "CYCLE83(10, 0, 2, -25, , 5)",
      "CALL POCKET_SUB",
      "STOPRE",
      "DIAMOF",
    ].join("\n");

    const blocks = tokenizeProgram(src);
    expect(blocks[0].comments).toEqual(["Siemens 840D program"]);
    expect(blocks[1].diamMode).toBe("on");
    expect(blocks[2].lims).toBe(2800);
    expect(blocks[2].words).toEqual([]);

    expect(blocks[3].toolName).toBe("ENDMILL_10");
    expect(blocks[3].words).toEqual([{ letter: "D", value: 1, rawValue: "1" }]);

    expect(blocks[4].crRadius).toBe(10.5);
    expect(blocks[4].words).toEqual([
      { letter: "G", value: 2, rawValue: "2" },
      { letter: "X", value: 20, rawValue: "20" },
      { letter: "Y", value: 20, rawValue: "20" },
      { letter: "F", value: 400, rawValue: "400" },
    ]);

    expect(blocks[5].siemensCycle).toEqual({
      name: "CYCLE81",
      args: [10, 0, 2, -15],
      raw: "CYCLE81(10, 0, 2, -15)",
    });
    expect(blocks[5].words).toEqual([]);

    expect(blocks[6].siemensCycle).toEqual({
      name: "CYCLE83",
      args: [10, 0, 2, -25, null, 5],
      raw: "CYCLE83(10, 0, 2, -25, , 5)",
    });

    expect(blocks[7].siemensCall).toBe("POCKET_SUB");
    expect(blocks[8].stopre).toBe(true);
    expect(blocks[9].diamMode).toBe("off");
  });

  it("parses LinuxCNC O-subroutines (sub, endsub, call)", () => {
    const src = [
      "O100 sub",
      "G1 Z-2 F200",
      "O100 endsub",
      "N10 O100 call",
    ].join("\n");

    const blocks = tokenizeProgram(src);
    expect(blocks[0].linuxCncO).toEqual({ oNumber: 100, kind: "sub" });
    expect(blocks[0].programNumber).toBeNull();

    expect(blocks[2].linuxCncO).toEqual({ oNumber: 100, kind: "endsub" });
    expect(blocks[3].blockNumber).toBe(10);
    expect(blocks[3].linuxCncO).toEqual({ oNumber: 100, kind: "call" });
  });

  it("flags Custom Macro B lines as macroSkipped without false-triggering on comments or tool names", () => {
    const src = [
      "(IF FINISHED GOTO NEXT OP)",
      'T="ENDMILL_12" D1',
      "#100 = 25.0",
      "WHILE [#100 GT 0] DO1",
      "G1 X#100 F300",
      "END1",
      "IF [#100 EQ 0] GOTO 900",
    ].join("\n");

    const blocks = tokenizeProgram(src);
    expect(blocks[0].macroSkipped).toBe(false);
    expect(blocks[1].macroSkipped).toBe(false);
    expect(blocks[1].toolName).toBe("ENDMILL_12");

    expect(blocks[2].macroSkipped).toBe(true);
    expect(blocks[3].macroSkipped).toBe(true);
    expect(blocks[4].macroSkipped).toBe(true);
    expect(blocks[5].macroSkipped).toBe(true);
    expect(blocks[6].macroSkipped).toBe(true);
  });
});
