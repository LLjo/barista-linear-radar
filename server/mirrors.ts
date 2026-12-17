import { createHash } from "crypto";
import type { DelegateComment, DelegateKind } from "./types.js";

/** How far apart an activity and its mirror comment may be created. */
export const MIRROR_MS = 60_000;
/** How long a message is remembered after a poll last saw it. */
export const REMEMBER_MS = 30 * 24 * 3600_000;

export const bodyHash = (body: string) => createHash("sha256").update(body.trim()).digest("hex");

/** Whether a comment and an activity are one message: the same text, created within {@link MIRROR_MS}. */
export const sameMessage = (a: { body: string; at: string }, b: { body: string; at: string }) =>
  bodyHash(a.body) === bodyHash(b.body) && Math.abs(Date.parse(a.at) - Date.parse(b.at)) <= MIRROR_MS;

/** An agent message as the event log holds it: its key and kind, and the comment that mirrors it once one is seen. */
export interface KnownActivity {
  /** The event key: the activity id, or the comment id when the pair was first seen together. */
  id: string;
  issueId: string;
  bodyHash: string;
  at: string;
  kind: DelegateKind;
  commentId?: string;
  /** The activity, when the pair is logged under the comment's key. */
  activityId?: string;
}

/** Agent messages a workspace's polls logged, so a mirror comment keeps one key and kind whatever Linear shows later. */
export interface ActivityMemory {
  known(workspaceId: string): KnownActivity[];
  /** Records or refreshes what this poll saw; forgets what no poll has seen for {@link REMEMBER_MS}. */
  remember(workspaceId: string, seen: KnownActivity[]): void;
  forget(workspaceId: string): void;
}

const isActivity = (c: DelegateComment) => !!c.kind && c.kind !== "comment" && !c.mirrorOf;

const knownOf = (c: DelegateComment, id: string, kind: DelegateKind, more: Pick<KnownActivity, "commentId" | "activityId"> = {}): KnownActivity => ({
  id, issueId: c.issue.id, bodyHash: bodyHash(c.body), at: c.at, kind, ...more,
});

/**
 * One poll's delegate list with every mirror comment under the key and kind its message was first logged with, and
 * the messages it saw (to remember). A comment and an activity are one message whichever Linear shows first, and
 * stay so after either leaves the page.
 */
export function foldMirrors(list: DelegateComment[], known: KnownActivity[]): { list: DelegateComment[]; seen: KnownActivity[] } {
  const byId = new Map(known.map((k) => [k.id, k]));
  const byComment = new Map(known.filter((k) => k.commentId).map((k) => [k.commentId!, k]));
  const byActivity = new Map(known.filter((k) => k.activityId).map((k) => [k.activityId!, k]));
  const seen: KnownActivity[] = [];
  const out = list.map((c) => {
    if (isActivity(c)) {
      const pair = byActivity.get(c.id);
      if (pair) {
        seen.push(pair);
        return { ...c, id: pair.id, kind: pair.kind };
      }
      seen.push(byId.get(c.id) ?? knownOf(c, c.id, c.kind!));
      return c;
    }
    const hash = bodyHash(c.body);
    const k = byComment.get(c.id) ?? (c.mirrorOf && byId.get(c.mirrorOf)) ??
      known.find((a) => a.issueId === c.issue.id && a.bodyHash === hash && Math.abs(Date.parse(a.at) - Date.parse(c.at)) <= MIRROR_MS);
    if (k) {
      seen.push({ ...k, commentId: c.id });
      return { ...c, id: k.id, kind: k.kind };
    }
    if (c.mirrorOf) seen.push(knownOf(c, c.id, c.kind!, { commentId: c.id, activityId: c.mirrorOf }));
    return c;
  });
  return { list: out, seen };
}

/** An {@link ActivityMemory} that lives as long as the process (tests, and the default). */
export function memoryActivities(now = () => Date.now()): ActivityMemory {
  const byWs = new Map<string, Map<string, KnownActivity & { seenAt: number }>>();
  return {
    known: (ws) => [...(byWs.get(ws)?.values() ?? [])].map(({ seenAt: _, ...k }) => k),
    remember(ws, seen) {
      const m = byWs.get(ws) ?? new Map<string, KnownActivity & { seenAt: number }>();
      const t = now();
      for (const k of seen) m.set(k.id, { ...m.get(k.id), ...k, seenAt: t });
      for (const [id, k] of m) if (k.seenAt < t - REMEMBER_MS) m.delete(id);
      byWs.set(ws, m);
    },
    forget: (ws) => void byWs.delete(ws),
  };
}
