/**
 * A tiny Cloudflare D1 stand-in on Node's built-in SQLite (node:sqlite),
 * so Omkumar's REAL worker (backend/leaderboard/src/worker.js) and schema
 * (schema.sql) can run inside `node --test` with zero dependencies.
 * Implements exactly the D1 surface worker.js uses:
 *   db.prepare(sql).bind(...args).first() / .all() / .run()
 * D1's ?1 ?2 numbered parameters are native SQLite syntax.
 * In-memory only — never touches any real database.
 */
import { readFileSync } from 'node:fs';

// node:sqlite prints an ExperimentalWarning on import in Node 22; silence just that one.
const origEmit = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const msg = typeof warning === 'string' ? warning : warning?.message;
  if (msg && msg.includes('SQLite is an experimental feature')) return;
  return origEmit.call(this, warning, ...rest);
};
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = origEmit;

export function createD1(schemaPath) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(schemaPath, 'utf8'));
  const plain = (row) => (row ? { ...row } : null);
  return {
    _db: db,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) {
          args = a;
          return stmt;
        },
        async first() {
          return plain(db.prepare(sql).get(...args));
        },
        async all() {
          return { results: db.prepare(sql).all(...args).map(plain), success: true };
        },
        async run() {
          const r = db.prepare(sql).run(...args);
          return { success: true, meta: { changes: r.changes } };
        },
      };
      return stmt;
    },
  };
}
