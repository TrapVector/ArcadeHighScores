const MAX = Number.MAX_SAFE_INTEGER;
const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const fail = (status, code, message, extra) => json({ error: code, message, ...extra }, status);

export const cleanName = (s) => String(s ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
export const nameKey = (s) =>
  cleanName(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const validScore = (n) => Number.isInteger(n) && n > 0 && n <= MAX;

// Created on first use, so there's no migration step to run when deploying.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE)`,
  // Every score is kept. A game's high score is its newest row, so undo is a delete.
  `CREATE TABLE IF NOT EXISTS scores (
    id INTEGER PRIMARY KEY AUTOINCREMENT, game_id INTEGER NOT NULL REFERENCES games(id), score INTEGER NOT NULL,
    request_id TEXT UNIQUE, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')))`,
  "CREATE INDEX IF NOT EXISTS scores_by_game ON scores (game_id, id)",
  // Goes up on every change, so a board can check for news by reading one row.
  "CREATE TABLE IF NOT EXISTS board_version (id INTEGER PRIMARY KEY CHECK (id = 1), v INTEGER NOT NULL)",
  "INSERT OR IGNORE INTO board_version VALUES (1, 1)",
];
let ready;
const prepare = (db) => (ready ??= db.batch(SCHEMA.map((q) => db.prepare(q))).catch((e) => { ready = undefined; throw e; }));

const BUMP = "UPDATE board_version SET v = v + 1 WHERE id = 1";
const CURRENT = `
  SELECT g.id, g.name, s.id AS sid, s.score,
    (SELECT p.score FROM scores p WHERE p.game_id = g.id AND p.id < s.id ORDER BY p.id DESC LIMIT 1) AS prev
  FROM games g JOIN scores s ON s.id = (SELECT MAX(id) FROM scores WHERE game_id = g.id)`;

async function board(db, url) {
  const v = await db.prepare("SELECT v FROM board_version WHERE id = 1").first("v");
  if (url.searchParams.get("v") === String(v)) return json({ v });
  const { results } = await db.prepare(`${CURRENT} ORDER BY g.name COLLATE NOCASE`).all();
  return json({ v, games: results });
}

const currentFor = (db, key) => db.prepare(`${CURRENT} WHERE g.name_key = ?`).bind(key).first();

// Adds the game if it's new, then the score only if it beats the current one.
// One batch is one transaction, so two devices can't both win.
const scoreStatements = (db, name, key, score, requestId) => [
  db.prepare("INSERT INTO games (name, name_key) VALUES (?, ?) ON CONFLICT (name_key) DO NOTHING").bind(name, key),
  db.prepare(`INSERT INTO scores (game_id, score, request_id)
    SELECT g.id, ?1, ?2 FROM games g WHERE g.name_key = ?3
      AND NOT EXISTS (SELECT 1 FROM scores s WHERE s.game_id = g.id AND s.score >= ?1)
    ON CONFLICT (request_id) DO NOTHING`).bind(score, requestId, key),
];

async function saveScore(db, body) {
  // An existing game is found by id, so a rename on another device can't split it in two.
  const known = Number.isInteger(body.gameId) ? await db.prepare("SELECT name FROM games WHERE id = ?").bind(body.gameId).first("name") : null;
  const name = known ?? cleanName(body.name), key = nameKey(name), score = body.score;
  if (!key || name.length > 60) return fail(400, "bad_name", "Enter a game name of up to 60 characters.");
  if (!validScore(score)) return fail(400, "bad_score", "Enter the score as a whole number.");
  const requestId = typeof body.requestId === "string" ? body.requestId.slice(0, 64) : null;
  if (requestId) { // a retry of a save that did get through
    const done = await db.prepare("SELECT 1 FROM scores WHERE request_id = ?").bind(requestId).first();
    if (done) return json({ game: await currentFor(db, key) });
  }
  const out = await db.batch([...scoreStatements(db, name, key, score, requestId), db.prepare(BUMP)]);
  const game = await currentFor(db, key);
  if (!out[1].meta.changes) return fail(409, "not_higher", `The score to beat is ${game.score.toLocaleString("en-GB")}.`, { game });
  return json({ game });
}

async function rename(db, body) {
  const name = cleanName(body.name), key = nameKey(name), id = body.gameId;
  if (!Number.isInteger(id)) return fail(400, "bad_request", "Pick a game first.");
  if (!key || name.length > 60) return fail(400, "bad_name", "Enter a game name of up to 60 characters.");
  const out = await db.batch([
    db.prepare("UPDATE games SET name = ?1, name_key = ?2 WHERE id = ?3 AND NOT EXISTS (SELECT 1 FROM games WHERE name_key = ?2 AND id <> ?3)").bind(name, key, id),
    db.prepare(BUMP),
  ]);
  const game = await currentFor(db, key);
  if (out[0].meta.changes) return json({ game });
  if (game) return fail(409, "name_taken", `${game.name} is already on the board.`);
  return fail(409, "changed", "That game has been removed.");
}

async function undo(db, body) {
  const { gameId, scoreId } = body;
  if (!Number.isInteger(gameId) || !Number.isInteger(scoreId)) return fail(400, "bad_request", "Nothing to undo.");
  const out = await db.batch([
    db.prepare("DELETE FROM scores WHERE id = ?1 AND game_id = ?2 AND id = (SELECT MAX(id) FROM scores WHERE game_id = ?2)").bind(scoreId, gameId),
    db.prepare("DELETE FROM games WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM scores WHERE game_id = ?1)").bind(gameId),
    db.prepare(BUMP),
  ]);
  if (!out[0].meta.changes) return fail(409, "changed", "That score has already been replaced or removed.");
  return json({ ok: true });
}

async function importList(db, body) {
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length || rows.length > 300) return fail(400, "bad_list", "Paste between 1 and 300 games.");
  const statements = [];
  for (const r of rows) {
    const name = cleanName(r?.name), key = nameKey(name);
    if (!key || name.length > 60 || !validScore(r.score)) return fail(400, "bad_list", `Check this line: ${name || "(no name)"}`);
    statements.push(...scoreStatements(db, name, key, r.score, null));
  }
  const out = await db.batch([...statements, db.prepare(BUMP)]);
  let saved = 0;
  for (let i = 1; i < statements.length; i += 2) saved += out[i].meta.changes ? 1 : 0;
  return json({ saved, skipped: rows.length - saved });
}

async function allowed(request, env) {
  const hash = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [a, b] = await Promise.all([hash(request.headers.get("x-passcode") ?? ""), hash(encodeURIComponent(env.STAFF_PASSCODE))]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const POSTS = { "/api/score": saveScore, "/api/undo": undo, "/api/rename": rename, "/api/import": importList, "/api/check": async () => json({ ok: true }) };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (!url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
      await prepare(env.DB);
      if (request.method === "GET" && url.pathname === "/api/board") return await board(env.DB, url);
      const handler = POSTS[url.pathname];
      if (request.method !== "POST" || !handler) return fail(404, "not_found", "Not found.");
      if (!env.STAFF_PASSCODE || env.STAFF_PASSCODE === "change-me" || env.STAFF_PASSCODE.length < 8)
        return fail(503, "no_passcode", "Set STAFF_PASSCODE in Cloudflare to at least 8 characters first.");
      if (!(await allowed(request, env))) return fail(401, "passcode", "That passcode isn't right.");
      let body;
      try { body = await request.json(); } catch { return fail(400, "bad_request", "Couldn't read that."); }
      return await handler(env.DB, body ?? {});
    } catch (e) {
      console.error(e);
      return fail(500, "server", "Something went wrong. Try again.");
    }
  },
};
