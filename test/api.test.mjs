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
test("renaming keeps the score and history, and can't collide", async () => {
  const a = (await post("/api/score", { name: name + " A", score: 10 })).game, b = (await post("/api/score", { name: name + " B", score: 20 })).game;
  await post("/api/score", { gameId: a.id, name: a.name, score: 15 });
  assert.equal((await post("/api/rename", { gameId: a.id, name: "x" }, "wrong")).status, 401);
  assert.equal((await post("/api/rename", { gameId: a.id, name: " " })).status, 400);
  assert.equal((await post("/api/rename", { gameId: a.id, name: b.name.toLowerCase() })).status, 409);
  const caps = await post("/api/rename", { gameId: a.id, name: a.name.toUpperCase() }); // same name, new capitals
  assert.equal(caps.game.name, a.name.toUpperCase());
  const r = await post("/api/rename", { gameId: a.id, name: name + " C" });
  assert.deepEqual([r.game.id, r.game.score, r.game.prev], [a.id, 15, 10]);
  const late = await post("/api/score", { gameId: a.id, name: a.name, score: 30 }); // a device still showing the old name
  assert.deepEqual([late.game.id, late.game.name], [a.id, name + " C"]);
  for (const sid of [late.game.sid, r.game.sid, a.sid]) await post("/api/undo", { gameId: a.id, scoreId: sid });
  await post("/api/undo", { gameId: b.id, scoreId: b.sid });
  assert.equal((await post("/api/rename", { gameId: a.id, name: name + " D" })).status, 409);
});
