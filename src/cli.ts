// Admin rights, from the server's shell only (public signup never grants them):
//   bun src/cli.ts admin <name>     grant; creates the account if missing and prints its password once
//   bun src/cli.ts unadmin <name>   revoke
// In production: `docker compose exec app bun src/cli.ts admin <name>` (DB_PATH comes from the container).
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { openDb, setAdmin } from "./db";
import { generatePassword } from "./admin";
import { USERNAME_RE, normUsername, parseAdminUsers } from "./app";
import { hashPassword } from "./security";

export async function adminCommand(db: Database, args: string[]): Promise<{ code: number; out: string }> {
  const [cmd, raw] = args;
  const name = normUsername(raw);
  if ((cmd !== "admin" && cmd !== "unadmin") || !USERNAME_RE.test(name)) {
    return { code: 2, out: "usage: bun src/cli.ts admin|unadmin <name>" };
  }
  if (cmd === "unadmin") {
    return setAdmin(db, name, false) ? { code: 0, out: `${name}: administrateur retiré` } : { code: 1, out: `${name}: compte introuvable` };
  }
  if (setAdmin(db, name, true)) return { code: 0, out: `${name}: administrateur` };
  const pw = generatePassword();
  const now = Date.now();
  db.query("INSERT INTO users (username, pass_hash, created_at, last_seen_at, is_admin) VALUES (?, ?, ?, ?, 1)").run(name, await hashPassword(pw), now, now);
  return { code: 0, out: `${name}: compte administrateur créé, mot de passe (affiché une seule fois) : ${pw}` };
}

if (import.meta.main) {
  // ADMIN_USERS too, in case this is the first open of a database from before users.is_admin.
  const db = openDb(process.env.DB_PATH ?? join(import.meta.dir, "..", "data", "cap35.db"), parseAdminUsers(process.env.ADMIN_USERS));
  const { code, out } = await adminCommand(db, process.argv.slice(2));
  db.close();
  (code === 0 ? console.log : console.error)(out);
  process.exit(code);
}
