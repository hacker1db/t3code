import type { Element, ElementContent, Root, Text } from "hast";
import { sanitize, type Schema } from "hast-util-sanitize";

import { CHAT_MARKDOWN_SANITIZE_SCHEMA } from "./markdownHast.ts";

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

// Elements whose text is not prose: Obsidian syntax inside them stays as written.
const SKIPPED_ELEMENTS = new Set([
  "code",
  "pre",
  "a",
  "svg",
  "math",
  "script",
  "style",
  "textarea",
]);

const INLINE_SYNTAX =
  /(!?)\[\[([^[\]\n]+)\]\]|==(?=[^=\s])([^=\n]*[^=\s])==|(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

const EMBEDDED_IMAGE = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i;
const EMBEDDED_MEDIA = /\.(?:mp3|m4a|ogg|wav|flac|mp4|webm|mov|mkv|ogv|pdf)$/i;

// Characters a Markdown image destination percent-encodes.
const UNSAFE_URL_CHARACTERS = /[\\[\]`{}|^"<> ]/g;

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

const textNode = (value: string): Text => ({ type: "text", value });

const element = (
  tagName: string,
  properties: Element["properties"],
  children: ElementContent[] = [],
): Element => ({ type: "element", tagName, properties, children });

const isElement = (node: unknown, tagName?: string): node is Element =>
  (node as Element | undefined)?.type === "element" &&
  (tagName === undefined || (node as Element).tagName === tagName);

function wikilinkNode(inner: string, options: ObsidianMarkdownOptions): Element {
  const { target, subpath, alias } = splitLinkText(inner);
  const label =
    alias || (target && subpath ? `${target} > ${subpath}` : target || subpath.replace(/^\^/, ""));
  if (target === "") {
    return element("a", { href: `#${obsidianHeadingSlug(subpath)}` }, [textNode(label)]);
  }
  const resolved = options.index.resolve(target, options.sourceDirectory);
  return element(
    "a",
    {
      dataWikilink: resolved ?? "",
      dataWikilinkTarget: target,
      ...(subpath ? { dataWikilinkSubpath: subpath } : {}),
      ...(resolved === null ? { dataWikilinkUnresolved: true } : {}),
    },
    [textNode(label)],
  );
}

function embedNode(inner: string, options: ObsidianMarkdownOptions): Element {
  const { target, subpath, alias } = splitLinkText(inner);
  const resolved = target ? options.index.resolve(target, options.sourceDirectory) : null;
  if (resolved !== null && (EMBEDDED_IMAGE.test(resolved) || EMBEDDED_MEDIA.test(resolved))) {
    // `![[image.png|300]]` sizes the image; any other alias is its alt text.
    const size = /^(\d+)(?:x(\d+))?$/.exec(alias);
    const src = `${options.cwd.replace(/\/+$/, "")}/${encodePath(resolved)}`;
    return element("img", {
      src: src.replace(UNSAFE_URL_CHARACTERS, (character) => encodeURIComponent(character)),
      alt: size ? resolved.slice(resolved.lastIndexOf("/") + 1) : alias || target,
      ...(size ? { width: size[1], ...(size[2] ? { height: size[2] } : {}) } : {}),
    });
  }
  return element(
    "span",
    {
      dataObsidianEmbed: resolved ?? "",
      dataObsidianEmbedTarget: target || subpath,
      ...(subpath ? { dataObsidianEmbedSubpath: subpath } : {}),
      ...(resolved === null ? { dataObsidianEmbedUnresolved: true } : {}),
    },
    [textNode(alias || target)],
  );
}

function splitInlineSyntax(
  value: string,
  options: ObsidianMarkdownOptions,
): ElementContent[] | null {
  if (!value.includes("[[") && !value.includes("==") && !value.includes("#")) return null;
  const parts: ElementContent[] = [];
  let offset = 0;
  const pushText = (text: string) => {
    if (text) parts.push(textNode(text));
  };
  for (const match of value.matchAll(INLINE_SYNTAX)) {
    const [whole, bang, linkInner, highlight, tagLead, tag] = match;
    const start = match.index;
    if (linkInner !== undefined) {
      pushText(value.slice(offset, start));
      parts.push(bang ? embedNode(linkInner, options) : wikilinkNode(linkInner, options));
    } else if (highlight !== undefined) {
      pushText(value.slice(offset, start));
      parts.push(element("mark", {}, [textNode(highlight)]));
    } else if (tag !== undefined && !/^\d+$/.test(tag)) {
      pushText(value.slice(offset, start) + (tagLead ?? ""));
      parts.push(element("span", { dataObsidianTag: tag }, [textNode(`#${tag}`)]));
    } else {
      continue;
    }
    offset = start + whole.length;
  }
  if (offset === 0) return null;
  pushText(value.slice(offset));
  return parts;
}

function rewriteInline(parent: Root | Element, options: ObsidianMarkdownOptions) {
  const children = parent.children as ElementContent[];
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!;
    if (child.type === "text") {
      const parts = splitInlineSyntax(child.value, options);
      if (parts) {
        children.splice(index, 1, ...parts);
        index += parts.length - 1;
      }
      continue;
    }
    if (child.type !== "element" || SKIPPED_ELEMENTS.has(child.tagName)) continue;
    // Math waits under an empty placeholder; Obsidian's own elements are already built.
    if (Object.keys(child.properties).some((key) => key.startsWith("dataObsidian"))) continue;
    rewriteInline(child, options);
  }
}

const CALLOUT_MARKER = /^\[!([\w-]+)\]([+-]?)[ \t]*/;

