import { afterAll, describe, expect, test } from "bun:test";
import type { BusEvent } from "@barista/types/plugin-events";
import { serveBus } from "@barista/plugin-sdk/bus";
import { openStorage } from "@barista/plugin-sdk/sqlite";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import manifest from "../manifest.json";
import radar from "./fixtures/radar.json";
import { radarBus } from "./bus.js";
import { DELEGATE_EVENT_ID } from "./events.js";
import { mapRadar } from "./map.js";
import type { GqlActivity, GqlComment, RadarData } from "./query.js";
import { buildSnapshot } from "./snapshot.js";
import type { WorkspaceRecord } from "./types.js";
import type { FirstSeen } from "./workspaces.js";
import { bodyHash, memoryActivities, REMEMBER_MS } from "./mirrors.js";

/**
 * delegate-replied through the SDK's real event log: what a listener would see as news (rev 1, not `initial`),
 * poll after poll.
 */
const NOW = Date.parse("2026-11-03T12:00:00.000Z");
const FIRST_POLL = "2026-11-01T00:00:00.000Z";
const WS: WorkspaceRecord = {
  id: "org-acme", name: "Acme", urlKey: "acme", viewerId: "user-me", viewerName: "Alex Doe", keyLast4: "abcd",
  status: "ok", addedAt: FIRST_POLL, checkedAt: null, polledAt: FIRST_POLL,
};
const AGENT = { id: "agent-1", name: "Codey" };
const base = radar.data as unknown as RadarData;

const dir = mkdtempSync(join(tmpdir(), "linear-radar-delegate-"));
const storage = await openStorage({ dir, name: "bus" });
afterAll(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
});

const published: BusEvent[] = [];
const handle = serveBus(
  { storage, name: "linear-radar", contributes: manifest.contributes },
  { publish: (_s, e) => void published.push(e), serve: () => ({ stop() {} }) },
);
let skip = { pattern: "", since: null as string | null };
/** Every issue stood at the workspace's first poll, unless a test says when it was first seen. */
let firstSeenOf: (id: string) => FirstSeen = () => ({ workspaceId: WS.id, at: FIRST_POLL, initial: true });
const seen = (ids: string[]) => new Map<string, FirstSeen>(ids.map((id) => [id, firstSeenOf(id)]));
const bus = radarBus(handle, seen, () => skip);

/** The fixture with extra comments on WEB-77 (iss-a2, delegated to the agent). */
function withComments(extra: GqlComment[]): RadarData {
  const nodes = base.delegated!.nodes.map((d) => (d.id === "iss-a2" ? { ...d, comments: { nodes: [...extra, ...d.comments!.nodes] } } : d));
  return { ...base, delegated: { nodes } };
}
const comment = (id: string, body: string, at: string, user = AGENT): GqlComment =>
  ({ id, body, url: `https://linear.app/acme/issue/web-77/x#comment-${id}`, createdAt: at, user, parent: null });

/** One good poll; answers the keys a listener takes as news. */
function poll(data: RadarData, w: WorkspaceRecord = WS): string[] {
  const lists = mapRadar(data, { id: WS.id, name: WS.name, urlKey: WS.urlKey }, NOW);
  const s = buildSnapshot([WS], new Map([[WS.id, { good: true, lists }]]), { fetchedAt: new Date(NOW).toISOString(), booted: true, now: NOW });
  const from = published.length;
  bus.polled([{ w, lists }], s, handle.readToken());
  return published.slice(from).filter((e) => e.event === DELEGATE_EVENT_ID && !e.initial && !e.gone && e.rev === 1).map((e) => e.key);
}

