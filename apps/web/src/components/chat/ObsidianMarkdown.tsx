import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { extractObsidianSection } from "@t3tools/shared/obsidianMarkdown";
import {
  BugIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  ClipboardListIcon,
  FileTextIcon,
  FlameIcon,
  InfoIcon,
  ListIcon,
  PencilIcon,
  QuoteIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import {
  Children,
  createContext,
  isValidElement,
  use,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { getProjectFileQueryAtom } from "../files/projectFilesQueryState";
import { useEnvironmentQuery } from "../../state/query";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface CalloutPresentation {
  readonly Icon: LucideIcon;
  readonly className: string;
}

const CALLOUT_COLORS = {
  blue: "border-blue-500/70 bg-blue-500/5 [--callout-title:var(--color-blue-600)] dark:[--callout-title:var(--color-blue-400)]",
  cyan: "border-cyan-500/70 bg-cyan-500/5 [--callout-title:var(--color-cyan-600)] dark:[--callout-title:var(--color-cyan-400)]",
  green:
    "border-emerald-500/70 bg-emerald-500/5 [--callout-title:var(--color-emerald-600)] dark:[--callout-title:var(--color-emerald-400)]",
  orange:
    "border-amber-500/70 bg-amber-500/5 [--callout-title:var(--color-amber-600)] dark:[--callout-title:var(--color-amber-500)]",
  red: "border-red-500/70 bg-red-500/5 [--callout-title:var(--color-red-600)] dark:[--callout-title:var(--color-red-400)]",
  purple:
    "border-purple-500/70 bg-purple-500/5 [--callout-title:var(--color-purple-600)] dark:[--callout-title:var(--color-purple-400)]",
  gray: "border-border bg-muted/40 [--callout-title:var(--color-muted-foreground)]",
} as const;

const callout = (Icon: LucideIcon, color: keyof typeof CALLOUT_COLORS): CalloutPresentation => ({
  Icon,
  className: CALLOUT_COLORS[color],
});

// Obsidian's built-in callout types and their aliases; unknown types look like a note.
const CALLOUTS: Record<string, CalloutPresentation> = {
  note: callout(PencilIcon, "blue"),
  info: callout(InfoIcon, "blue"),
  todo: callout(CircleCheckIcon, "blue"),
  abstract: callout(ClipboardListIcon, "cyan"),
  summary: callout(ClipboardListIcon, "cyan"),
  tldr: callout(ClipboardListIcon, "cyan"),
  tip: callout(FlameIcon, "cyan"),
  hint: callout(FlameIcon, "cyan"),
  important: callout(FlameIcon, "cyan"),
  success: callout(CircleCheckIcon, "green"),
  check: callout(CircleCheckIcon, "green"),
  done: callout(CircleCheckIcon, "green"),
  question: callout(CircleHelpIcon, "orange"),
  help: callout(CircleHelpIcon, "orange"),
  faq: callout(CircleHelpIcon, "orange"),
  warning: callout(TriangleAlertIcon, "orange"),
  caution: callout(TriangleAlertIcon, "orange"),
  attention: callout(TriangleAlertIcon, "orange"),
  failure: callout(XIcon, "red"),
  fail: callout(XIcon, "red"),
  missing: callout(XIcon, "red"),
  danger: callout(ZapIcon, "red"),
  error: callout(ZapIcon, "red"),
  bug: callout(BugIcon, "red"),
  example: callout(ListIcon, "purple"),
  quote: callout(QuoteIcon, "gray"),
  cite: callout(QuoteIcon, "gray"),
};

/** The title element the remark plugin put first, and the body after it. */
function splitCalloutChildren(children: ReactNode) {
  const nodes = Children.toArray(children).filter(
    (child) => !(typeof child === "string" && child.trim() === ""),
  );
  const [first, ...body] = nodes;
  const title = isValidElement<{ children?: ReactNode }>(first) ? first.props.children : first;
  return { title, body };
}

export function ObsidianCallout(props: {
  readonly type: string;
  readonly fold: string;
  readonly dir?: string | undefined;
  readonly children: ReactNode;
}) {
  // Own keys only: a `[!constructor]` callout must not reach Object.prototype.
  const presentation = Object.hasOwn(CALLOUTS, props.type) ? CALLOUTS[props.type]! : CALLOUTS.note!;
  const { title, body } = splitCalloutChildren(props.children);
  const [open, setOpen] = useState(props.fold !== "-");
  const heading = (
    <span className="flex min-w-0 items-center gap-1.5 font-medium text-(--callout-title)">
      <presentation.Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{title}</span>
    </span>
  );
  const frame = cn("my-2 rounded-md border-s-2 px-3 py-2", presentation.className);
  if (!props.fold) {
    return (
      <div role="note" data-callout={props.type} dir={props.dir} className={frame}>
        <div data-thread-find-ignore="true">{heading}</div>
        {body.length > 0 ? <div className="mt-1 [&>*:last-child]:mb-0">{body}</div> : null}
      </div>
    );
  }
  return (
    <div data-callout={props.type} dir={props.dir} className={frame}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-1 text-start data-panel-open:[&>svg]:rotate-90">
          {heading}
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground transition-transform"
          />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="mt-1 [&>*:last-child]:mb-0">{body}</div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

export function ObsidianWikilink(props: {
  readonly path: string;
  readonly target: string;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  if (!props.path) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              data-wikilink-unresolved=""
              className="cursor-default text-muted-foreground underline decoration-dashed decoration-muted-foreground/60 underline-offset-2"
            />
          }
        >
          {props.children}
        </TooltipTrigger>
        <TooltipPopup side="top">
          {gt('No note named "{target}" in this vault', { target: props.target })}
        </TooltipPopup>
      </Tooltip>
    );
  }
  const { threadRef } = props;
  const open = (event: MouseEvent<HTMLAnchorElement> | KeyboardEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (threadRef) useRightPanelStore.getState().openFile(threadRef, props.path);
  };
  // No href: a fragment would rewrite the desktop app's hash route.
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            role="link"
            tabIndex={0}
            data-wikilink={props.path}
            onClick={open}
            onKeyDown={(event) => {
              if (event.key === "Enter") open(event);
            }}
            className="cursor-pointer text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.path}</TooltipPopup>
    </Tooltip>
  );
}

export function ObsidianTag(props: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-primary/10 px-1.5 py-px align-baseline text-xs font-medium text-primary">
      {props.children}
    </span>
  );
}

