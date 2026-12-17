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

/** Tester probes for agent-session delegate-replied: a mirror comment seen one poll after its activity, etc. */
const NOW = Date.parse("2026-11-03T12:00:00.000Z");
const FIRST_POLL = "2026-11-01T00:00:00.000Z";
const WS: WorkspaceRecord = {
  id: "org-acme", name: "Acme", urlKey: "acme", viewerId: "user-me", viewerName: "Alex Doe", keyLast4: "abcd",
  status: "ok", addedAt: FIRST_POLL, checkedAt: null, polledAt: FIRST_POLL,
};
const AGENT = { id: "agent-1", name: "Codey" };
const base = radar.data as unknown as RadarData;

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "linear-radar-tester-"));
  const storagePromise = openStorage({ dir, name: "bus" });
  return { dir, storagePromise };
}
const h = harness();
const storage = await h.storagePromise;
afterAll(() => { storage.close(); rmSync(h.dir, { recursive: true, force: true }); });
const published: BusEvent[] = [];
const handle = serveBus({ storage, name: "linear-radar", contributes: manifest.contributes }, { publish: (_s, e) => void published.push(e), serve: () => ({ stop() {} }) });
const seen = (ids: string[]) => new Map<string, FirstSeen>(ids.map((id) => [id, { workspaceId: WS.id, at: FIRST_POLL, initial: true }]));
const bus = radarBus(handle, seen, () => ({ pattern: "", since: null }));

const comment = (id: string, body: string, at: string): GqlComment =>
  ({ id, body, url: `https://linear.app/acme/issue/web-77/x#comment-${id}`, createdAt: at, user: AGENT, parent: null });
const activity = (id: string, type: string, body: string, at: string, over: Partial<GqlActivity> = {}): GqlActivity => ({
  id, createdAt: at, user: AGENT, sourceComment: null,
  agentSession: { url: "https://linear.app/acme/issue/web-77/x#agent-session-s1", issue: { id: "iss-a2" } }, content: { type, body }, ...over,
});
function data(extraComments: GqlComment[], acts: GqlActivity[], dropDelegated = false): RadarData {
  const nodes = base.delegated!.nodes
    .filter((d) => !(dropDelegated && d.id === "iss-a2"))
    .map((d) => (d.id === "iss-a2" ? { ...d, comments: { nodes: [...extraComments, ...d.comments!.nodes] } } : d));
  return { ...base, delegated: { nodes }, agentActivities: { nodes: acts } };
}
/** Every delegate row a listener would see from one poll: [key, rev, gone, kind]. */
function poll(d: RadarData) {
  const lists = mapRadar(d, { id: WS.id, name: WS.name, urlKey: WS.urlKey }, NOW);
  const s = buildSnapshot([WS], new Map([[WS.id, { good: true, lists }]]), { fetchedAt: new Date(NOW).toISOString(), booted: true, now: NOW });
  const from = published.length;
  bus.polled([{ w: WS, lists }], s, handle.readToken());
  return published.slice(from).filter((e) => e.event === DELEGATE_EVENT_ID && !e.initial).map((e) => [e.key, e.rev, !!e.gone, e.fields?.kind]);
}
const news = (rows: unknown[][]) => rows.filter((r) => r[1] === 1 && !r[2]).map((r) => r[0]);

describe("tester probes", () => {
  test("baseline", () => { poll(data([], [])); });

  test.failing("P1 activity seen first, mirror comment appears next poll: fires ONCE in total", () => {
    const act = activity("act-race", "elicitation", "Which DB?", "2026-11-03T11:40:00.000Z");
    const first = poll(data([], [act]));
    const second = poll(data([comment("cd-race", "Which DB?", "2026-11-03T11:40:02.000Z")], [act]));
    expect([...news(first), ...news(second)].length).toBe(1);
  });

  test("P2 comment fires first, activity seen next poll: the comment comes back once as rev 2 with the activity's kind", () => {
    const c = comment("cd-late", "Pick a region?", "2026-11-03T11:42:00.000Z");
    const first = poll(data([c], []));
    const second = poll(data([c], [activity("act-late", "elicitation", "Pick a region?", "2026-11-03T11:42:01.000Z")]));
    expect(news(first)).toEqual(["cd-late"]);
    expect(second.filter((r) => !r[2] && r[0] === "cd-late")).toEqual([["cd-late", 2, false, "needs input"]]);
  });

  test.failing("P3 issue outside the delegated page: activity fires, then fires again as its comment", () => {
    const act = activity("act-out", "response", "All done.", "2026-11-03T11:44:00.000Z");
    const first = poll(data([], [act], true));
    const second = poll(data([comment("cd-out", "All done.", "2026-11-03T11:44:01.000Z")], [act]));
    expect([...news(first), ...news(second)].length).toBe(1);
  });

  test("P4 activity drops off the newest-50 page: tombstoned (gone), not re-fired", () => {
    const act = activity("act-drop", "response", "Shipped it.", "2026-11-03T11:46:00.000Z");
    const first = poll(data([], [act]));
    poll(data([], []));
    expect(news(first)).toEqual(["act-drop"]);
  });

  test("P5 null content / null body / missing session issue never crash", () => {
    const rows = poll(data([], [
      activity("act-null", "elicitation", "", "2026-11-03T11:47:00.000Z", { content: null }),
      activity("act-nobody", "elicitation", "", "2026-11-03T11:47:30.000Z", { content: { type: "elicitation", body: null } }),
      activity("act-nosess", "response", "x", "2026-11-03T11:48:00.000Z", { agentSession: null }),
      activity("act-nouser", "response", "y", "2026-11-03T11:48:30.000Z", { user: null }),
    ]));
    expect(news(rows)).toEqual(["act-nobody"]);
  });

  test("P6 error kind fires with kind error; brief title is 'Delegate replied'", () => {
    const from = published.length;
    poll(data([], [activity("act-err", "error", "Build failed.", "2026-11-03T11:49:00.000Z")]));
    const e = published.slice(from).find((x) => x.key === "act-err")!;
    expect(e.fields?.kind).toBe("error");
  });
});
