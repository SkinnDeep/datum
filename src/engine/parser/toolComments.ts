import { getDialect } from "../dialects";
import type { DialectId, MachineType, ToolDef, ToolType } from "../types";
import type { TokenizedBlock } from "./tokenizer";

export const TOOL_COMMENT_TYPES: Record<ToolType, string> = {
  flat_endmill: "flat end mill",
  ball_endmill: "ball end mill",
  bull_endmill: "bull end mill",
  drill: "drill",
  spot_drill: "spot drill",
  chamfer: "chamfer mill",
  face_mill: "face mill",
  lathe_od_turn: "od turn",
  lathe_id_bore: "id bore",
  lathe_groove: "grooving tool",
  lathe_thread: "threading tool",
  lathe_drill: "lathe drill",
};

const DIMENSIONS = {
  diameter: "diameter|dia\\.?|ø|⌀|d(?=\\s*=)",
  fluteLength: "flute(?:s|[- ]length)?",
  stickout: "stick[- ]?out",
  holderDiameter: "holder(?:[- ]diameter)?",
  cornerRadius: "(?:corner|nose)[- ]radius|cr(?=\\s*=)",
  taperAngleDeg: "(?:point|taper)[- ]angle",
  isoQuadrant: "(?:iso[- ])?quadrant",
  grooveWidth: "groove[- ]width",
} as const;

type Dimension = keyof typeof DIMENSIONS;
export type ToolCommentField = "type" | Dimension;
export type ToolCommentValues = Partial<Pick<ToolDef, ToolCommentField>>;
export const TOOL_COMMENT_FIELD_LABELS: Record<ToolCommentField, string> = {
  type: "Tool type", diameter: "Diameter", fluteLength: "Flute length", stickout: "Stickout",
  holderDiameter: "Holder diameter", cornerRadius: "Corner radius",
  taperAngleDeg: "Point angle", isoQuadrant: "ISO quadrant", grooveWidth: "Groove width",
};
type Unit = "in" | "mm";
const COMMON_DIMENSIONS: Dimension[] = ["diameter", "fluteLength", "stickout", "holderDiameter"];
const ANGULAR_FIELDS = new Set<Dimension>(["taperAngleDeg", "isoQuadrant"]);
const NUMBER = String.raw`[+-]?(?:\d+\s+)?\d+\s*\/\s*\d+|[+-]?(?:\d+(?:\.\d*)?|\.\d+)`;
const MEASUREMENT = String.raw`(${NUMBER})\s*(mm\b|in(?:ch(?:es)?)?\b|["″]|°|deg\b)?(?![\w./])`;

export interface ToolCommentDraft {
  id: number;
  lineNumber: number;
  from: number;
  to: number;
  text: string;
  values: ToolCommentValues;
  missing: ToolCommentField[];
  differences: ToolCommentField[];
  conflict?: "table" | "duplicate";
  message: string;
  override: boolean;
}

interface Declaration extends Omit<ToolCommentDraft, "missing" | "differences" | "conflict" | "message"> {
  unknownUnits: boolean;
}

export function toolTypeFitsMachine(type: ToolType, machine: MachineType): boolean {
  return type.startsWith("lathe_") === (machine === "lathe");
}

export function requiredToolCommentFields(type?: ToolType): ToolCommentField[] {
  if (!type) return ["type", ...COMMON_DIMENSIONS];
  const fields: ToolCommentField[] = [...COMMON_DIMENSIONS];
  if (type === "bull_endmill" || (type.startsWith("lathe_") && type !== "lathe_drill")) {
    fields.push("cornerRadius");
  }
  if (type === "drill" || type === "spot_drill" || type === "lathe_drill" || type === "chamfer") {
    fields.push("taperAngleDeg");
  }
  if (type.startsWith("lathe_") && type !== "lathe_drill") fields.push("isoQuadrant");
  if (type === "lathe_groove") fields.push("grooveWidth");
  return fields;
}

