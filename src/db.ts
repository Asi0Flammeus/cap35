import { Database } from "bun:sqlite";

// Every query in this project is a prepared statement with bound parameters.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  -- Set only by the CLI (src/cli.ts) or the one-time migration in openDb, never by signup.
  is_admin INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  score INTEGER NOT NULL,
  total INTEGER NOT NULL,
  timer INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE (user_id, cid)
);
CREATE INDEX IF NOT EXISTS exams_user_end ON exams(user_id, ended_at);
CREATE TABLE IF NOT EXISTS exam_items (
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL,
  qid TEXT NOT NULL,
  img TEXT NOT NULL,
  sel TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  PRIMARY KEY (exam_id, pos)
);
CREATE INDEX IF NOT EXISTS exam_items_qid ON exam_items(qid);
CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cid TEXT NOT NULL,
  answered_at INTEGER NOT NULL,
  mode TEXT NOT NULL,
  qid TEXT NOT NULL,
  img TEXT NOT NULL,
  sel TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE (user_id, cid)
);
CREATE INDEX IF NOT EXISTS answers_qid ON answers(qid);
CREATE INDEX IF NOT EXISTS answers_user ON answers(user_id, answered_at);
CREATE TABLE IF NOT EXISTS user_state (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  page TEXT NOT NULL,
  selector TEXT NOT NULL,
  hint TEXT,
  element_text TEXT,
  element_tag TEXT,
  rect TEXT,
  viewport TEXT,
  comment TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS annotations_updated ON annotations(updated_at);
`;

/**
 * Opens (and creates or migrates) the database. `adminUsers` is used once, by
 * the migration that adds users.is_admin to a database created before it: the
 * accounts that were admins by name then (ADMIN_USERS) keep their rights.
 */
export function openDb(path: string, adminUsers: Iterable<string> = []): Database {
  const db = new Database(path, { create: true, strict: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 3000");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec(SCHEMA);
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "is_admin")) {
    db.transaction(() => {
      db.exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
      const mark = db.query("UPDATE users SET is_admin = 1 WHERE username = ?");
      for (const name of adminUsers) mark.run(name);
    })();
  }
  return db;
}

/** Grants or revokes admin rights; false when the account does not exist. */
export function setAdmin(db: Database, username: string, on: boolean): boolean {
  return db.query("UPDATE users SET is_admin = ? WHERE username = ?").run(on ? 1 : 0, username).changes > 0;
}
