import type { Diagnostic } from "../types";
import type { TokenizedBlock } from "./tokenizer";

export interface SubprogramRange {
  startIndex: number;
  endIndex: number;
}

export interface SubprogramTable {
  nLabels: Map<number, number>;
  oSubprograms: Map<number, SubprogramRange & { oNumber: number }>;
  linuxCncSubs: Map<number, SubprogramRange & { oNumber: number }>;
}

export interface SubprogramExpandOptions {
  maxDepth?: number;
  maxCalls?: number;
}

export interface SubprogramExpandResult {
  blocks: TokenizedBlock[];
  diagnostics: Diagnostic[];
  haltedByLimit: boolean;
  hasProgramEnd: boolean;
}

const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_MAX_CALLS = 2000;

function hasMCode(block: TokenizedBlock, mCode: number): boolean {
  return block.words.some(
    (w) => w.letter === "M" && Math.round(w.value) === mCode
  );
}

function getWordNumber(block: TokenizedBlock, letter: string): number | null {
  const found = block.words.find((w) => w.letter === letter);
  return found ? found.value : null;
}

function stripSubprogramControlWords(
  block: TokenizedBlock,
  mCodeToStrip: number
): TokenizedBlock | null {
  const remainingWords = block.words.filter((w) => {
    if (w.letter === "M" && Math.round(w.value) === mCodeToStrip) return false;
    if (mCodeToStrip !== 99 && (w.letter === "P" || w.letter === "L")) {
      return false;
    }
    return true;
  });

  if (
    remainingWords.length === 0 &&
    block.diamMode === undefined &&
    block.lims === undefined &&
    block.crRadius === undefined &&
    block.toolName === undefined &&
    block.siemensCycle === undefined
  ) {
    return null;
  }

  return {
    ...block,
    words: remainingWords,
  };
}

export function buildSubprogramTable(
  blocks: TokenizedBlock[]
): SubprogramTable {
  const nLabels = new Map<number, number>();
  const oSubprograms = new Map<number, SubprogramRange & { oNumber: number }>();
  const linuxCncSubs = new Map<number, SubprogramRange & { oNumber: number }>();

  // Index N#### line labels (first occurrence wins)
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.blockNumber !== null && !nLabels.has(block.blockNumber)) {
      nLabels.set(block.blockNumber, i);
    }
  }

  // Index LinuxCNC O### sub ... O### endsub
  const openSubs = new Map<number, number>();
  for (let i = 0; i < blocks.length; i++) {
    const oBlock = blocks[i].linuxCncO;
    if (!oBlock) continue;
    if (oBlock.kind === "sub") {
      openSubs.set(oBlock.oNumber, i);
    } else if (oBlock.kind === "endsub") {
      const start = openSubs.get(oBlock.oNumber);
      if (start !== undefined) {
        linuxCncSubs.set(oBlock.oNumber, {
          oNumber: oBlock.oNumber,
          startIndex: start + 1,
          endIndex: i - 1,
        });
        openSubs.delete(oBlock.oNumber);
      }
    }
  }
  for (const [oNumber, start] of openSubs.entries()) {
    linuxCncSubs.set(oNumber, {
      oNumber,
      startIndex: start + 1,
      endIndex: blocks.length - 1,
    });
  }

  // Index O#### subprograms delimited by M99, M30/M02, or next O####
  for (let i = 0; i < blocks.length; i++) {
    const oNum = blocks[i].programNumber;
    if (oNum === null) continue;
    let endIndex = blocks.length - 1;
    for (let j = i + 1; j < blocks.length; j++) {
      if (blocks[j].programNumber !== null) {
        endIndex = j - 1;
        break;
      }
      if (hasMCode(blocks[j], 99) || hasMCode(blocks[j], 30) || hasMCode(blocks[j], 2)) {
        endIndex = j;
        break;
      }
    }
    if (!oSubprograms.has(oNum)) {
      oSubprograms.set(oNum, {
        oNumber: oNum,
        startIndex: i,
        endIndex,
      });
    }
  }

  return { nLabels, oSubprograms, linuxCncSubs };
}