function readCallout(blockquote: Element) {
  const alert = blockquote.properties.dataAlert;
  // Assistant insights use the quote syntax too, and keep their own presentation.
  if (alert === "insight") return;
  const paragraphAt = blockquote.children.findIndex((child) => child.type === "element");
  const first = blockquote.children[paragraphAt];
  let type: string | null = typeof alert === "string" ? alert : null;
  let fold = "";
  let title: ElementContent[] = [];
  if (type === null) {
    if (!isElement(first, "p")) return;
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
      if (isElement(child, "br")) {
        split = index;
        children.splice(index, 1);
        const next = children[index];
        if (next?.type === "text") next.value = next.value.replace(/^\r?\n/, "");
        break;
      }
      if (child.type !== "text") continue;
      const newline = child.value.indexOf("\n");
      if (newline < 0) continue;
      const rest = child.value.slice(newline + 1);
      child.value = child.value.slice(0, newline);
      split = index + 1;
      if (rest) children.splice(index + 1, 0, textNode(rest));
      break;
    }
    title = children
      .splice(0, split)
      .filter((child) => child.type !== "text" || child.value !== "");
    if (children.every((child) => child.type === "text" && child.value.trim() === "")) {
      blockquote.children.splice(paragraphAt, 1);
    }
  }
  const label = type.charAt(0).toUpperCase() + type.slice(1).replaceAll("-", " ");
  const titleNode = element(fold ? "summary" : "p", { dataCalloutTitle: type }, [
    ...(title.length > 0 ? title : [textNode(label)]),
  ]);
  blockquote.children.splice(Math.max(paragraphAt, 0), 0, titleNode);
  const { dataAlert: _alert, ...properties } = blockquote.properties;
  blockquote.properties = {
    ...properties,
    dataCallout: type,
    ...(fold ? { dataCalloutFold: fold } : {}),
  };
}

function visitBlocks(node: Root | Element) {
  for (const child of node.children) {
    if (child.type === "element") visitBlocks(child);
  }
  if (isElement(node, "blockquote")) readCallout(node);
}

/** A paragraph holding only a note embed renders as a block, so the note never nests in a `<p>`. */
function liftBlockEmbeds(node: Root | Element) {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName !== "p") {
      liftBlockEmbeds(child);
      continue;
    }
    const meaningful = child.children.filter(
      (inline) => !(inline.type === "text" && !inline.value.trim()),
    );
    const embed = meaningful[0];
    if (
      meaningful.length === 1 &&
      isElement(embed, "span") &&
      "dataObsidianEmbed" in embed.properties
    ) {
      child.tagName = "div";
      child.properties = { ...embed.properties };
      child.children = embed.children;
    }
  }
}

const BLOCK_ID = /[ \t]+\^[\w-]+[ \t]*(\r?\n)?$/;
const BLOCK_ELEMENTS = new Set(["p", "ul", "ol", "pre", "blockquote", "div", "table"]);

/** Obsidian hides the `^block-id` that ends a paragraph or list item. */
function hideBlockIds(node: Root | Element) {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "p" || child.tagName === "li") {
      // A tight list item's text sits in the item itself, before any nested block.
      const blockAt = child.children.findIndex(
        (inline) => inline.type === "element" && BLOCK_ELEMENTS.has(inline.tagName),
      );
      const inline = blockAt < 0 ? child.children : child.children.slice(0, blockAt);
      const last = inline.findLast((item) => item.type !== "text" || item.value.trim() !== "");
      if (last?.type === "text") last.value = last.value.replace(BLOCK_ID, "$1");
    }
    if (child.tagName !== "p") hideBlockIds(child);
  }
}

export interface ObsidianMarkdownOptions {
  readonly index: ObsidianVaultIndex;
  /** Absolute vault root, so embedded media resolves the same from any note. */
  readonly cwd: string;
  /** Workspace-relative folder of the note being rendered, for `./` and `../` links. */
  readonly sourceDirectory?: string | undefined;
}

/**
 * Obsidian syntax on chat Markdown's hast, before it is sanitized. Runs after GitHub alerts are
 * read, so `[!note]` becomes a callout too.
 */
export function obsidianHast(tree: Root, options: ObsidianMarkdownOptions): void {
  visitBlocks(tree);
  rewriteInline(tree, options);
  liftBlockEmbeds(tree);
  hideBlockIds(tree);
}

/** Attributes the Obsidian elements carry through the chat sanitizer. */
const OBSIDIAN_SANITIZE_ATTRIBUTES: Record<string, ReadonlyArray<string>> = {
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
};

const baseAttributes = (CHAT_MARKDOWN_SANITIZE_SCHEMA.attributes ?? {}) as Record<
  string,
  ReadonlyArray<unknown>
>;

const OBSIDIAN_SANITIZE_SCHEMA: Schema = {
  ...CHAT_MARKDOWN_SANITIZE_SCHEMA,
  tagNames: [...(CHAT_MARKDOWN_SANITIZE_SCHEMA.tagNames ?? []), "mark"],
  attributes: {
    ...baseAttributes,
    ...Object.fromEntries(
      Object.entries(OBSIDIAN_SANITIZE_ATTRIBUTES).map(([tag, names]) => [
        tag,
        [...(baseAttributes[tag] ?? []), ...names],
      ]),
    ),
  } as Schema["attributes"],
};

/** Sanitizes chat hast that `obsidianHast` changed, keeping the elements it added. */
export const sanitizeObsidianChatHast = (tree: Root): Root =>
  sanitize(tree, OBSIDIAN_SANITIZE_SCHEMA) as Root;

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
