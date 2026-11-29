import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";

import ChatMarkdown from "~/components/ChatMarkdown";
import type { MarkdownExtensions } from "~/markdown/wordsHast";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import {
  parseObsidianProperties,
  type ObsidianProperty,
} from "@t3tools/shared/obsidianFrontmatter";
import { useObsidianVault } from "~/obsidianVault";
import { readThreadShell } from "~/state/entities";

const TAG_PROPERTY_KEYS = new Set(["tags", "tag", "aliases", "alias", "cssclasses"]);

function ObsidianProperties(props: {
  readonly properties: ReadonlyArray<ObsidianProperty>;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  return (
    <dl
      aria-label={gt("Properties")}
      className="mb-4 grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-1 border-b border-border/60 pb-3 text-sm"
    >
      {props.properties.map((property) => (
        <div key={property.key} className="contents">
          <dt className="truncate text-muted-foreground">{property.key}</dt>
          <dd className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
            {property.values.map((value, index) => (
              <ChatMarkdown
                // oxlint-disable-next-line react/no-array-index-key -- a property's values never reorder
                key={index}
                inline
                text={
                  property.key === "tags" || property.key === "tag"
                    ? `#${value.replace(/^#/, "")}`
                    : TAG_PROPERTY_KEYS.has(property.key)
                      ? `\`${value}\``
                      : value
                }
                cwd={props.cwd}
                threadRef={props.threadRef}
                obsidianSourcePath={props.relativePath}
              />
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FileMarkdownPreview(props: {
  readonly cwd: string;
  readonly relativePath: string;
  readonly text: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceMutationId: string | null;
  readonly className?: string;
  readonly extensions?: MarkdownExtensions | undefined;
  readonly onTaskListChange?:
    | ((input: { readonly markerOffset: number; readonly checked: boolean }) => void)
    | undefined;
}) {
  const lastSeparator = Math.max(
    props.relativePath.lastIndexOf("/"),
    props.relativePath.lastIndexOf("\\"),
  );
  const imageBaseDir =
    lastSeparator >= 0
      ? resolvePathLinkTarget(props.relativePath.slice(0, lastSeparator + 1), props.cwd)
      : props.cwd;
  const vault = useObsidianVault(
    props.threadRef.environmentId,
    readThreadShell(props.threadRef)?.projectId ?? null,
    props.cwd,
  );
  const parsedProperties =
    vault && vault.config.propertiesInDocument !== "hidden"
      ? parseObsidianProperties(props.text)
      : null;
  const properties = parsedProperties && parsedProperties.length > 0 ? parsedProperties : null;
  const markdown = (
    <ChatMarkdown
      text={maskMarkdownFrontmatter(props.text)}
      cwd={props.cwd}
      imageBaseDir={imageBaseDir}
      threadRef={props.threadRef}
      workspaceMutationId={props.workspaceMutationId}
      className={properties ? "" : (props.className ?? "mx-auto max-w-4xl px-6 py-5")}
      {...(props.extensions ? { extensions: props.extensions } : {})}
      onTaskListChange={props.onTaskListChange}
      obsidianSourcePath={props.relativePath}
    />
  );

  return properties ? (
    <div className={props.className ?? "mx-auto max-w-4xl px-6 py-5"}>
      <ObsidianProperties
        properties={properties}
        cwd={props.cwd}
        relativePath={props.relativePath}
        threadRef={props.threadRef}
      />
      {markdown}
    </div>
  ) : (
    markdown
  );
}