/** How many notes deep an embed is; past the limit an embed shows as a link. */
const ObsidianEmbedDepthContext = createContext(0);
const MAX_EMBED_DEPTH = 2;

export function ObsidianNoteEmbed(props: {
  readonly path: string;
  readonly target: string;
  readonly subpath: string;
  readonly environmentId: ScopedThreadRef["environmentId"] | null;
  readonly cwd: string | undefined;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly block: boolean;
  readonly renderNote: (text: string, sourcePath: string) => ReactNode;
}) {
  const gt = useGT();
  const depth = use(ObsidianEmbedDepthContext);
  // An embed sharing its paragraph stays a link; a note's blocks cannot sit inside a `<p>`.
  const canEmbed =
    props.block &&
    props.path !== "" &&
    props.path.toLowerCase().endsWith(".md") &&
    props.environmentId !== null &&
    props.cwd !== undefined &&
    depth < MAX_EMBED_DEPTH;
  const file = useEnvironmentQuery(
    canEmbed && props.environmentId !== null && props.cwd
      ? getProjectFileQueryAtom(props.environmentId, props.cwd, props.path)
      : null,
  );
  const label = props.subpath ? `${props.target} > ${props.subpath}` : props.target;
  const link = (
    <ObsidianWikilink path={props.path} target={props.target} threadRef={props.threadRef}>
      {label}
    </ObsidianWikilink>
  );
  if (!canEmbed) return link;
  const contents = file.data?.contents;
  const section =
    contents === undefined
      ? null
      : props.subpath
        ? extractObsidianSection(contents, props.subpath)
        : maskMarkdownFrontmatter(contents);
  return (
    <div
      data-obsidian-embed={props.path}
      className="my-2 rounded-md border border-border/70 bg-card/40 px-3 py-2"
    >
      <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
        {link}
      </div>
      {section === null ? (
        <div className="text-xs text-muted-foreground">
          {file.isPending
            ? gt("Loading…")
            : file.error
              ? file.error
              : contents === undefined
                ? null
                : gt('"{subpath}" was not found in this note.', { subpath: props.subpath })}
        </div>
      ) : (
        <ObsidianEmbedDepthContext value={depth + 1}>
          {props.renderNote(section, props.path)}
        </ObsidianEmbedDepthContext>
      )}
    </div>
  );
}
