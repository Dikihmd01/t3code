import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  delegatedChildIsWorking,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { formatModelSlugName } from "@t3tools/shared/model";
import { useMessages, useGT, T } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, GitForkIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "../../uiStateStore";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  SidebarProviderStack,
  resolveSidebarThreadStatus,
  TopStatusIcon,
  type SidebarProviderEntry,
} from "./SidebarThreadRow";

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();

/** Threads under a listed parent are shown by the sidebar tree, not by the normal thread list. */
export function sidebarChildThreadKey(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id">,
) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function scopedParentThreadKey(
  environmentId: EnvironmentId,
  parentThreadId: EnvironmentThreadShell["lineage"]["parentThreadId"],
): string | null {
  if (parentThreadId === null) return null;
  return scopedThreadKey(scopeThreadRef(environmentId, parentThreadId));
}

/** Whether a child is still at work, failed, or waiting on the user. */
export function isSidebarChildThreadLive(thread: EnvironmentThreadShell): boolean {
  return (
    threadRuntimeIsActive(thread.runtime) ||
    delegatedChildIsWorking(thread.source) ||
    thread.remoteWorking === true ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    thread.hasActionableProposedPlan ||
    thread.runtime?.status === "failed" ||
    thread.latestRun?.status === "failed"
  );
}

const CHILD_STATUS_RANK: Partial<Record<ThreadListStatus, number>> = {
  approval: 0,
  input: 1,
  action: 2,
  request: 3,
  failed: 4,
  preparing: 5,
  working: 6,
  waiting: 7,
};

function compareSidebarChildThreads(
  left: EnvironmentThreadShell,
  right: EnvironmentThreadShell,
): number {
  const leftLive = isSidebarChildThreadLive(left);
  const rightLive = isSidebarChildThreadLive(right);
  if (leftLive !== rightLive) return leftLive ? -1 : 1;
  if (leftLive) {
    const leftRank =
      CHILD_STATUS_RANK[resolveThreadListRowStatus({ ...left, lastVisitedAt: undefined })] ?? 99;
    const rightRank =
      CHILD_STATUS_RANK[resolveThreadListRowStatus({ ...right, lastVisitedAt: undefined })] ?? 99;
    if (leftRank !== rightRank) return leftRank - rightRank;
  }
  const leftTime = Date.parse(left.settledAt ?? left.updatedAt);
  const rightTime = Date.parse(right.settledAt ?? right.updatedAt);
  if (Number.isFinite(leftTime) && Number.isFinite(rightTime) && leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  return left.id.localeCompare(right.id);
}

/** Direct child threads by their parent thread's scoped key. */
export function buildSidebarChildThreadMap(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>> {
  const childrenByParent = new Map<string, EnvironmentThreadShell[]>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent !== "subagent" || thread.lineage.sideChat === true) {
      continue;
    }
    const parentThreadId = thread.lineage.parentThreadId;
    if (parentThreadId === null || parentThreadId === thread.id) continue;
    const parentKey = scopedParentThreadKey(thread.environmentId, parentThreadId);
    if (parentKey === null) continue;
    const children = childrenByParent.get(parentKey);
    if (children === undefined) childrenByParent.set(parentKey, [thread]);
    else children.push(thread);
  }
  for (const children of childrenByParent.values()) children.sort(compareSidebarChildThreads);
  return childrenByParent;
}

/** Keys from the open thread through every subagent ancestor, including its listed root. */
export function sidebarSubagentPathKeys(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  activeRef: ScopedThreadRef | null,
): ReadonlySet<string> {
  const path = new Set<string>();
  if (activeRef === null) return path;
  const byKey = new Map(threads.map((thread) => [sidebarChildThreadKey(thread), thread] as const));
  let currentKey: string | null = scopedThreadKey(activeRef);
  while (currentKey !== null && !path.has(currentKey)) {
    path.add(currentKey);
    const thread = byKey.get(currentKey);
    if (
      thread === undefined ||
      thread.lineage.relationshipToParent !== "subagent" ||
      thread.lineage.sideChat === true
    ) {
      break;
    }
    currentKey = scopedParentThreadKey(thread.environmentId, thread.lineage.parentThreadId);
  }
  return path;
}

export const SIDEBAR_SUBAGENT_TREE_COLLAPSED_KEY = "t3code:sidebar:collapsed-subagent-trees";
export const MAX_COLLAPSED_SUBAGENT_TREES = 500;

interface SidebarSubagentTreeProps {
  readonly parentKey: string;
  readonly depth?: number | undefined;
  readonly items: ReadonlyArray<EnvironmentThreadShell>;
  readonly childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  readonly activeThreadKey: string | null;
  readonly activePathKeys: ReadonlySet<string>;
  readonly collapsedKeys: ReadonlyArray<string>;
  readonly expandedSettledKeys: ReadonlyArray<string>;
  readonly onToggleCollapsed: (key: string) => void;
  readonly onToggleSettled: (key: string) => void;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
  readonly providerEntriesByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, SidebarProviderEntry>
  >;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
}

