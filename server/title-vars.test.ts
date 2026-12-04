/** #1620: every event declares the title values it carries (`vars`) and carries exactly them, raw. */
import { expect, test } from "bun:test";
import { parseEventDefs } from "@barista/types/plugin-events";
import manifest from "../manifest.json";
import radar from "./fixtures/radar.json";
import { titleVars, workspaceEvents } from "./events.js";
import { mapRadar } from "./map.js";
import type { RadarData } from "./query.js";

const lists = mapRadar(radar.data as unknown as RadarData, { id: "org-acme", name: "Acme", urlKey: "acme" }, Date.parse("2026-11-03T12:00:00.000Z"));

test("each event declares identifier and title, parsed clean", () => {
  const { events, errors } = parseEventDefs(manifest.contributes.events);
  expect(errors).toEqual([]);
  for (const e of events) expect(e.vars?.map((v) => v.name)).toEqual(["identifier", "title"]);
});

test("an event carries its issue's identifier and title as vars", () => {
  const r = lists.assigned[0];
  expect(titleVars(r)).toEqual({ identifier: r.identifier, title: r.title });
  const seen = new Map([...lists.assigned, ...lists.mentions, ...lists.created].map((x) => [x.id, { workspaceId: "org-acme", at: "2026-11-03T10:00:00.000Z", initial: false }]));
  for (const e of workspaceEvents(lists, seen)) expect(Object.keys(e.vars ?? {})).toEqual(["identifier", "title"]);
});
