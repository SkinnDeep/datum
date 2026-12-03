export interface GCodeWord {
  letter: string;
  value: number;
  rawValue: string;
}

export interface SiemensCycleCall {
  name: string;
  args: (number | null)[];
  raw: string;
}

export interface LinuxCncOBlock {
  oNumber: number;
  kind: "sub" | "endsub" | "call";
  args?: number[];
}

export interface TokenizedBlock {
  lineNumber: number;
  rawLine: string;
  blockNumber: number | null;
  programNumber: number | null;
  isPercent: boolean;
  comments: string[];
  commentSpans: { from: number; to: number }[];
  words: GCodeWord[];
  toolName?: string;
  diamMode?: "on" | "off";
  lims?: number;
  crRadius?: number;
  stopre?: boolean;
  siemensCycle?: SiemensCycleCall;
  siemensCall?: string;
  linuxCncO?: LinuxCncOBlock;
  macroSkipped: boolean;
  macroReason?: string;
  isEmpty: boolean;
}

const VALID_WORD_LETTERS = new Set([
  "G",
  "M",
  "X",
  "Y",
  "Z",
  "U",
  "W",
  "I",
  "J",
  "K",
  "R",
  "F",
  "S",
  "T",
  "H",
  "D",
  "P",
  "Q",
  "L",
  "A",
  "C",
  "E",
]);

const MACRO_KEYWORD_RE =
  /\b(?:WHILE|DO\d*|END\d*|GOTO|IF|THEN|ELSE|ENDIF|ENDWHILE)\b/i;

function stripCommentsAndCaptureCycles(line: string): {
  code: string;
  comments: string[];
  commentSpans: TokenizedBlock["commentSpans"];
  siemensCycle?: SiemensCycleCall;
} {
  const comments: string[] = [];
  const commentSpans: TokenizedBlock["commentSpans"] = [];
  const captureComment = (from: number, to: number) => {
    const value = line.slice(from, to);
    const text = value.trim();
    if (!text) return;
    const start = from + value.indexOf(text);
    comments.push(text);
    commentSpans.push({ from: start, to: start + text.length });
  };
  let code = "";
  let siemensCycle: SiemensCycleCall | undefined;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];

    // Preserve quoted strings intact (e.g. T="ENDMILL_10")
    if (ch === '"') {
      const endQuote = line.indexOf('"', i + 1);
      if (endQuote === -1) {
        code += line.slice(i);
        break;
      }
      code += line.slice(i, endQuote + 1);
      i = endQuote + 1;
      continue;
    }

    // Semicolon comment to end of line
    if (ch === ";") {
      captureComment(i + 1, line.length);
      break;
    }

    // Check for Siemens CYCLE##(...) before treating '(' as a comment
    if (ch === "C" || ch === "c") {
      const rest = line.slice(i);
      const cycleMatch = rest.match(/^(CYCLE\d+)\s*\(([^)]*)\)/i);
      if (
        cycleMatch &&
        (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))
      ) {
        const name = cycleMatch[1].toUpperCase();
        const rawArgs = cycleMatch[2];
        const args =
          rawArgs.trim().length === 0
            ? []
            : rawArgs.split(",").map((part) => {
                const trimmed = part.trim();
                if (trimmed.length === 0) return null;
                const parsed = Number(trimmed);
                return Number.isFinite(parsed) ? parsed : null;
              });
        siemensCycle = {
          name,
          args,
          raw: cycleMatch[0],
        };
        code += " ";
        i += cycleMatch[0].length;
        continue;
      }
    }

    // Parenthesis comment
    if (ch === "(") {
      const closeIdx = line.indexOf(")", i + 1);
      if (closeIdx === -1) {
        captureComment(i + 1, line.length);
        break;
      }
      captureComment(i + 1, closeIdx);
      code += " ";
      i = closeIdx + 1;
      continue;
    }

    code += ch;
    i += 1;
  }

  return { code, comments, commentSpans, siemensCycle };
}

function stripQuotedStrings(text: string): string {
  return text.replace(/"[^"]*"/g, '""');
}

function detectMacroB(code: string): string | undefined {
  const withoutStrings = stripQuotedStrings(code);
  if (withoutStrings.includes("#")) {
    return "Macro B variable or expression (#)";
  }
  const kwMatch = withoutStrings.match(MACRO_KEYWORD_RE);
  if (kwMatch) {
    return `Macro B control keyword (${kwMatch[0].toUpperCase()})`;
  }
  return undefined;
}