describe("delegate-replied through the real event log", () => {
  test("first run is a baseline: the comments already there never fire", () => {
    expect(poll(base)).toEqual([]);
    expect(published.filter((e) => e.event === DELEGATE_EVENT_ID).map((e) => [e.key, e.initial])).toEqual([
      ["cd-cost", true], ["cd-reply", true], ["cd-top", true],
    ]);
  });

  test("a new comment by the delegate on my issue fires once; a repeat poll does not fire it again", () => {
    const data = withComments([comment("cd-new", "Done. Can you check the preview?", "2026-11-03T11:50:00.000Z")]);
    expect(poll(data)).toEqual(["cd-new"]);
    expect(poll(data)).toEqual([]);
  });

  test("a comment by someone else, or by the delegate on another person's issue, never fires", () => {
    const data = withComments([comment("cd-human", "Looks good to me.", "2026-11-03T11:55:00.000Z", { id: "user-sam", name: "Sam Rivera" })]);
    const theirs = { ...data, delegated: { nodes: data.delegated!.nodes.map((d) => (d.id === "iss-c2" ? { ...d, comments: { nodes: [comment("cd-theirs-2", "Fixed.", "2026-11-03T11:56:00.000Z")] } } : d)) } };
    expect(poll(theirs)).toEqual([]);
  });

  test("a comment the skip regex matches never fires, not even once the pattern is loosened or cleared", () => {
    skip = { pattern: "^\\*\\*.*cost report", since: "2026-11-03T11:00:00.000Z" };
    const data = withComments([comment("cd-cost-2", "**Codey Cost Report**\nTokens: 3k", "2026-11-03T11:58:00.000Z")]);
    expect(poll(data)).toEqual([]);
    // Cleared at 12:00 (the Save polls at once): the cost comment from before stays quiet.
    skip = { pattern: "", since: "2026-11-03T12:00:00.000Z" };
    expect(poll(data)).toEqual([]);
    // A comment after the change fires.
    expect(poll(withComments([comment("cd-after", "Next question.", "2026-11-03T12:01:00.000Z")]))).toEqual(["cd-after"]);
    skip = { pattern: "", since: null };
  });

  test("the first reply on a newly delegated issue fires when it came before the poll that first saw the issue", () => {
    // WEB-77 first showed up at 12:10 (not at the workspace's first poll); the poll before that ran at 12:05.
    firstSeenOf = (id) => (id === "iss-a2" ? { workspaceId: WS.id, at: "2026-11-03T12:10:00.000Z", initial: false } : { workspaceId: WS.id, at: FIRST_POLL, initial: true });
    const data = withComments([
      comment("cd-first", "Before I start: which branch?", "2026-11-03T12:07:00.000Z"),
      comment("cd-older", "Picked this up.", "2026-11-03T12:02:00.000Z"),
    ]);
    expect(poll(data, { ...WS, checkedAt: "2026-11-03T12:05:00.000Z" })).toEqual(["cd-first"]);
    firstSeenOf = () => ({ workspaceId: WS.id, at: FIRST_POLL, initial: true });
  });
});

