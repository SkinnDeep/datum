import { useEffect, useMemo, useRef } from "react";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
import {
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { Search } from "lucide-react";
import { DIALECTS } from "../engine/dialects";
import type { Diagnostic, DiagnosticSeverity } from "../engine/types";
import { useSimulatorStore } from "../store/useSimulatorStore";
import { ToolCommentPrompts } from "./ToolCommentPrompts";

const gcodeLanguage = StreamLanguage.define({
  name: "gcode",
  token(stream) {
    if (stream.eatSpace()) return null;

    if (stream.peek() === ";") {
      stream.skipToEnd();
      return "comment";
    }

    if (stream.peek() === "(") {
      stream.next();
      while (!stream.eol()) {
        if (stream.next() === ")") break;
      }
      return "comment";
    }

    if (stream.peek() === "%") {
      stream.next();
      return "meta";
    }

    if (stream.match(/^[NO]\d+/i)) {
      return "meta";
    }

    if (stream.match(/^G\d+(?:\.\d+)?/i)) {
      return "keyword";
    }

    if (stream.match(/^M\d+/i)) {
      return "atom";
    }

    if (
      stream.match(/^(?:MCALL|CYCLE\d+|DIAMON|DIAMOF|LIMS|CR)(?![A-Z0-9])/i)
    ) {
      return "keyword";
    }

    if (stream.match(/^[XYZUWIJKRABC][+-]?(?:\d+\.?\d*|\.\d+)?/i)) {
      return "variableName";
    }

    if (stream.match(/^[FSTHD](?:="[^"]*"|[+-]?(?:\d+\.?\d*|\.\d+)?)/i)) {
      return "typeName";
    }

    if (stream.match(/^[PQ][+-]?(?:\d+\.?\d*|\.\d+)?/i)) {
      return "number";
    }

    if (stream.match(/^[+-]?(?:\d+\.?\d*|\.\d+)/)) {
      return "number";
    }

    stream.next();
    return null;
  },
});

const datumHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--color-accent)" },
  { tag: tags.atom, color: "var(--color-warn)" },
  { tag: tags.variableName, color: "oklch(0.95 0.01 85)" },
  { tag: tags.typeName, color: "oklch(0.75 0.095 168)" },
  { tag: tags.number, color: "oklch(0.82 0.05 215)" },
  { tag: tags.meta, color: "var(--color-ink-muted)" },
  {
    tag: tags.comment,
    color: "oklch(0.56 0.008 230)",
    fontStyle: "italic",
  },
]);

const datumTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "var(--color-bg)",
      color: "var(--color-ink)",
      fontFamily: "var(--font-mono)",
      fontSize: "13px",
      fontVariantNumeric: "tabular-nums",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "var(--font-mono)",
      lineHeight: "1.55",
    },
    ".cm-content": {
      padding: "8px 0",
      caretColor: "var(--color-accent)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: "var(--color-accent)",
      borderLeftWidth: "1.5px",
    },
    ".cm-selectionBackground, ::selection": {
      backgroundColor: "oklch(0.74 0.12 195 / 0.22) !important",
    },
    ".cm-gutters": {
      backgroundColor: "var(--color-surface)",
      color: "var(--color-ink-muted)",
      borderRight: "1px solid var(--color-border)",
      fontFamily: "var(--font-mono)",
      fontVariantNumeric: "tabular-nums",
      userSelect: "none",
    },
    ".cm-lineNumbers .cm-gutterElement": {
      padding: "0 8px 0 10px",
      minWidth: "40px",
      fontSize: "11px",
      lineHeight: "20.15px",
    },
    ".cm-activeLine": {
      backgroundColor: "oklch(0.92 0.004 230 / 0.035)",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--color-surface-elevated)",
      color: "var(--color-ink)",
    },
    ".cm-line": {
      padding: "0 12px 0 10px",
    },
    ".cm-diag-gutter": {
      width: "14px",
    },
    ".cm-diag-gutter .cm-gutterElement": {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "0",
    },
    ".cm-diag-line-error": {
      backgroundColor: "oklch(0.65 0.21 25 / 0.10)",
      borderBottom: "1px solid oklch(0.65 0.21 25 / 0.65)",
    },
    ".cm-diag-line-warning": {
      backgroundColor: "oklch(0.79 0.15 80 / 0.08)",
      borderBottom: "1px solid oklch(0.79 0.15 80 / 0.55)",
    },
    ".cm-exec-active-line": {
      backgroundColor: "oklch(0.74 0.12 195 / 0.11)",
      borderLeft: "2px solid var(--color-accent)",
      paddingLeft: "8px",
    },
    ".cm-panels": {
      backgroundColor: "var(--color-surface)",
      color: "var(--color-ink)",
      borderTop: "1px solid var(--color-border)",
      borderBottom: "1px solid var(--color-border)",
    },
    ".cm-search": {
      fontFamily: "var(--font-sans)",
      fontSize: "12px",
      padding: "6px 10px",
      display: "flex",
      flexWrap: "wrap",
      gap: "6px",
      alignItems: "center",
    },
    ".cm-search input, .cm-search button": {
      backgroundColor: "var(--color-bg)",
      color: "var(--color-ink)",
      border: "1px solid var(--color-border)",
      borderRadius: "0",
      padding: "2px 6px",
      fontSize: "12px",
    },
    ".cm-searchMatch": {
      backgroundColor: "oklch(0.74 0.12 195 / 0.22)",
    },
    ".cm-searchMatch-selected": {
      backgroundColor: "oklch(0.79 0.15 80 / 0.35)",
    },
  },
  { dark: true }
);