export function expandSubprogramCalls(
  blocks: TokenizedBlock[],
  table: SubprogramTable,
  opts: SubprogramExpandOptions = {}
): SubprogramExpandResult {
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxCalls = opts.maxCalls ?? DEFAULT_MAX_CALLS;

  const expanded: TokenizedBlock[] = [];
  const diagnostics: Diagnostic[] = [];
  let totalCalls = 0;
  let haltedByLimit = false;
  let hasProgramEnd = false;
  let diagCounter = 0;

  const pushDiag = (
    severity: Diagnostic["severity"],
    code: string,
    lineNumber: number,
    message: string
  ) => {
    diagCounter += 1;
    diagnostics.push({
      id: `sub_diag_${diagCounter}`,
      severity,
      category: "syntax",
      code,
      lineNumber,
      message,
    });
  };

  function skipLinuxSubDef(startIndex: number): number {
    const subDef = blocks[startIndex].linuxCncO;
    if (!subDef || subDef.kind !== "sub") return startIndex;
    const range = table.linuxCncSubs.get(subDef.oNumber);
    if (!range) return startIndex;
    return Math.min(blocks.length - 1, range.endIndex + 1);
  }

  function invokeCall(
    kind: "m97" | "m98" | "linux",
    targetNumber: number,
    repeatCount: number,
    callLineNumber: number,
    depth: number
  ): void {
    if (haltedByLimit) return;

    let startIndex = -1;
    let endIndex = blocks.length - 1;

    if (kind === "m98") {
      const sub = table.oSubprograms.get(targetNumber);
      if (!sub) {
        pushDiag(
          "info",
          "SYNTAX_EXTERNAL_SUBPROGRAM",
          callLineNumber,
          `Subprogram O${targetNumber} not found in file (external subprogram call skipped).`
        );
        return;
      }
      startIndex = sub.startIndex;
      endIndex = sub.endIndex;
    } else if (kind === "m97") {
      const labelIdx = table.nLabels.get(targetNumber);
      if (labelIdx === undefined) {
        pushDiag(
          "warning",
          "SYNTAX_SUBPROGRAM_NOT_FOUND",
          callLineNumber,
          `Local subprogram label N${targetNumber} not found for M97.`
        );
        return;
      }
      startIndex = labelIdx;
    } else {
      const sub = table.linuxCncSubs.get(targetNumber);
      if (!sub) {
        pushDiag(
          "warning",
          "SYNTAX_SUBPROGRAM_NOT_FOUND",
          callLineNumber,
          `LinuxCNC subroutine O${targetNumber} not found.`
        );
        return;
      }
      startIndex = sub.startIndex;
      endIndex = sub.endIndex;
    }

    if (depth > maxDepth) {
      haltedByLimit = true;
      pushDiag(
        "error",
        "SYNTAX_SUBPROGRAM_LIMIT",
        callLineNumber,
        `Subprogram recursion exceeded maximum depth of ${maxDepth}.`
      );
      return;
    }

    const repeats = Math.max(1, Math.trunc(repeatCount));
    for (let rep = 0; rep < repeats; rep++) {
      if (haltedByLimit) return;

      totalCalls += 1;
      if (totalCalls > maxCalls) {
        haltedByLimit = true;
        pushDiag(
          "error",
          "SYNTAX_SUBPROGRAM_LIMIT",
          callLineNumber,
          `Subprogram call count exceeded maximum limit of ${maxCalls}.`
        );
        return;
      }

      let returnedCleanly = kind === "linux";
      for (let idx = startIndex; idx <= endIndex; idx++) {
        if (haltedByLimit) return;
        const b = blocks[idx];

        if (b.linuxCncO?.kind === "sub") {
          idx = skipLinuxSubDef(idx);
          continue;
        }
        if (b.linuxCncO?.kind === "endsub") {
          returnedCleanly = true;
          break;
        }

        // Stop if M97/M98 runs into a new O#### boundary or M30/M02 without M99
        if (
          idx > startIndex &&
          b.programNumber !== null &&
          kind !== "linux"
        ) {
          break;
        }

        if (hasMCode(b, 99)) {
          const stripped = stripSubprogramControlWords(b, 99);
          if (stripped) expanded.push(stripped);
          returnedCleanly = true;
          break;
        }

        if (hasMCode(b, 30) || hasMCode(b, 2)) {
          break;
        }

        const handledCall = maybeExpandCallBlock(b, depth + 1);
        if (!handledCall) {
          expanded.push(b);
        }
      }

      if (!returnedCleanly && !haltedByLimit && kind !== "linux") {
        pushDiag(
          "warning",
          "SYNTAX_MISSING_M99",
          callLineNumber,
          `Subprogram ${kind === "m98" ? `O${targetNumber}` : `N${targetNumber}`} reached end without M99.`
        );
      }
    }
  }

  function maybeExpandCallBlock(block: TokenizedBlock, nextDepth: number): boolean {
    if (block.linuxCncO?.kind === "call") {
      invokeCall("linux", block.linuxCncO.oNumber, 1, block.lineNumber, nextDepth);
      return true;
    }

    if (hasMCode(block, 98)) {
      const p = getWordNumber(block, "P");
      const l = getWordNumber(block, "L") ?? 1;
      const stripped = stripSubprogramControlWords(block, 98);
      if (stripped) expanded.push(stripped);
      if (p !== null) {
        invokeCall("m98", Math.trunc(p), l, block.lineNumber, nextDepth);
      }
      return true;
    }

    if (hasMCode(block, 97)) {
      const p = getWordNumber(block, "P");
      const l = getWordNumber(block, "L") ?? 1;
      const stripped = stripSubprogramControlWords(block, 97);
      if (stripped) expanded.push(stripped);
      if (p !== null) {
        invokeCall("m97", Math.trunc(p), l, block.lineNumber, nextDepth);
      }
      return true;
    }

    return false;
  }

  let seenMainProgramHeader = false;

  for (let i = 0; i < blocks.length; i++) {
    if (haltedByLimit) break;
    const block = blocks[i];

    // Skip LinuxCNC subroutine definitions in linear flow
    if (block.linuxCncO?.kind === "sub") {
      i = skipLinuxSubDef(i);
      continue;
    }

    // Stop main flow before trailing O#### subprograms
    if (block.programNumber !== null) {
      if (seenMainProgramHeader) {
        break;
      }
      seenMainProgramHeader = true;
    }

    if (hasMCode(block, 30) || hasMCode(block, 2)) {
      expanded.push(block);
      hasProgramEnd = true;
      break;
    }

    // Top-level M99 without active call stops gracefully instead of looping forever
    if (hasMCode(block, 99)) {
      const stripped = stripSubprogramControlWords(block, 99);
      if (stripped) expanded.push(stripped);
      break;
    }

    const handled = maybeExpandCallBlock(block, 1);
    if (!handled) {
      expanded.push(block);
    }
  }

  return {
    blocks: expanded,
    diagnostics,
    haltedByLimit,
    hasProgramEnd,
  };
}