describe("delegate-replied for agent-session activity", () => {
  const activity = (id: string, type: string, body: string, at: string, over: Partial<GqlActivity> = {}): GqlActivity => ({
    id, createdAt: at, user: AGENT, sourceComment: null,
    agentSession: { url: "https://linear.app/acme/issue/web-77/x#agent-session-s1", issue: { id: "iss-a2" } },
    content: { type, body }, ...over,
  });
  const withActivities = (nodes: GqlActivity[], data = base): RadarData => ({ ...data, agentActivities: { nodes } });
  /** One good poll; the delegate events a listener takes as news. */
  const news = (data: RadarData, w: WorkspaceRecord = WS) => {
    const from = published.length;
    poll(data, w);
    return published.slice(from).filter((e) => e.event === DELEGATE_EVENT_ID && !e.initial && !e.gone && e.rev === 1);
  };

  test("an elicitation or a response by the delegate fires once, saying which, on the issue's work keys", () => {
    const data = withActivities([
      activity("act-ask", "elicitation", "Which region should this deploy to?", "2026-11-03T11:40:00.000Z"),
      activity("act-answer", "response", "Done: the endpoint is live.", "2026-11-03T11:45:00.000Z"),
    ]);
    const fired = news(data);
    expect(fired.map((e) => [e.key, e.fields?.kind])).toEqual([["act-answer", "answer"], ["act-ask", "needs input"]]);
    const ask = fired.find((e) => e.key === "act-ask")!;
    expect(ask.links).toMatchObject({ source: "https://linear.app/acme/issue/web-77/x", sourceRef: "WEB-77" });
    expect(ask.url).toBe("https://linear.app/acme/issue/web-77/x#agent-session-s1");
    expect(ask.brief!.body).toContain("> Which region should this deploy to?");
    expect(ask.brief!.body).toContain("needs your input");
    expect(ask.brief!.title).toStartWith("Delegate needs input on WEB-77");
    expect(news(data)).toEqual([]);
  });

  test("thoughts, actions, another agent's activity and activity on another person's issue never fire", () => {
    const data = withActivities([
      activity("act-thought", "thought", "Looking at the schema.", "2026-11-03T11:41:00.000Z"),
      activity("act-action", "action", "", "2026-11-03T11:42:00.000Z"),
      activity("act-other", "elicitation", "Shall I help?", "2026-11-03T11:43:00.000Z", { user: { id: "agent-2", name: "Helper Bot" } }),
      activity("act-theirs", "elicitation", "Which branch?", "2026-11-03T11:44:00.000Z", { agentSession: { url: null, issue: { id: "iss-c2" } } }),
    ]);
    expect(news(data)).toEqual([]);
  });

  test("an activity Linear mirrors as a delegate comment fires once, as the comment with the activity's kind", () => {
    const mirrored = withComments([comment("cd-mirror", "Need the API key name, please.", "2026-11-03T11:47:00.000Z")]);
    const byBody = withActivities([activity("act-mirror", "elicitation", "Need the API key name, please.\n", "2026-11-03T11:47:05.000Z")], mirrored);
    expect(news(byBody).map((e) => [e.key, e.fields?.kind])).toEqual([["cd-mirror", "needs input"]]);
    const linked = withComments([comment("cd-linked", "Answer posted.", "2026-11-03T11:48:00.000Z")]);
    const bySource = withActivities([activity("act-linked", "response", "Answer posted (session).", "2026-11-03T11:48:00.000Z", { sourceComment: { id: "cd-linked" } })], linked);
    expect(news(bySource).map((e) => e.key)).toEqual(["cd-linked"]);
  });

  test("the same words posted again later are a new message, not a mirror", () => {
    const earlier = withComments([comment("cd-done", "Done.", "2026-11-03T11:20:00.000Z")]);
    expect(news(withActivities([activity("act-done", "response", "Done.", "2026-11-03T11:50:00.000Z")], earlier)).map((e) => e.key)).toContain("act-done");
  });

  test("the skip pattern applies to an activity's text", () => {
    skip = { pattern: "^\\*\\*.*cost report", since: "2026-11-03T11:00:00.000Z" };
    expect(news(withActivities([activity("act-cost", "response", "**Codey cost report**\nTokens: 3k", "2026-11-03T11:49:00.000Z")]))).toEqual([]);
    skip = { pattern: "", since: null };
  });

  test("activities from before the workspace first read them (an upgrade) never fire", () => {
    const data = withActivities([
      activity("act-before", "elicitation", "Old question.", "2026-11-02T09:00:00.000Z"),
      activity("act-after", "elicitation", "New question.", "2026-11-03T11:51:00.000Z"),
    ]);
    expect(news(data, { ...WS, activitiesSince: "2026-11-03T11:30:00.000Z" }).map((e) => e.key)).toEqual(["act-after"]);
  });
});

describe("the activity memory", () => {
  test("forgets a message only once no poll has seen it for the whole period", () => {
    let t = 0;
    const m = memoryActivities(() => t);
    const k = (id: string) => ({ id, issueId: "iss-a2", bodyHash: bodyHash("x"), at: "2026-11-03T00:00:00.000Z", kind: "answer" as const });
    m.remember("ws", [k("kept"), k("dropped")]);
    t = REMEMBER_MS - 1;
    m.remember("ws", [k("kept")]);
    t = REMEMBER_MS + 1;
    m.remember("ws", []);
    expect(m.known("ws").map((a) => a.id)).toEqual(["kept"]);
  });
});