class DiagGutterMarker extends GutterMarker {
  readonly severity: DiagnosticSeverity;
  readonly summary: string;

  constructor(severity: DiagnosticSeverity, summary: string) {
    super();
    this.severity = severity;
    this.summary = summary;
  }

  override eq(other: GutterMarker): boolean {
    return (
      other instanceof DiagGutterMarker &&
      other.severity === this.severity &&
      other.summary === this.summary
    );
  }

  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.title = this.summary;
    el.style.display = "inline-block";
    el.style.width = "6px";
    el.style.height = "6px";
    el.style.backgroundColor =
      this.severity === "error"
        ? "var(--color-crash)"
        : this.severity === "warning"
          ? "var(--color-warn)"
          : "var(--color-accent)";
    return el;
  }
}

const setDiagnosticsEffect = StateEffect.define<Diagnostic[]>();
const setActiveExecLineEffect = StateEffect.define<number | null>();

interface DiagFieldValue {
  decorations: DecorationSet;
  gutterMarkers: ReturnType<RangeSetBuilder<GutterMarker>["finish"]>;
}

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = {
  error: 3,
  warning: 2,
  info: 1,
};

function buildDiagState(
  doc: EditorState["doc"],
  diags: Diagnostic[]
): DiagFieldValue {
  const byLine = new Map<
    number,
    { severity: DiagnosticSeverity; messages: string[] }
  >();

  for (const d of diags) {
    const lineNum = Math.max(1, Math.min(doc.lines, d.lineNumber || 1));
    const prev = byLine.get(lineNum);
    if (!prev) {
      byLine.set(lineNum, {
        severity: d.severity,
        messages: [`[${d.code}] ${d.message}`],
      });
    } else {
      if (SEVERITY_RANK[d.severity] > SEVERITY_RANK[prev.severity]) {
        prev.severity = d.severity;
      }
      prev.messages.push(`[${d.code}] ${d.message}`);
    }
  }

  const sortedLines = Array.from(byLine.keys()).sort((a, b) => a - b);
  const decoBuilder = new RangeSetBuilder<Decoration>();
  const gutterBuilder = new RangeSetBuilder<GutterMarker>();

  for (const lineNum of sortedLines) {
    const entry = byLine.get(lineNum)!;
    const line = doc.line(lineNum);
    if (entry.severity === "error" || entry.severity === "warning") {
      decoBuilder.add(
        line.from,
        line.from,
        Decoration.line({
          class:
            entry.severity === "error"
              ? "cm-diag-line-error"
              : "cm-diag-line-warning",
        })
      );
    }
    gutterBuilder.add(
      line.from,
      line.from,
      new DiagGutterMarker(entry.severity, entry.messages.join("\n"))
    );
  }

  return {
    decorations: decoBuilder.finish(),
    gutterMarkers: gutterBuilder.finish(),
  };
}