export function validToolCommentField(field: Dimension, value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (field === "isoQuadrant") return Number.isInteger(value) && value >= 0 && value <= 9;
  if (field === "taperAngleDeg") return value > 0 && value <= 180;
  return field === "cornerRadius" ? value >= 0 : value > 0;
}

function parseMeasurement(raw: string): number {
  if (!raw.includes("/")) return Number(raw);
  const [left, denominator] = raw.split("/");
  const parts = left.trim().replace(/^[+-]/, "").split(/\s+/).map(Number);
  const fraction = parts.pop()! / Number(denominator);
  return (raw.startsWith("-") ? -1 : 1) * ((parts[0] ?? 0) + fraction);
}

function detectType(body: string, machine: MachineType): ToolType | undefined {
  const type = (Object.entries(TOOL_COMMENT_TYPES) as [ToolType, string][])
    .sort((a, b) => b[1].length - a[1].length)
    .find(([key, label]) =>
      new RegExp(`\\b(?:${key}|${label.replaceAll(" ", "[- ]?")})\\b`, "i").test(body))?.[0];
  if (type === "drill" && machine === "lathe") return "lathe_drill";
  return type && toolTypeFitsMachine(type, machine) ? type : undefined;
}

function readDeclaration(
  text: string,
  block: TokenizedBlock,
  index: number,
  machine: MachineType,
  dialect: DialectId,
  units: Unit | undefined
): Declaration | undefined {
  const match = /^(?:(@tool|tool)\s+)?T\s*(\d+)\b\s*(?:[:,=]\s*|-\s+)?(.*)$/i.exec(text);
  if (!match) return;
  const [, marker, rawId, body] = match;
  const type = detectType(body, machine);
  const description = /\b(?:end\s*mill|drill|chamfer|groov(?:e|ing)|bor(?:e|ing)|turn(?:ing)?|thread(?:ing)?)\b/i.test(body);
  if (!marker && !type && !description) return;
  const number = Number(rawId);
  const id = machine === "lathe" && getDialect(dialect).latheFourDigitTool && number >= 100
    ? Math.floor(number / 100)
    : number;
  if (!Number.isSafeInteger(id) || id < 1) return;
  const values: ToolCommentValues = type ? { type } : {};
  let unknownUnits = false;
  for (const field of Object.keys(DIMENSIONS) as Dimension[]) {
    const named = new RegExp(`(?:^|[\\s,])(?:${DIMENSIONS[field]})\\s*[:=]?\\s*${MEASUREMENT}`, "i").exec(body);
    const leading = field === "diameter" && !named ? new RegExp(`^${MEASUREMENT}`, "i").exec(body) : null;
    const dimension = named ?? leading;
    if (!dimension) continue;
    const value = parseMeasurement(dimension[1]);
    const suffix = dimension[2]?.toLowerCase();
    if (ANGULAR_FIELDS.has(field)) {
      if (!suffix || suffix === "°" || suffix === "deg") {
        if (validToolCommentField(field, value)) values[field] = value;
      }
      continue;
    }
    const dimensionUnits = suffix === "mm" ? "mm"
      : suffix === "°" || suffix === "deg" ? undefined
      : suffix ? "in" : units;
    if (!dimensionUnits) {
      unknownUnits = true;
      continue;
    }
    const mm = dimensionUnits === "in" ? value * 25.4 : value;
    if (validToolCommentField(field, mm)) values[field] = mm;
  }
  return {
    id, lineNumber: block.lineNumber, ...block.commentSpans[index], text, values, unknownUnits,
    override: marker?.toLowerCase() === "@tool" && /^override\b/i.test(body),
  };
}

function sameValue(a: string | number | undefined, b: string | number | undefined): boolean {
  return typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-7 : a === b;
}