export function tokenizeLine(
  rawLine: string,
  lineNumber: number
): TokenizedBlock {
  const { code, comments, commentSpans, siemensCycle } =
    stripCommentsAndCaptureCycles(rawLine);

  let working = code.trim();
  const baseBlock: TokenizedBlock = {
    lineNumber,
    rawLine,
    blockNumber: null,
    programNumber: null,
    isPercent: false,
    comments,
    commentSpans,
    words: [],
    ...(siemensCycle ? { siemensCycle } : {}),
    macroSkipped: false,
    isEmpty: false,
  };

  if (working === "%") {
    baseBlock.isPercent = true;
    return baseBlock;
  }

  // Strip leading % if attached on same line
  if (working.startsWith("%")) {
    baseBlock.isPercent = true;
    working = working.slice(1).trim();
  }

  // Macro B check before ISO word parsing (comments & quoted strings excluded)
  const macroReason = detectMacroB(working);
  if (macroReason) {
    baseBlock.macroSkipped = true;
    baseBlock.macroReason = macroReason;
    return baseBlock;
  }

  // Extract leading N### block number if present
  const leadingN = working.match(/^N\s*(\d+)\b\s*/i);
  if (leadingN) {
    baseBlock.blockNumber = parseInt(leadingN[1], 10);
    working = working.slice(leadingN[0].length).trim();
  }

  // Check LinuxCNC O### sub / endsub / call
  const linuxOMatch = working.match(
    /^O\s*(\d+)\s+(sub|endsub|call)\b(.*)$/i
  );
  if (linuxOMatch) {
    const oNumber = parseInt(linuxOMatch[1], 10);
    const kind = linuxOMatch[2].toLowerCase() as "sub" | "endsub" | "call";
    const tail = linuxOMatch[3].trim();
    const args: number[] = [];
    if (kind === "call" && tail.length > 0) {
      const bracketMatches = tail.matchAll(/\[\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*\]/g);
      for (const m of bracketMatches) {
        args.push(Number(m[1]));
      }
    }
    baseBlock.linuxCncO =
      args.length > 0 ? { oNumber, kind, args } : { oNumber, kind };
    return baseBlock;
  }

  // Extract Siemens keywords and expressions before ISO word scan
  working = working.replace(
    /\bT\s*=\s*"([^"]+)"/i,
    (_full, name: string) => {
      baseBlock.toolName = name;
      return " ";
    }
  );

  working = working.replace(/\bDIAMON\b/i, () => {
    baseBlock.diamMode = "on";
    return " ";
  });

  working = working.replace(/\bDIAMOF\b/i, () => {
    baseBlock.diamMode = "off";
    return " ";
  });

  working = working.replace(/\bSTOPRE\b/i, () => {
    baseBlock.stopre = true;
    return " ";
  });

  working = working.replace(
    /\bLIMS\s*=\s*([+-]?(?:\d+\.?\d*|\.\d+))/i,
    (_full, num: string) => {
      baseBlock.lims = Number(num);
      return " ";
    }
  );

  working = working.replace(
    /\bCR\s*=\s*([+-]?(?:\d+\.?\d*|\.\d+))/i,
    (_full, num: string) => {
      baseBlock.crRadius = Number(num);
      return " ";
    }
  );

  working = working.replace(
    /\bCALL\s+"?([A-Za-z0-9_.-]+)"?/i,
    (_full, target: string) => {
      baseBlock.siemensCall = target;
      return " ";
    }
  );

  // Scan standard ISO words + N/O markers
  const wordRe = /([A-Za-z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g;
  let match: RegExpExecArray | null;
  while ((match = wordRe.exec(working)) !== null) {
    const letter = match[1].toUpperCase();
    const rawValue = match[2];
    const value = Number(rawValue);
    if (!Number.isFinite(value)) continue;

    if (letter === "N") {
      if (baseBlock.blockNumber === null) {
        baseBlock.blockNumber = Math.trunc(value);
      }
      continue;
    }

    if (letter === "O") {
      if (baseBlock.programNumber === null) {
        baseBlock.programNumber = Math.trunc(value);
      }
      continue;
    }

    if (VALID_WORD_LETTERS.has(letter)) {
      baseBlock.words.push({ letter, value, rawValue });
    }
  }

  baseBlock.isEmpty =
    !baseBlock.isPercent &&
    baseBlock.blockNumber === null &&
    baseBlock.programNumber === null &&
    baseBlock.words.length === 0 &&
    baseBlock.toolName === undefined &&
    baseBlock.diamMode === undefined &&
    baseBlock.lims === undefined &&
    baseBlock.crRadius === undefined &&
    baseBlock.stopre === undefined &&
    baseBlock.siemensCycle === undefined &&
    baseBlock.siemensCall === undefined &&
    baseBlock.linuxCncO === undefined &&
    !baseBlock.macroSkipped;

  return baseBlock;
}

export function tokenizeProgram(source: string): TokenizedBlock[] {
  const lines = source.split(/\r?\n/);
  return lines.map((line, index) => tokenizeLine(line, index + 1));
}
