"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

// Only the pilot has access to this document. Keep the existing JSON as
// the migration source and never fall back to it after a database error.
function pilotDatabase(connectionString, readOriginal) {
  if (!connectionString) return null;
  const pool = new (require("pg").Pool)({ connectionString, max: 3, connectionTimeoutMillis: 5000, allowExitOnIdle: true });
  pool.on("error", () => console.error("MEOS pilotdatabase tijdelijk onbereikbaar."));
  let ready;
  async function prepare() {
    await pool.query("CREATE TABLE IF NOT EXISTS meos_orp_workspace (id smallint PRIMARY KEY CHECK(id=1), content jsonb NOT NULL)");
    const { rowCount } = await pool.query("SELECT 1 FROM meos_orp_workspace WHERE id=1");
    if (!rowCount) await pool.query("INSERT INTO meos_orp_workspace VALUES (1,$1) ON CONFLICT DO NOTHING", [await readOriginal()]);
  }
  async function access(edit) {
    ready ||= prepare().catch(error => { ready = null; throw error; });
    await ready;
    const client = await pool.connect();
    try {
      if (edit) await client.query("BEGIN");
      const { rows } = await client.query("SELECT content FROM meos_orp_workspace WHERE id=1" + (edit ? " FOR UPDATE" : ""));
      const data = rows[0].content;
      if (!edit) return data;
      const result = await edit(data);
      await client.query("UPDATE meos_orp_workspace SET content=$1 WHERE id=1", [data]);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (edit) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  return { access, close: () => pool.end() };
}

// One complete snapshot per UTC day. No partial snapshots or overwrites.
function dailyBackup(dir, read) {
  let lastDay, pending;
  const backup = async () => {
    const day = new Date().toISOString().slice(0, 10);
    if (day === lastDay || pending) return pending;
    const file = path.join(dir, day);
    pending = (async () => {
      const data = await read();
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = file + "." + crypto.randomUUID();
      await fs.mkdir(tmp, { mode: 0o700 });
      const snapshot = path.join(tmp, "pilot.json");
      try {
        await fs.writeFile(snapshot, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        // Publish the completed directory atomically even without hard links.
        await fs.rename(tmp, file).catch(async error => {
          if (!["EEXIST","ENOTEMPTY","EPERM"].includes(error.code)) throw error;
          await fs.access(path.join(file, "pilot.json"));
        });
        lastDay = day;
      } finally {
        await fs.unlink(snapshot).catch(() => {});
        await fs.rmdir(tmp).catch(() => {});
      }
    })().catch(() => console.error("MEOS pilotback-up mislukt. Controleer het opslagpad."))
      .finally(() => { pending = null; });
    return pending;
  };
  backup.lastDay = () => lastDay || "";
  return backup;
}

module.exports = { pilotDatabase, dailyBackup };
