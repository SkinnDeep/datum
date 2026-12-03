import { useState, type FormEvent } from "react";
import {
  formatToolComment, requiredToolCommentFields, rewriteToolComment,
  TOOL_COMMENT_FIELD_LABELS, TOOL_COMMENT_TYPES, toolTypeFitsMachine,
  validToolCommentField, type ToolCommentDraft, type ToolCommentValues,
} from "../engine/parser/toolComments";
import type { ToolType } from "../engine/types";
import { useSimulatorStore } from "../store/useSimulatorStore";

function ToolCommentPrompt({ draft }: { draft: ToolCommentDraft }) {
  const { state, setCode, jumpToLine } = useSimulatorStore();
  const [values, setValues] = useState(draft.values);
  const needsType = draft.missing.includes("type");
  const missingDimensions = requiredToolCommentFields(values.type).filter(
    (field) => field !== "type" && draft.values[field] === undefined
  );
  const duplicate = draft.conflict === "duplicate";
  const ready = !!values.type && missingDimensions.every((field) =>
    field !== "type" && values[field] !== undefined && validToolCommentField(field, values[field])
  );

  const updateComment = (text: string) => {
    const next = rewriteToolComment(state.code, draft, text);
    if (next !== state.code) setCode(next);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!duplicate && ready) {
      updateComment(formatToolComment(draft.id, values, draft.override || draft.conflict === "table"));
    }
  };

  const inputClass = "w-full border border-border bg-bg px-2 py-1 text-xs text-ink";
  const buttonClass = "border border-border bg-bg px-2 py-1 text-xs text-ink hover-surface";
  const existing = state.tools[draft.id];
  const compare = (value: ToolCommentValues[keyof ToolCommentValues]) =>
    typeof value === "number" ? String(Number(value.toFixed(4))) : value ?? "unset";
  return (
    <form onSubmit={onSubmit} className="space-y-2 border-b border-border p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-xs text-ink">T{draft.id} tool definition</strong>
        <button className={buttonClass} type="button" onClick={() => jumpToLine(draft.lineNumber)}>
          Line {draft.lineNumber}
        </button>
      </div>
      <p className="text-xs text-ink-muted">{draft.message}</p>
      {draft.differences.length > 0 && (
        <ul className="space-y-1 text-xs text-ink">
          {draft.differences.map((field) => (
            <li key={field}>
              {TOOL_COMMENT_FIELD_LABELS[field]}
              {draft.conflict === "table" && existing &&
                ` · Table ${compare(existing[field])} · Comment ${compare(draft.values[field])}`}
            </li>
          ))}
        </ul>
      )}
      {!duplicate && (needsType || missingDimensions.length > 0) && (
        <div className="grid grid-cols-2 gap-2">
          {needsType && (
            <label className="col-span-2 text-xs text-ink-muted">
              Tool type
              <select className={inputClass} value={values.type ?? ""}
                onChange={(event) => setValues({ ...values, type: (event.target.value || undefined) as ToolType | undefined })}>
                <option value="">Select tool type</option>
                {Object.entries(TOOL_COMMENT_TYPES)
                  .filter(([type]) => toolTypeFitsMachine(type as ToolType, state.machine))
                  .map(([type, label]) => <option key={type} value={type}>{label}</option>)}
              </select>
            </label>
          )}
          {missingDimensions.map((field) => (
            <label key={field} className="text-xs text-ink-muted">
              {TOOL_COMMENT_FIELD_LABELS[field]}
              {field === "taperAngleDeg" ? " (°)" : field === "isoQuadrant" ? "" : " (mm)"}
              <input className={inputClass} type="number" step={field === "isoQuadrant" ? "1" : "any"}
                value={values[field] ?? ""}
                onChange={(event) => setValues({ ...values, [field]: event.target.value === ""
                  ? undefined : event.target.valueAsNumber })}
              />
            </label>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!duplicate && (
          <button type="submit" disabled={!ready} className={`${buttonClass} disabled:opacity-50`}>
            {draft.conflict === "table" ? "Use comment tool for this program" : "Complete tool comment"}
          </button>
        )}
        <button type="button" className={buttonClass}
          onClick={() => updateComment(`@note ${draft.text}`)}>
          {draft.conflict === "table" ? "Keep table tool" : "Treat as a note"}
        </button>
      </div>
    </form>
  );
}

export function ToolCommentPrompts() {
  const { state } = useSimulatorStore();
  const drafts = state.parseResult?.toolCommentDrafts;
  if (state.simulating || !drafts?.length) return null;
  return (
    <section aria-label="Tool comments needing attention" className="max-h-[50%] shrink-0 overflow-y-auto bg-surface">
      <h2 className="border-b border-border px-2.5 py-2 text-xs font-medium text-warn">
        Preview paused for tool geometry
      </h2>
      {drafts.map((draft) => (
        <ToolCommentPrompt key={`${draft.lineNumber}:${draft.from}:${draft.text}`} draft={draft} />
      ))}
    </section>
  );
}