function TreeConnector(props: { readonly last: boolean }) {
  return (
    <>
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute left-0 top-0 w-px bg-border/70",
          props.last ? "h-5" : "inset-y-0",
        )}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute left-0 top-5 h-px w-2 bg-border/70"
      />
    </>
  );
}

function ChildTreeToggle(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly compact?: boolean | undefined;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-label={gt`Subagents`}
      aria-expanded={props.expanded}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded text-secondary-label tabular-nums hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.compact ? "h-4 px-0.5 text-2xs" : "h-5 px-1 text-xs",
      )}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onToggle();
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {props.compact ? null : <GitForkIcon aria-hidden className="size-3 shrink-0" />}
      <span>{props.count}</span>
      <ChevronDownIcon
        aria-hidden
        className={cn("size-3 shrink-0 transition-transform", !props.expanded && "-rotate-90")}
      />
    </button>
  );
}

function SidebarChildThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly threadKey: string;
  readonly parentKey: string;
  readonly active: boolean;
  readonly hasChildren: boolean;
  readonly childCount: number;
  readonly childrenExpanded: boolean;
  readonly onToggleChildren: () => void;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
  readonly providerEntriesByEnvironment: ReadonlyMap<
    string,
    ReadonlyMap<string, SidebarProviderEntry>
  >;
  readonly environmentLabelById: ReadonlyMap<EnvironmentId, string>;
}) {
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(props.thread.environmentId, props.thread.id);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[props.threadKey],
  );
  const lastVisitedAt = resolveThreadLastVisitedAt(props.thread.lastVisitedAt, localLastVisitedAt);
  const live = isSidebarChildThreadLive(props.thread);
  const providerEntries =
    props.providerEntriesByEnvironment.get(props.thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES;
  const modelInstanceId =
    props.thread.runtime?.providerInstanceId ?? props.thread.modelSelection.instanceId;
  const providerEntry = providerEntries.get(modelInstanceId) ?? null;
  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === props.thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : formatModelSlugName(props.thread.modelSelection.model);
  const environmentLabel = props.environmentLabelById.get(props.thread.environmentId) ?? null;
  const sidebarStatus = resolveSidebarThreadStatus(props.thread, lastVisitedAt, null, gt);
  const settledRunStatus = props.thread.latestRun?.status ?? null;
  const displayStatus = live
    ? sidebarStatus.topStatus
    : settledRunStatus === "completed"
      ? {
          label: threadRelationshipStatusLabel("completed", m),
          icon: "done" as const,
          className: "text-success-foreground",
        }
      : settledRunStatus === "failed"
        ? {
            label: threadRelationshipStatusLabel("failed", m),
            icon: "failed" as const,
            className: "text-error-foreground",
          }
        : settledRunStatus === "interrupted" || settledRunStatus === "cancelled"
          ? {
              label: threadRelationshipStatusLabel(settledRunStatus, m),
              icon: "done" as const,
              className: "text-muted-foreground",
            }
          : null;
  const showStatusLabel =
    displayStatus !== null &&
    displayStatus.icon !== "working" &&
    displayStatus.icon !== "waiting" &&
    displayStatus.icon !== "done";
  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onOpenThread(threadRef);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      data-sidebar-row={props.threadKey}
      data-sidebar-parent={props.parentKey}
      data-testid="sidebar-row-subagent"
      aria-current={props.active ? "page" : undefined}
      aria-label={props.thread.title}
      className={cn(
        "group/sidebar-child-row relative flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left outline-none transition-colors",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.active
          ? "bg-sidebar-row-active text-sidebar-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover",
      )}
      onClick={() => props.onOpenThread(threadRef)}
      onKeyDown={handleKeyDown}
    >
      <span className="flex size-5 shrink-0 items-center justify-center">
        <SidebarProviderStack thread={props.thread} providerEntryByInstanceId={providerEntries} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className="min-w-0 flex-1 truncate font-medium text-xs leading-5"
            dir={textDirection(props.thread.title)}
          >
            {props.thread.title}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1 overflow-hidden text-2xs text-secondary-label leading-4">
          {environmentLabel ? (
            <span className="min-w-0 truncate">{environmentLabel}</span>
          ) : (
            <span className="min-w-0 truncate">{modelLabel}</span>
          )}
          {props.hasChildren ? (
            <span className="ml-auto inline-flex shrink-0 items-center">
              <ChildTreeToggle
                compact
                count={props.childCount}
                expanded={props.childrenExpanded}
                onToggle={props.onToggleChildren}
              />
            </span>
          ) : null}
        </span>
      </span>
      {displayStatus ? (
        <span
          role="img"
          aria-label={displayStatus.label}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 text-2xs font-medium tabular-nums",
            displayStatus.className,
          )}
        >
          <TopStatusIcon icon={displayStatus.icon} />
          {showStatusLabel ? <span>{displayStatus.label}</span> : null}
        </span>
      ) : null}
    </div>
  );
}