const diagnosticField = StateField.define<DiagFieldValue>({
  create(state) {
    return buildDiagState(state.doc, []);
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) {
        return buildDiagState(tr.state.doc, effect.value);
      }
    }
    if (tr.docChanged) {
      return {
        decorations: value.decorations.map(tr.changes),
        gutterMarkers: value.gutterMarkers.map(tr.changes),
      };
    }
    return value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.decorations),
  ],
});

const diagnosticGutter = gutter({
  class: "cm-diag-gutter",
  markers: (view) => view.state.field(diagnosticField).gutterMarkers,
});

const activeExecLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setActiveExecLineEffect)) {
        const lineNum = effect.value;
        if (lineNum === null || lineNum < 1 || lineNum > tr.state.doc.lines) {
          return Decoration.none;
        }
        const line = tr.state.doc.line(lineNum);
        return Decoration.set([
          Decoration.line({ class: "cm-exec-active-line" }).range(line.from),
        ]);
      }
    }
    return tr.docChanged ? decorations.map(tr.changes) : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function CodePane() {
  const { state, setCode } = useSimulatorStore();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const isExternalSyncRef = useRef(false);
  const setCodeRef = useRef(setCode);
  setCodeRef.current = setCode;

  const activeExecLine = useMemo(() => {
    const segs = state.parseResult?.segments;
    if (!segs || state.currentSegmentIndex < 0) return null;
    return segs[state.currentSegmentIndex]?.lineNumber ?? null;
  }, [state.parseResult, state.currentSegmentIndex]);

  // Mount CodeMirror once; never recreate on keystrokes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const startState = EditorState.create({
      doc: state.code,
      extensions: [
        diagnosticField,
        diagnosticGutter,
        activeExecLineField,
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        search({ top: true }),
        highlightSelectionMatches(),
        gcodeLanguage,
        syntaxHighlighting(datumHighlightStyle),
        datumTheme,
        keymap.of([
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !isExternalSyncRef.current) {
            setCodeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state: startState,
      parent: host,
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external code changes (sample switch, upload, reset) without recreating view
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    if (currentText === state.code) return;

    isExternalSyncRef.current = true;
    try {
      view.dispatch({
        changes: {
          from: 0,
          to: view.state.doc.length,
          insert: state.code,
        },
      });
    } finally {
      isExternalSyncRef.current = false;
    }
  }, [state.code]);

  // Update diagnostic gutters & underlines via StateEffect
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setDiagnosticsEffect.of(state.diagnostics),
    });
  }, [state.diagnostics]);

  // Update active execution line highlight via StateEffect
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: setActiveExecLineEffect.of(activeExecLine),
    });
  }, [activeExecLine]);

  // Imperatively scroll to selectedLine when triggered from IssuesPane
  useEffect(() => {
    const view = viewRef.current;
    if (!view || state.selectedLine === null) return;
    const targetLine = state.selectedLine;
    const raf = requestAnimationFrame(() => {
      const clampedLine = Math.max(
        1,
        Math.min(view.state.doc.lines, targetLine)
      );
      const line = view.state.doc.line(clampedLine);
      view.requestMeasure();
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [state.selectedLine, state.selectedLineSeq]);

  const lineCount = state.code.split(/\r?\n/).length;
  const detectedUnits = state.parseResult?.detectedUnits;

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border bg-surface px-3 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-medium text-ink truncate">
            {DIALECTS[state.dialect].shortName}
          </span>
          <span className="text-ink-muted">·</span>
          <span className="font-mono text-ink-muted tabular-nums">
            {lineCount} lines
          </span>
          {detectedUnits && (
            <>
              <span className="text-ink-muted">·</span>
              <span className="font-mono text-accent tabular-nums">
                {detectedUnits === "in" ? "G20 in" : "G21 mm"}
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            if (viewRef.current) {
              openSearchPanel(viewRef.current);
            }
          }}
          title="Search & Replace (Ctrl+F)"
          className="flex h-6 items-center gap-1 border border-border bg-bg px-2 text-xs text-ink-muted hover-surface transition-colors duration-150 ease-out cursor-pointer"
        >
          <Search className="h-3 w-3 shrink-0" />
          <span>Find</span>
        </button>
      </div>

      <ToolCommentPrompts />
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