export function resolveToolComments(
  blocks: TokenizedBlock[],
  machine: MachineType,
  dialect: DialectId,
  table: Record<number, ToolDef>
): { tools: Record<number, ToolDef>; commentTools: Record<number, ToolDef>; drafts: ToolCommentDraft[] } {
  let units: Unit | undefined;
  const byTool = new Map<number, Declaration[]>();
  for (const block of blocks) {
    for (const word of block.words) {
      if (word.letter === "G" && (word.value === 20 || word.value === 21)) units = word.value === 20 ? "in" : "mm";
    }
    block.comments.forEach((comment, index) => {
      const declaration = readDeclaration(comment, block, index, machine, dialect, units);
      if (!declaration) return;
      const group = byTool.get(declaration.id) ?? [];
      group.push(declaration);
      byTool.set(declaration.id, group);
    });
  }

  const commentTools: Record<number, ToolDef> = {};
  const drafts: ToolCommentDraft[] = [];
  for (const [id, group] of byTool) {
    const values: ToolCommentValues = {};
    const duplicateFields = new Set<ToolCommentField>();
    for (const entry of group) {
      for (const field of Object.keys(entry.values) as ToolCommentField[]) {
        const value = entry.values[field];
        if (values[field] !== undefined && !sameValue(value, values[field])) duplicateFields.add(field);
      }
      Object.assign(values, entry.values);
    }
    const first = group[0];
    const existing = table[id];
    const differences = existing && !group.some((entry) => entry.override)
      ? (Object.keys(values) as ToolCommentField[]).filter((field) => !sameValue(values[field], existing[field]))
      : [];
    if (duplicateFields.size) {
      for (const entry of group) drafts.push({
        ...entry, conflict: "duplicate", missing: [], differences: [...duplicateFields],
        message: "Multiple comments give different values for this tool. Edit or ignore one declaration.",
      });
      continue;
    }
    const missing = requiredToolCommentFields(values.type).filter((field) => values[field] === undefined);
    if (missing.length || differences.length) {
      drafts.push({
        ...first, values, missing, differences,
        conflict: differences.length ? "table" : undefined,
        message: differences.length ? "This comment differs from the tool table."
          : group.some((entry) => entry.unknownUnits)
            ? "Enter the missing dimensions in mm or add explicit units to the comment."
            : "Enter the missing tool geometry to resume verification.",
      });
      continue;
    }

    const type = values.type!;
    const diameter = values.diameter!;
    commentTools[id] = {
      id, name: existing?.name ?? `T${id} ${TOOL_COMMENT_TYPES[type]}`,
      type, diameter, fluteLength: values.fluteLength!, stickout: values.stickout!,
      holderDiameter: values.holderDiameter!,
      cornerRadius: values.cornerRadius ?? (type === "ball_endmill" ? diameter / 2 : 0),
      taperAngleDeg: values.taperAngleDeg, isoQuadrant: values.isoQuadrant, grooveWidth: values.grooveWidth,
      wearLength: existing?.wearLength ?? 0, wearRadius: existing?.wearRadius ?? 0,
      color: existing?.color,
    };
  }
  return { tools: { ...table, ...commentTools }, commentTools, drafts };
}

export function formatToolComment(id: number, values: ToolCommentValues, override: boolean): string {
  const parts = [`@tool T${id}`];
  if (override) parts.push("override");
  if (values.type) parts.push(TOOL_COMMENT_TYPES[values.type]);
  for (const field of Object.keys(DIMENSIONS) as Dimension[]) {
    const value = values[field];
    if (value === undefined) continue;
    parts.push(`${TOOL_COMMENT_FIELD_LABELS[field].toLowerCase()} ${Number(value.toFixed(8))}${ANGULAR_FIELDS.has(field) ? "" : " mm"}`);
  }
  return parts.join(" ");
}

export function rewriteToolComment(source: string, draft: ToolCommentDraft, replacement: string): string {
  const lines = source.split(/(\r?\n)/);
  const index = (draft.lineNumber - 1) * 2;
  const line = lines[index];
  if (line?.slice(draft.from, draft.to) !== draft.text) return source;
  lines[index] = line.slice(0, draft.from) + replacement + line.slice(draft.to);
  return lines.join("");
}
