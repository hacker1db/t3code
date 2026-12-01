import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, PullRequestRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { m } from "~/i18n/messages";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { readableFailure } from "./pullRequestDetail.logic";
import { parseStackNumbers } from "./pullRequestLinkStack.logic";

/** Stacks this pull request with others in its repository, bottom to top. */
export function PullRequestLinkStackDialog({
  open,
  onOpenChange,
  environmentId,
  reference,
  onLinked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  onLinked: () => void;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [openSeen, setOpenSeen] = useState(open);
  if (openSeen !== open) {
    setOpenSeen(open);
    if (open) setText(`${reference.number}, `);
  }
  const status = useEnvironmentQuery(
    open
      ? pullRequestEnvironment.stackBackend({
          environmentId,
          input: { projectId: reference.projectId },
        })
      : null,
    useMessages(),
  ).data;
  const linkStack = useAtomCommand(pullRequestEnvironment.linkStack, { reportFailure: false });
  const numbers = parseStackNumbers(text);

  const submit = async () => {
    if (pending || numbers === null) return;
    setPending(true);
    const result = await linkStack({
      environmentId,
      input: {
        projectId: reference.projectId,
        repository: reference.repository,
        ...(reference.host === undefined ? {} : { host: reference.host }),
        numbers,
      },
    });
    setPending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: m(msg("Could not stack the pull requests")),
        description: readableFailure(squashAtomCommandFailure(result), m(msg("Try again."))),
      });
      return;
    }
    const linked = result.value;
    toastManager.add({
      type: "success",
      title:
        linked.backend === "gh-stack"
          ? m(msg("Linked into a GitHub stack"))
          : m(msg("Linked into a local stack")),
      ...(linked.fallbackReason === null ? {} : { description: linked.fallbackReason }),
    });
    onLinked();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogPopup className="max-w-md" initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>
            <T>Link into stack</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              List open pull requests in this repository from the bottom of the stack to the top.
              Each one then targets the branch of the one below it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            ref={inputRef}
            aria-label={gt("Pull request numbers, bottom to top")}
            placeholder={gt("41, 42, 43")}
            value={text}
            readOnly={pending}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.repeat || event.nativeEvent.isComposing) return;
              event.preventDefault();
              void submit();
            }}
          />
          <p className="text-muted-foreground text-xs">
            {status === undefined || status === null
              ? gt("Checking how this project stacks pull requests…")
              : status.backend === "gh-stack"
                ? gt("Uses GitHub stacks (gh stack {version}).", {
                    version: status.cli.version ?? "",
                  })
                : status.reason === null
                  ? gt("Uses a local stack: bases are chained and each description lists it.")
                  : gt("Uses a local stack. {reason}", { reason: status.reason })}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            <T>Cancel</T>
          </Button>
          <Button size="sm" disabled={pending || numbers === null} onClick={() => void submit()}>
            {pending ? gt("Linking...") : gt("Link stack")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
