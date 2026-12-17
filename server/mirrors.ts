import { createHash } from "crypto";
import type { DelegateComment, DelegateKind } from "./types.js";

/** How far apart an activity and its mirror comment may be created. */
export const MIRROR_MS = 60_000;
/** How long an activity is remembered for a mirror comment that shows up later (before the newest one remembered). */
export const REMEMBER_MS = 30 * 24 * 3600_000;

/** The oldest `at` still worth remembering once `acts` are in; null when there is nothing new. */
export const rememberFloor = (acts: KnownActivity[]): string | null =>
  acts.length ? new Date(Math.max(...acts.map((a) => Date.parse(a.at))) - REMEMBER_MS).toISOString() : null;

export const bodyHash = (body: string) => createHash("sha256").update(body.trim()).digest("hex");

/** Whether a comment and an activity are one message: the same text, created within {@link MIRROR_MS}. */
export const sameMessage = (a: { body: string; at: string }, b: { body: string; at: string }) =>
  bodyHash(a.body) === bodyHash(b.body) && Math.abs(Date.parse(a.at) - Date.parse(b.at)) <= MIRROR_MS;

/** An agent activity that stood in the event log under its own id. */
export interface KnownActivity {
  id: string;
  issueId: string;
  bodyHash: string;
  at: string;
  kind: DelegateKind;
}

/** Activities a workspace's polls logged under their own id, so a mirror comment seen later keeps that key. */
export interface ActivityMemory {
  known(workspaceId: string): KnownActivity[];
  remember(workspaceId: string, acts: KnownActivity[]): void;
  forget(workspaceId: string): void;
}

/** The activities in a poll's list that stand on their own (not folded into a mirror comment). */
export const standaloneActivities = (list: DelegateComment[]): KnownActivity[] =>
  list
    .filter((c) => c.kind && c.kind !== "comment" && !c.mirrorOf)
    .map((c) => ({ id: c.id, issueId: c.issue.id, bodyHash: bodyHash(c.body), at: c.at, kind: c.kind! }));

/**
 * A comment that mirrors an activity already logged under the activity's id takes that key and kind, so the one
 * message fires once whichever of the two Linear showed first.
 */
export function foldMirrors(list: DelegateComment[], known: KnownActivity[]): DelegateComment[] {
  if (!known.length) return list;
  const byId = new Map(known.map((k) => [k.id, k]));
  return list.map((c) => {
    if (c.kind && c.kind !== "comment" && !c.mirrorOf) return c;
    const hash = bodyHash(c.body);
    const k = (c.mirrorOf && byId.get(c.mirrorOf)) ||
      known.find((a) => a.issueId === c.issue.id && a.bodyHash === hash && Math.abs(Date.parse(a.at) - Date.parse(c.at)) <= MIRROR_MS);
    return k ? { ...c, id: k.id, kind: k.kind } : c;
  });
}

/** An {@link ActivityMemory} that lives as long as the process (tests, and the default). */
export function memoryActivities(): ActivityMemory {
  const byWs = new Map<string, Map<string, KnownActivity>>();
  return {
    known: (ws) => [...(byWs.get(ws)?.values() ?? [])],
    remember(ws, acts) {
      const m = byWs.get(ws) ?? new Map<string, KnownActivity>();
      for (const a of acts) m.set(a.id, a);
      const floor = rememberFloor(acts);
      if (floor) for (const [id, a] of m) if (a.at < floor) m.delete(id);
      byWs.set(ws, m);
    },
    forget: (ws) => void byWs.delete(ws),
  };
}
