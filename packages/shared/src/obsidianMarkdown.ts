import type { Blockquote, Paragraph, PhrasingContent, Root, RootContent, Text } from "mdast";
import type { Plugin } from "unified";

/** Workspace-relative paths that a wikilink can name, as the vault's file list gives them. */
export interface ObsidianVaultIndex {
  /** Workspace-relative path of the note or attachment a link names, or null when none matches. */
  readonly resolve: (target: string, sourceDirectory?: string) => string | null;
}

export interface ObsidianAppConfig {
  readonly attachmentFolderPath?: string;
  readonly newLinkFormat?: "shortest" | "relative" | "absolute";
  readonly propertiesInDocument?: "visible" | "hidden" | "source";
}

const VAULT_INTERNAL_FOLDERS = [".obsidian/", ".trash/"];
const MARKDOWN_EXTENSION = ".md";

function normalizeLinkTarget(target: string): string {
  return target.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function joinRelative(directory: string, target: string): string | null {
  const segments = directory === "" ? [] : directory.split("/");
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

const byShortestPath = (left: string, right: string) =>
  left.split("/").length - right.split("/").length || left.localeCompare(right);

/** Resolves links the way Obsidian does: exact vault path, then the shortest path ending in it. */
export function createObsidianVaultIndex(
  filePaths: ReadonlyArray<string>,
  config: ObsidianAppConfig | null = null,
): ObsidianVaultIndex {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of filePaths) {
    if (VAULT_INTERNAL_FOLDERS.some((folder) => path.startsWith(folder))) continue;
    const lower = path.toLowerCase();
    byPath.set(lower, path);
    const name = lower.slice(lower.lastIndexOf("/") + 1);
    const names = byName.get(name);
    if (names) names.push(path);
    else byName.set(name, [path]);
  }
  for (const paths of byName.values()) paths.sort(byShortestPath);
  const attachmentFolder = normalizeLinkTarget(config?.attachmentFolderPath ?? "").toLowerCase();

  const exact = (lower: string) => byPath.get(lower) ?? byPath.get(lower + MARKDOWN_EXTENSION);
  const pick = (candidates: ReadonlyArray<string>) =>
    (attachmentFolder !== "" && attachmentFolder !== "/"
      ? candidates.find((path) => path.toLowerCase().startsWith(`${attachmentFolder}/`))
      : undefined) ?? candidates[0];

  return {
    resolve: (rawTarget, sourceDirectory) => {
      const relative = rawTarget.trim().startsWith(".");
      const target = normalizeLinkTarget(rawTarget);
      if (target === "") return null;
      if (relative && sourceDirectory !== undefined) {
        const joined = joinRelative(sourceDirectory, target);
        const match = joined === null ? undefined : exact(joined.toLowerCase());
        if (match) return match;
      }
      const lower = target.toLowerCase();
      const direct = exact(lower);
      if (direct) return direct;
      const slash = lower.lastIndexOf("/");
      const name = lower.slice(slash + 1);
      const candidates = [
        ...(byName.get(name) ?? []),
        ...(byName.get(name + MARKDOWN_EXTENSION) ?? []),
      ];
      if (slash < 0) return pick(candidates.sort(byShortestPath)) ?? null;
      const suffix = `/${lower}`;
      const matches = candidates.filter((path) => {
        const candidate = path.toLowerCase();
        return candidate.endsWith(suffix) || candidate.endsWith(suffix + MARKDOWN_EXTENSION);
      });
      return pick(matches.sort(byShortestPath)) ?? null;
    },
  };
}

export function parseObsidianAppConfig(contents: string | null | undefined): ObsidianAppConfig {
  if (!contents) return {};
  try {
    const parsed: unknown = JSON.parse(contents);
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    const linkFormat = record.newLinkFormat;
    const properties = record.propertiesInDocument;
    return {
      ...(typeof record.attachmentFolderPath === "string"
        ? { attachmentFolderPath: record.attachmentFolderPath }
        : {}),
      ...(linkFormat === "shortest" || linkFormat === "relative" || linkFormat === "absolute"
        ? { newLinkFormat: linkFormat }
        : {}),
      ...(properties === "visible" || properties === "hidden" || properties === "source"
        ? { propertiesInDocument: properties }
        : {}),
    };
  } catch {
    return {};
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Inline code spans are matched first so a `%%` inside one is kept.
const COMMENT = /(`+)[^`]*?\1|%%[\s\S]*?(?:%%|$)/g;

/**
 * Blanks `%%comments%%` outside code, keeping line breaks and offsets so task edits still land.
 * Fenced blocks are skipped whole because Mermaid uses `%%` for its own comments.
 */
export function maskObsidianComments(markdown: string): string {
  if (!markdown.includes("%%")) return markdown;
  const lines = markdown.split(/(?<=\n)/);
  let fence: string | null = null;
  let prose = "";
  let output = "";
  const flushProse = () => {
    output += prose.replace(COMMENT, (match, code: string | undefined) =>
      code === undefined ? match.replace(/[^\r\n]/g, " ") : match,
    );
    prose = "";
  };
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1];
    if (fence !== null) {
      output += line;
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (marker !== undefined) {
      flushProse();
      fence = marker;
      output += line;
      continue;
    }
    prose += line;
  }
  flushProse();
  return output;
}

interface ObsidianHastData {
  hName?: string;
  hProperties?: Record<string, unknown>;
}

type ObsidianNode = { type: string; data?: ObsidianHastData; children?: ObsidianNode[] };

const SKIPPED_PARENTS = new Set([
  "code",
  "inlineCode",
  "math",
  "inlineMath",
  "html",
  "link",
  "linkReference",
  "definition",
]);

const INLINE_SYNTAX =
  /(!?)\[\[([^[\]\n]+)\]\]|==(?=[^=\s])([^=\n]*[^=\s])==|(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

const EMBEDDED_IMAGE = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i;
const EMBEDDED_MEDIA = /\.(?:mp3|m4a|ogg|wav|flac|mp4|webm|mov|mkv|ogv|pdf)$/i;

function obsidianHeadingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

function splitLinkText(inner: string) {
  const pipe = inner.indexOf("|");
  const destination = pipe >= 0 ? inner.slice(0, pipe) : inner;
  const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : "";
  const hash = destination.indexOf("#");
  const target = (hash >= 0 ? destination.slice(0, hash) : destination).trim();
  const subpath = hash >= 0 ? destination.slice(hash + 1).trim() : "";
  return { target, subpath, alias };
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

interface InlineContext {
  readonly index: ObsidianVaultIndex;
  readonly cwd: string;
  readonly sourceDirectory?: string | undefined;
}

function wikilinkNode(inner: string, context: InlineContext): ObsidianNode {
  const { target, subpath, alias } = splitLinkText(inner);
  const label =
    alias || (target && subpath ? `${target} > ${subpath}` : target || subpath.replace(/^\^/, ""));
  const text: ObsidianNode = { type: "text", value: label } as ObsidianNode;
  if (target === "") {
    return {
      type: "link",
      url: `#${obsidianHeadingSlug(subpath)}`,
      children: [text],
    } as ObsidianNode;
  }
  const resolved = context.index.resolve(target, context.sourceDirectory);
  return {
    type: "obsidianLink",
    data: {
      hName: "a",
      hProperties: {
        dataWikilink: resolved ?? "",
        dataWikilinkTarget: target,
        ...(subpath ? { dataWikilinkSubpath: subpath } : {}),
        ...(resolved === null ? { dataWikilinkUnresolved: true } : {}),
      },
    },
    children: [text],
  };
}

function embedNode(inner: string, context: InlineContext): ObsidianNode {
  const { target, subpath, alias } = splitLinkText(inner);
  const resolved = target ? context.index.resolve(target, context.sourceDirectory) : null;
  if (resolved !== null && (EMBEDDED_IMAGE.test(resolved) || EMBEDDED_MEDIA.test(resolved))) {
    // `![[image.png|300]]` sizes the image; any other alias is its alt text.
    const size = /^(\d+)(?:x(\d+))?$/.exec(alias);
    return {
      type: "image",
      url: `${context.cwd.replace(/\/+$/, "")}/${encodePath(resolved)}`,
      alt: size ? resolved.slice(resolved.lastIndexOf("/") + 1) : alias || target,
      ...(size ? { data: { hProperties: { width: size[1], height: size[2] } } } : {}),
    } as unknown as ObsidianNode;
  }
  return {
    type: "obsidianEmbed",
    data: {
      hName: "span",
      hProperties: {
        dataObsidianEmbed: resolved ?? "",
        dataObsidianEmbedTarget: target || subpath,
        ...(subpath ? { dataObsidianEmbedSubpath: subpath } : {}),
        ...(resolved === null ? { dataObsidianEmbedUnresolved: true } : {}),
      },
    },
    children: [{ type: "text", value: alias || target } as ObsidianNode],
  };
}

function splitInlineSyntax(node: Text, context: InlineContext): ObsidianNode[] | null {
  const value = node.value;
  if (!value.includes("[[") && !value.includes("==") && !value.includes("#")) return null;
  const parts: ObsidianNode[] = [];
  let offset = 0;
  const pushText = (text: string) => {
    if (text) parts.push({ type: "text", value: text } as ObsidianNode);
  };
  for (const match of value.matchAll(INLINE_SYNTAX)) {
    const [whole, bang, linkInner, highlight, tagLead, tag] = match;
    const start = match.index;
    if (linkInner !== undefined) {
      pushText(value.slice(offset, start));
      parts.push(bang ? embedNode(linkInner, context) : wikilinkNode(linkInner, context));
    } else if (highlight !== undefined) {
      pushText(value.slice(offset, start));
      parts.push({
        type: "obsidianHighlight",
        data: { hName: "mark" },
        children: [{ type: "text", value: highlight } as ObsidianNode],
      });
    } else if (tag !== undefined && !/^\d+$/.test(tag)) {
      pushText(value.slice(offset, start) + (tagLead ?? ""));
      parts.push({
        type: "obsidianTag",
        data: { hName: "span", hProperties: { dataObsidianTag: tag } },
        children: [{ type: "text", value: `#${tag}` } as ObsidianNode],
      });
    } else {
      continue;
    }
    offset = start + whole.length;
  }
  if (offset === 0) return null;
  pushText(value.slice(offset));
  return parts;
}

function rewriteInline(parent: ObsidianNode, context: InlineContext) {
  const children = parent.children;
  if (!children) return;
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!;
    if (child.type === "text") {
      const parts = splitInlineSyntax(child as unknown as Text, context);
      if (parts) {
        children.splice(index, 1, ...parts);
        index += parts.length - 1;
      }
      continue;
    }
    if (!SKIPPED_PARENTS.has(child.type) && !child.type.startsWith("obsidian")) {
      rewriteInline(child, context);
    }
  }
}

const CALLOUT_MARKER = /^\[!([\w-]+)\]([+-]?)[ \t]*/;

function readCallout(blockquote: Blockquote) {
  const alert = (blockquote.data as ObsidianHastData | undefined)?.hProperties?.dataAlert;
  const first = blockquote.children[0];
  let type: string | null = typeof alert === "string" ? alert : null;
  let fold = "";
  let title: PhrasingContent[] = [];
  if (type === null) {
    if (first?.type !== "paragraph") return;
    const head = first.children[0];
    if (head?.type !== "text") return;
    const marker = CALLOUT_MARKER.exec(head.value);
    if (!marker) return;
    type = marker[1]!.toLowerCase();
    fold = marker[2] ?? "";
    head.value = head.value.slice(marker[0].length);
    // The title runs to the end of the marker's line; the rest of the paragraph is body.
    const children = first.children;
    let split = children.length;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      if (child.type === "break") {
        split = index;
        children.splice(index, 1);
        break;
      }
      if (child.type !== "text") continue;
      const newline = child.value.indexOf("\n");
      if (newline < 0) continue;
      const rest = child.value.slice(newline + 1);
      child.value = child.value.slice(0, newline);
      split = index + 1;
      if (rest) children.splice(index + 1, 0, { type: "text", value: rest });
      break;
    }
    title = children.splice(0, split).filter((child) => child.type !== "text" || child.value);
    if (children.length === 0) blockquote.children.shift();
  }
  const label = type.charAt(0).toUpperCase() + type.slice(1).replaceAll("-", " ");
  const titleNode: Paragraph = {
    type: "paragraph",
    children: title.length > 0 ? title : [{ type: "text", value: label }],
    data: {
      hName: fold ? "summary" : "p",
      hProperties: { dataCalloutTitle: type },
    } as Paragraph["data"],
  };
  blockquote.children.unshift(titleNode);
  const data = (blockquote.data ?? {}) as ObsidianHastData;
  const { dataAlert: _alert, ...properties } = data.hProperties ?? {};
  blockquote.data = {
    ...data,
    hProperties: { ...properties, dataCallout: type, ...(fold ? { dataCalloutFold: fold } : {}) },
  } as Blockquote["data"];
}

function visitBlocks(node: Root | RootContent) {
  if (!("children" in node)) return;
  for (const child of node.children) visitBlocks(child as RootContent);
  if (node.type === "blockquote") readCallout(node);
}

/** A paragraph holding only a note embed renders as a block, so the note never nests in a `<p>`. */
function liftBlockEmbeds(node: ObsidianNode) {
  for (const child of node.children ?? []) {
    if (child.type !== "paragraph") {
      liftBlockEmbeds(child);
      continue;
    }
    const meaningful = (child.children ?? []).filter(
      (inline) => !(inline.type === "text" && !(inline as unknown as Text).value.trim()),
    );
    if (meaningful.length === 1 && meaningful[0]!.type === "obsidianEmbed") {
      const embed = meaningful[0]!;
      child.data = { hName: "div", hProperties: { ...embed.data?.hProperties } };
      child.children = embed.children ?? [];
    }
  }
}

const BLOCK_ID = /[ \t]+\^[\w-]+[ \t]*$/;

/** Obsidian hides the `^block-id` that ends a paragraph or list item. */
function hideBlockIds(node: ObsidianNode) {
  for (const child of node.children ?? []) {
    if (child.type === "paragraph") {
      const last = child.children?.at(-1) as Text | undefined;
      if (last?.type === "text") last.value = last.value.replace(BLOCK_ID, "");
    } else {
      hideBlockIds(child);
    }
  }
}

export interface ObsidianRemarkOptions {
  readonly index: ObsidianVaultIndex;
  /** Absolute vault root, so embedded media resolves the same from any note. */
  readonly cwd: string;
  /** Workspace-relative folder of the note being rendered, for `./` and `../` links. */
  readonly sourceDirectory?: string | undefined;
}

/** Obsidian syntax on top of the chat pipeline. Runs after GitHub alerts so `[!note]` becomes a callout. */
export const remarkObsidian: Plugin<[ObsidianRemarkOptions], Root> = (options) => (tree) => {
  visitBlocks(tree);
  rewriteInline(tree as unknown as ObsidianNode, options);
  liftBlockEmbeds(tree as unknown as ObsidianNode);
  hideBlockIds(tree as unknown as ObsidianNode);
};

/** Attributes the Obsidian nodes carry through the chat sanitizer. */
export const OBSIDIAN_SANITIZE_ATTRIBUTES = {
  a: ["dataWikilink", "dataWikilinkTarget", "dataWikilinkSubpath", "dataWikilinkUnresolved"],
  span: [
    "dataObsidianTag",
    "dataObsidianEmbed",
    "dataObsidianEmbedTarget",
    "dataObsidianEmbedSubpath",
    "dataObsidianEmbedUnresolved",
  ],
  div: [
    "dataObsidianEmbed",
    "dataObsidianEmbedTarget",
    "dataObsidianEmbedSubpath",
    "dataObsidianEmbedUnresolved",
  ],
  blockquote: ["dataCallout", "dataCalloutFold"],
  p: ["dataCalloutTitle"],
  summary: ["dataCalloutTitle"],
} as const;

export const OBSIDIAN_SANITIZE_TAG_NAMES = ["mark"] as const;

const HEADING_LINE = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;

/**
 * The part of a note an embed names: a `#heading` runs to the next heading at its level or above,
 * a `#^block` is the paragraph or list item ending in that id. Null when the subpath is not found.
 */
export function extractObsidianSection(markdown: string, subpath: string): string | null {
  const lines = markdown.split(/\r?\n/);
  if (subpath.startsWith("^")) {
    const marker = new RegExp(String.raw`\s\^${subpath.slice(1).replace(/[^\w-]/g, "")}\s*$`);
    const at = lines.findIndex((line) => marker.test(line));
    if (at < 0) return null;
    let start = at;
    while (
      start > 0 &&
      lines[start - 1]!.trim() !== "" &&
      !/^\s*(?:[-*+]|\d+[.)])\s/.test(lines[start]!)
    ) {
      start--;
    }
    return lines
      .slice(start, at + 1)
      .join("\n")
      .replace(marker, "");
  }
  // `[[note#a#b]]` names a nested heading; the last one is the section.
  const wanted = obsidianHeadingSlug(subpath.split("#").at(-1) ?? subpath);
  let fence = false;
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^ {0,3}(?:`{3,}|~{3,})/.test(line)) fence = !fence;
    if (fence) continue;
    const heading = HEADING_LINE.exec(line);
    if (!heading) continue;
    const depth = heading[1]!.length;
    if (start >= 0 && depth <= level) return lines.slice(start, index).join("\n");
    if (start < 0 && obsidianHeadingSlug(heading[2]!) === wanted) {
      start = index;
      level = depth;
    }
  }
  return start >= 0 ? lines.slice(start).join("\n") : null;
}
