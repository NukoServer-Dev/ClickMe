import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const DB_PATH = process.env.DB_PATH || "data.db";
const dir = dirname(DB_PATH);
if (dir && dir !== ".") mkdirSync(dir, { recursive: true });

export const db = new Database(DB_PATH, { create: true, strict: true });
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA synchronous = NORMAL;");
db.exec("PRAGMA foreign_keys = ON;");
db.exec("PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS buttons (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  label TEXT NOT NULL,
  redirect_url TEXT,
  allow_multiple INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  button_id TEXT NOT NULL REFERENCES buttons(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_clicks_button_id ON clicks(button_id);
CREATE INDEX IF NOT EXISTS idx_clicks_button_ip ON clicks(button_id, ip);
`);

export type ButtonRow = {
  id: string;
  name: string;
  label: string;
  redirect_url: string | null;
  allow_multiple: number;
  created_at: string;
};

export const statements = {
  createButton: db.query<
    null,
    [string, string, string, string | null, number]
  >(
    `INSERT INTO buttons (id, name, label, redirect_url, allow_multiple) VALUES (?, ?, ?, ?, ?)`
  ),
  getButton: db.query<ButtonRow, [string]>(
    `SELECT id, name, label, redirect_url, allow_multiple, created_at FROM buttons WHERE id = ?`
  ),
  listButtons: db.query<ButtonRow, []>(
    `SELECT id, name, label, redirect_url, allow_multiple, created_at FROM buttons ORDER BY created_at DESC LIMIT 100`
  ),
  countClicks: db.query<{ count: number }, [string]>(
    `SELECT COUNT(*) as count FROM clicks WHERE button_id = ?`
  ),
  hasClickFromIp: db.query<{ found: number }, [string, string]>(
    `SELECT 1 as found FROM clicks WHERE button_id = ? AND ip = ? LIMIT 1`
  ),
  insertClick: db.query<null, [string, string, string | null]>(
    `INSERT INTO clicks (button_id, ip, user_agent) VALUES (?, ?, ?)`
  ),
  // Atomic insert for single-click-per-IP mode: inserts only if no existing click from this IP for the button.
  insertClickIfNotExists: db.query<null, [string, string, string | null, string, string]>(
    `INSERT INTO clicks (button_id, ip, user_agent)
     SELECT ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM clicks WHERE button_id = ? AND ip = ? LIMIT 1)`
  ),
};

export const recordClickTx = db.transaction(
  (buttonId: string, ip: string, userAgent: string | null, allowMultiple: boolean) => {
    const button = statements.getButton.get(buttonId);
    if (!button) return { ok: false as const, reason: "not_found" as const };

    if (allowMultiple) {
      statements.insertClick.run(buttonId, ip, userAgent);
      return { ok: true as const, counted: true as const, button };
    }

    // Atomic check+insert to prevent race conditions on concurrent requests.
    const before = statements.countClicks.get(buttonId)?.count ?? 0;
    statements.insertClickIfNotExists.run(buttonId, ip, userAgent, buttonId, ip);
    const after = statements.countClicks.get(buttonId)?.count ?? before;
    const counted = after > before;
    return { ok: true as const, counted, button };
  }
);
