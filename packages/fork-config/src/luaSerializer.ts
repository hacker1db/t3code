const LUA_KEYWORDS = new Set([
  "and",
  "break",
  "do",
  "else",
  "elseif",
  "end",
  "false",
  "for",
  "function",
  "goto",
  "if",
  "in",
  "local",
  "nil",
  "not",
  "or",
  "repeat",
  "return",
  "then",
  "true",
  "until",
  "while",
]);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function luaString(value: string): string {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f) out += `\\${String(code).padStart(3, "0")}`;
    else out += char;
  }
  return `${out}"`;
}

export const luaKey = (key: string) =>
  IDENTIFIER.test(key) && !LUA_KEYWORDS.has(key) ? key : `[${luaString(key)}]`;

function luaNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`cannot write ${value} as Lua`);
  return String(value);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Deterministic Lua for a JSON value: sorted keys, two-space indents, arrays as sequences.
 * Reading the result back with the evaluator gives the same JSON (`{}` read through a schema).
 */
export function toLua(value: unknown, indent = ""): string {
  if (value === null || value === undefined) return "nil";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return luaNumber(value);
  if (typeof value === "string") return luaString(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "{}";
    const items = value.map((item) => toLua(item, inner));
    const flat = `{ ${items.join(", ")} }`;
    if (!flat.includes("\n") && flat.length + indent.length <= 100) return flat;
    return `{\n${items.map((item) => `${inner}${item},`).join("\n")}\n${indent}}`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .toSorted();
    if (keys.length === 0) return "{}";
    const fields = keys.map((key) => `${luaKey(key)} = ${toLua(value[key], inner)}`);
    const inline = `{ ${fields.join(", ")} }`;
    const flat = keys.every((key) => typeof value[key] !== "object" || value[key] === null);
    if (flat && keys.length <= 4 && inline.length + indent.length <= 100) return inline;
    return `{\n${keys
      .map((key) => `${inner}${luaKey(key)} = ${toLua(value[key], inner)},`)
      .join("\n")}\n${indent}}`;
  }
  throw new Error(`cannot write a ${typeof value} as Lua`);
}

export const luaModule = (value: unknown, header: ReadonlyArray<string> = []) =>
  `${header.map((line) => `-- ${line}\n`).join("")}return ${toLua(value)}\n`;
