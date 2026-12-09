// Client/server-safe {{var}} replacement — mirrors agent/prompt_resolver.py._render.
// Lists (Array) join with ", "; missing keys stay literal as "{{name}}" so they're spottable.
export function renderPrompt(template: string, values: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_m, name: string) => {
    if (!(name in values) || values[name] === null || values[name] === undefined) {
      return `{{${name}}}`;
    }
    const v = values[name];
    if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
    return String(v);
  });
}

export interface FillableVar {
  name: string;
  label: string;
  help?: string;
  type: "text" | "textarea" | "list" | "select" | "boolean";
  default?: unknown;
  options?: string[];       // for type === "select"
}

export function defaultsFromVars(vars: FillableVar[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const v of vars) out[v.name] = v.default;
  return out;
}
