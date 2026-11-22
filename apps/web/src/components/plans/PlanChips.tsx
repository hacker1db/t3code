import type { PlanProgress } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";

import { Badge } from "../ui/badge";
import { stageLabel, statusLabel } from "./plansSearch.logic";

export function PlanStatusChip({ status }: { status: string }) {
  const messages = useMessages();
  const variant = status === "active" ? "info" : status === "completed" ? "success" : "secondary";
  return (
    <Badge size="sm" variant={variant}>
      {statusLabel(status, messages)}
    </Badge>
  );
}

export function PlanStageChip({ stage }: { stage: string | null | undefined }) {
  const messages = useMessages();
  if (!stage) return null;
  return (
    <Badge size="sm" variant={stage === "in_progress" ? "warning" : "outline"}>
      {stageLabel(stage, messages)}
    </Badge>
  );
}

export function PlanTagChip({ tag }: { tag: string }) {
  return (
    <span className="inline-flex max-w-32 shrink-0 items-center truncate rounded-full border border-border/70 px-1.5 text-2xs text-muted-foreground">
      #{tag}
    </span>
  );
}

/** Checked of total tasks, with a thin bar; nothing when the plan has no checklist. */
export function PlanProgressMeter({ progress }: { progress: PlanProgress | undefined }) {
  const gt = useGT();
  if (!progress || progress.total === 0) return null;
  const percent = Math.round((progress.checked / progress.total) * 100);
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 tabular-nums"
      role="img"
      aria-label={gt("{checked} of {total} tasks done", {
        checked: progress.checked,
        total: progress.total,
      })}
    >
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span
          className={percent === 100 ? "block h-full bg-success" : "block h-full bg-primary"}
          style={{ width: `${percent}%` }}
        />
      </span>
      <span className="text-2xs">
        {progress.checked}/{progress.total}
      </span>
    </span>
  );
}
