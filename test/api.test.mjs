// Runs against `npm run dev` (set BASE to test elsewhere). Uses a throwaway game and removes it.
import test from "node:test";
import assert from "node:assert/strict";
const BASE = process.env.BASE ?? "http://localhost:8787", PASS = process.env.STAFF_PASSCODE ?? "test-passcode";
const post = async (path, body, pass = PASS) => {
  const r = await fetch(BASE + path, { method: "POST", headers: { "x-passcode": encodeURIComponent(pass) }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const board = async (v = 0) => (await fetch(`${BASE}/api/board?v=${v}`)).json();
const name = "Test Game " + Date.now();

test("scores must beat the current one, retries are safe, undo restores", async () => {
  assert.equal((await post("/api/score", { name, score: 100 }, "wrong")).status, 401);
  assert.equal((await post("/api/score", { name, score: 1.5 })).status, 400);
  const a = await post("/api/score", { name, score: 5316112320, requestId: name });
  assert.equal(a.game.score, 5316112320);
  const again = await post("/api/score", { name, score: 5316112320, requestId: name });
  assert.equal(again.status, 200); assert.equal(again.game.sid, a.game.sid);
  const low = await post("/api/score", { name: name.toUpperCase().replaceAll(" ", "-"), score: 5316112320 });
  assert.equal(low.status, 409); assert.equal(low.game.name, name);
  const b = await post("/api/score", { name, score: 5316112321 });
  assert.equal(b.game.prev, 5316112320);
  const { v } = await board(); assert.deepEqual(await board(v), { v });
  assert.equal((await post("/api/undo", { gameId: a.game.id, scoreId: a.game.sid })).status, 409);
  assert.equal((await post("/api/undo", { gameId: b.game.id, scoreId: b.game.sid })).status, 200);
  assert.equal((await board()).games.find((g) => g.name === name).score, 5316112320);
  await post("/api/undo", { gameId: a.game.id, scoreId: a.game.sid });
  assert.ok(!(await board()).games.some((g) => g.name === name));
});
test("two devices saving at once: only a higher score follows", async () => {
  const rs = await Promise.all([7, 7, 7].map((score) => post("/api/score", { name, score })));
  assert.equal(rs.filter((r) => r.status === 200).length, 1);
  const g = rs[0].game; await post("/api/undo", { gameId: g.id, scoreId: g.sid });
});
