import { db } from "./db.js";
import { rememberFloor, type ActivityMemory, type KnownActivity } from "./mirrors.js";

type Row = { id: string; issue_id: string; body_hash: string; at: string; kind: KnownActivity["kind"] };

/** The {@link ActivityMemory} in our SQLite: a restart keeps a mirror comment from firing a second time. */
export const storedActivities: ActivityMemory = {
  known: (ws) =>
    db.query<Row>("SELECT id, issue_id, body_hash, at, kind FROM linear_radar_activities WHERE workspace_id = ?", [ws])
      .map((r) => ({ id: r.id, issueId: r.issue_id, bodyHash: r.body_hash, at: r.at, kind: r.kind })),
  remember(ws, acts) {
    db.transaction(() => {
      for (const a of acts) {
        db.run(
          "INSERT OR IGNORE INTO linear_radar_activities (id, workspace_id, issue_id, body_hash, at, kind) VALUES (?, ?, ?, ?, ?, ?)",
          [a.id, ws, a.issueId, a.bodyHash, a.at, a.kind],
        );
      }
      const floor = rememberFloor(acts);
      if (floor) db.run("DELETE FROM linear_radar_activities WHERE workspace_id = ? AND at < ?", [ws, floor]);
    });
  },
  forget: (ws) => void db.run("DELETE FROM linear_radar_activities WHERE workspace_id = ?", [ws]),
};
