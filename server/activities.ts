import { db } from "./db.js";
import { REMEMBER_MS, type ActivityMemory, type KnownActivity } from "./mirrors.js";

type Row = { id: string; issue_id: string; body_hash: string; at: string; kind: KnownActivity["kind"]; comment_id: string | null; activity_id: string | null };

/** The {@link ActivityMemory} in our SQLite: a restart keeps a mirror comment from firing a second time. */
export const storedActivities: ActivityMemory = {
  known: (ws) =>
    db.query<Row>("SELECT id, issue_id, body_hash, at, kind, comment_id, activity_id FROM linear_radar_activities WHERE workspace_id = ?", [ws])
      .map((r) => ({ id: r.id, issueId: r.issue_id, bodyHash: r.body_hash, at: r.at, kind: r.kind, ...(r.comment_id ? { commentId: r.comment_id } : {}), ...(r.activity_id ? { activityId: r.activity_id } : {}) })),
  remember(ws, seen) {
    const now = Date.now();
    db.transaction(() => {
      for (const k of seen) {
        db.run(
          `INSERT INTO linear_radar_activities (id, workspace_id, issue_id, body_hash, at, kind, comment_id, activity_id, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET comment_id = COALESCE(excluded.comment_id, comment_id),
             activity_id = COALESCE(excluded.activity_id, activity_id), seen_at = excluded.seen_at`,
          [k.id, ws, k.issueId, k.bodyHash, k.at, k.kind, k.commentId ?? null, k.activityId ?? null, now],
        );
      }
      db.run("DELETE FROM linear_radar_activities WHERE workspace_id = ? AND seen_at < ?", [ws, now - REMEMBER_MS]);
    });
  },
  forget: (ws) => void db.run("DELETE FROM linear_radar_activities WHERE workspace_id = ?", [ws]),
};