function SidebarChildSummaryRow(props: {
  readonly parentKey: string;
  readonly kind: "settled" | "less";
  readonly count?: number;
  readonly last: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const rowId = `${props.parentKey}:${props.kind}`;
  return (
    <div className="relative pl-3">
      <TreeConnector last={props.last} />
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-parent={props.parentKey}
        aria-label={props.kind === "settled" ? gt`Settled` : gt`Show less`}
        className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-secondary-label text-xs hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={props.onToggle}
      >
        {props.kind === "settled" ? (
          <>
            <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
            <span className="tabular-nums">+{props.count ?? 0}</span>
            <T>Settled</T>
          </>
        ) : (
          <>
            <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
            <T>Show less</T>
          </>
        )}
      </button>
    </div>
  );
}

function SidebarChildTreeItem(props: {
  readonly thread: EnvironmentThreadShell;
  readonly parentKey: string;
  readonly last: boolean;
  readonly tree: SidebarSubagentTreeProps;
}) {
  const threadKey = sidebarChildThreadKey(props.thread);
  const { tree } = props;
  const children = tree.childrenByParent.get(threadKey) ?? [];
  const hasChildren = children.length > 0;
  const childrenExpanded =
    !tree.collapsedKeys.includes(threadKey) || tree.activePathKeys.has(threadKey);
  return (
    <li className="list-none">
      <div className="relative pl-3">
        <TreeConnector last={props.last} />
        <SidebarChildThreadRow
          thread={props.thread}
          threadKey={threadKey}
          parentKey={props.parentKey}
          active={tree.activeThreadKey === threadKey}
          hasChildren={hasChildren}
          childCount={children.length}
          childrenExpanded={childrenExpanded}
          onToggleChildren={() => tree.onToggleCollapsed(threadKey)}
          onOpenThread={tree.onOpenThread}
          providerEntriesByEnvironment={tree.providerEntriesByEnvironment}
          environmentLabelById={tree.environmentLabelById}
        />
      </div>
      {hasChildren && childrenExpanded ? (
        <div className="ml-3">
          <SidebarSubagentTree
            key={threadKey}
            {...tree}
            parentKey={threadKey}
            depth={(tree.depth ?? 0) + 1}
            items={children}
          />
        </div>
      ) : null}
    </li>
  );
}

export function SidebarSubagentTree(props: SidebarSubagentTreeProps) {
  const gt = useGT();
  const activePathKeys = props.activePathKeys;
  const depth = props.depth ?? 0;
  const liveChildren: EnvironmentThreadShell[] = [];
  const settledChildren: EnvironmentThreadShell[] = [];
  for (const child of props.items) {
    const childKey = sidebarChildThreadKey(child);
    if (depth === 0 || isSidebarChildThreadLive(child) || activePathKeys.has(childKey)) {
      liveChildren.push(child);
    } else {
      settledChildren.push(child);
    }
  }
  const settledExpanded = depth > 0 && props.expandedSettledKeys.includes(props.parentKey);
  const shownChildren = settledExpanded ? [...liveChildren, ...settledChildren] : liveChildren;
  const showSettledSummary = depth > 0 && settledChildren.length > 0;
  return (
    <ul
      role="group"
      aria-label={gt`Subagents`}
      className="relative ml-1 mt-0.5 flex flex-col gap-px"
    >
      {shownChildren.map((child, index) => (
        <SidebarChildTreeItem
          key={sidebarChildThreadKey(child)}
          thread={child}
          parentKey={props.parentKey}
          last={!showSettledSummary && !settledExpanded && index === shownChildren.length - 1}
          tree={props}
        />
      ))}
      {showSettledSummary && !settledExpanded ? (
        <li className="list-none">
          <SidebarChildSummaryRow
            parentKey={props.parentKey}
            kind="settled"
            count={settledChildren.length}
            last
            onToggle={() => props.onToggleSettled(props.parentKey)}
          />
        </li>
      ) : null}
      {showSettledSummary && settledExpanded ? (
        <li className="list-none">
          <SidebarChildSummaryRow
            parentKey={props.parentKey}
            kind="less"
            last
            onToggle={() => props.onToggleSettled(props.parentKey)}
          />
        </li>
      ) : null}
    </ul>
  );
}

/** Whether a listed thread should show its subagent tree toggle. */
export function sidebarChildCount(
  childrenByParent: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>,
  threadKey: string,
): number {
  return childrenByParent.get(threadKey)?.length ?? 0;
}
