import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import {
  buildSidebarChildThreadMap,
  isSidebarChildThreadLive,
  sidebarSubagentPathKeys,
} from "./SidebarSubagentTree";

const environmentId = EnvironmentId.make("environment-test");
const projectId = ProjectId.make("project-test");
const rootId = ThreadId.make("root-thread");
const childId = ThreadId.make("child-thread");
const grandchildId = ThreadId.make("grandchild-thread");

function subagentThread(
  id: ThreadId,
  parentThreadId: ThreadId,
  overrides: ThreadFixtureOverrides = {},
) {
  return makeThreadFixture({
    environmentId,
    projectId,
    id,
    ...overrides,
    lineage: {
      parentThreadId,
      relationshipToParent: "subagent",
      rootThreadId: rootId,
    },
  });
}

function sideChatThread(id: ThreadId, parentThreadId: ThreadId) {
  return {
    ...subagentThread(id, parentThreadId),
    lineage: {
      parentThreadId,
      relationshipToParent: "subagent" as const,
      rootThreadId: rootId,
      sideChat: true,
    },
  };
}

describe("SidebarSubagentTree data", () => {
  it("groups active children first, then newest settled, ignoring archived, forks, and side chats", () => {
    const root = makeThreadFixture({ environmentId, projectId, id: rootId });
    const running = subagentThread(childId, rootId, { hasPendingApprovals: true });
    const olderSettled = subagentThread(ThreadId.make("older-settled"), rootId, {
      settledOverride: "settled",
      settledAt: "2026-01-02T00:00:00.000Z",
    });
    const newerSettled = subagentThread(ThreadId.make("newer-settled"), rootId, {
      settledOverride: "settled",
      settledAt: "2026-01-03T00:00:00.000Z",
    });
    const archived = subagentThread(ThreadId.make("archived"), rootId, {
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    const sideChat = sideChatThread(ThreadId.make("side-chat"), rootId);
    const fork = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("fork"),
      lineage: { parentThreadId: rootId, relationshipToParent: "fork", rootThreadId: rootId },
    });

    const map = buildSidebarChildThreadMap([
      root,
      olderSettled,
      running,
      newerSettled,
      archived,
      sideChat,
      fork,
    ]);
    const rootKey = scopedThreadKey(scopeThreadRef(environmentId, rootId));
    expect(map.get(rootKey)?.map((thread) => thread.id)).toEqual([
      running.id,
      newerSettled.id,
      olderSettled.id,
    ]);
  });

  it("walks from the active child through its ancestors to the listed root", () => {
    const root = makeThreadFixture({ environmentId, projectId, id: rootId });
    const child = subagentThread(childId, rootId);
    const grandchild = subagentThread(grandchildId, childId);
    const activeRef = scopeThreadRef(environmentId, grandchildId);

    expect([...sidebarSubagentPathKeys([root, child, grandchild], activeRef)].toSorted()).toEqual(
      [
        scopedThreadKey(scopeThreadRef(environmentId, grandchildId)),
        scopedThreadKey(scopeThreadRef(environmentId, childId)),
        scopedThreadKey(scopeThreadRef(environmentId, rootId)),
      ].toSorted(),
    );
  });

  it("treats attention, active runtimes, and failures as live, and completed idle children as settled", () => {
    const settled = subagentThread(childId, rootId, {
      settledOverride: "settled",
      latestRun: {
        runId: "run-1" as never,
        status: "completed",
        assistantMessageId: null,
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-01-02T00:00:00.000Z",
      },
    });
    const approval = subagentThread(ThreadId.make("approval"), rootId, {
      hasPendingApprovals: true,
    });
    const failed = subagentThread(ThreadId.make("failed"), rootId, {
      latestRun: {
        runId: "run-2" as never,
        status: "failed",
        assistantMessageId: null,
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-01-02T00:00:00.000Z",
      },
    });

    expect(isSidebarChildThreadLive(settled)).toBe(false);
    expect(isSidebarChildThreadLive(approval)).toBe(true);
    expect(isSidebarChildThreadLive(failed)).toBe(true);
  });
});
