import { expect, test } from "bun:test";
import { memoryActivities, REMEMBER_MS, bodyHash } from "./mirrors.js";

const k = (id: string, at: string) => ({ id, issueId: "i", bodyHash: bodyHash("x"), at, kind: "answer" as const });

test("P11 prune is by last seen: an old message still on the page stays; one unseen for 30 days goes", () => {
  let t = Date.parse("2026-12-01T00:00:00.000Z");
  const m = memoryActivities(() => t);
  m.remember("w", [k("old-but-seen", "2025-01-01T00:00:00.000Z"), k("gone-later", "2026-11-30T00:00:00.000Z")]);
  t += REMEMBER_MS - 1000;
  m.remember("w", [k("old-but-seen", "2025-01-01T00:00:00.000Z")]);
  expect(m.known("w").map((x) => x.id).sort()).toEqual(["gone-later", "old-but-seen"]);
  t += 2000;
  m.remember("w", [k("old-but-seen", "2025-01-01T00:00:00.000Z")]);
  expect(m.known("w").map((x) => x.id)).toEqual(["old-but-seen"]);
  m.remember("w", []);
  t += REMEMBER_MS + 1;
  m.remember("w", []);
  expect(m.known("w")).toEqual([]);
});
