import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { io, type Socket } from "socket.io-client";
import { env } from "../config/env";
import { pool } from "../db/pool";
import { createDefaultActorData } from "../types/dnd";
import type { ClientToServerEvents, CombatLogEntry, LobbyState, ServerToClientEvents } from "../types/events";
import type { MapStateView } from "../types/map";

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;
const base = `http://127.0.0.1:${env.PORT}`;
const sockets: Client[] = [];
const names: string[] = [];
const campaigns: string[] = [];

async function api(path: string, body: object | null, cookie = "", status = 200) {
  const res = await fetch(base + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { Cookie: cookie, ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  const result = await res.json();
  assert.equal(res.status, status, path + " " + (result.error ?? res.status));
  return { cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "", result };
}

async function register() {
  const credentials = { name: "test-" + randomUUID().slice(0, 16), password: randomUUID() };
  const { cookie } = await api("register", credentials);
  names.push(credentials.name);
  assert.ok(cookie.startsWith(env.SESSION_COOKIE_NAME + "="));
  return { credentials, cookie };
}

function connect(campaignId: string, cookie: string) {
  const socket: Client = io(base, {
    auth: { campaignId }, extraHeaders: { Cookie: cookie },
    reconnection: false, timeout: 5000, ackTimeout: 5000, forceNew: true,
  });
  sockets.push(socket);
  return new Promise<Client>((resolve, reject) => {
    socket.once("connect_error", reject);
    socket.once("connect", () => resolve(socket));
  });
}

function ok<T extends { ok: boolean; error?: string }>(result: T): Extract<T, { ok: true }> {
  assert.ok(result.ok, result.error);
  return result as Extract<T, { ok: true }>;
}

async function until(check: () => boolean, message: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail(message);
}

async function main() {
  const master = await register();
  const player = await register();
  const other = await register();
  await api("logout", {}, master.cookie);
  await api("session", null, master.cookie, 401);
  master.cookie = (await api("login", master.credentials)).cookie;
  for (const name of ["Лес", "Город"]) {
    const { result } = await api("campaigns", { name }, master.cookie);
    const lobby: LobbyState = result;
    campaigns.push(lobby.campaigns[0].campaignId);
    assert.equal(lobby.campaigns.length, campaigns.length);
  }
  const [campaignId, second] = campaigns;
  // Как в старом dev/setup, участник ещё не привязан к аккаунту.
  const legacy = await pool.query<{ id: string }>(
    "INSERT INTO users (campaign_id, name, role) VALUES ($1, 'Игрок', 'player') RETURNING id",
    [second]
  );
  const legacyId = legacy.rows[0].id;
  execFileSync(process.execPath, ["--import", "tsx", "src/db/link.ts", legacyId, other.credentials.name]);
  const linked = await api("session", null, other.cookie);
  assert.equal((linked.result as LobbyState).campaigns[0].id, legacyId);
  console.log("OK — перенос старой роли без смены ID");
  const { result: invite } = await api("invites", { campaignId }, master.cookie);
  const joined = await api("join", invite, player.cookie);
  const member = (joined.result as LobbyState).campaigns[0];
  assert.equal(member.role, "player");
  await api("join", invite, other.cookie, 409);
  await api("invites", { campaignId }, player.cookie, 403);
  await assert.rejects(connect(second, player.cookie), /Нет доступа/);
  await assert.rejects(connect(campaignId, ""), /Сессия/);
  const gm = await connect(campaignId, master.cookie);
  const pc = await connect(campaignId, player.cookie);
  console.log("OK — вход, кампании, одноразовое приглашение, проверка членства");

  const gmLog: CombatLogEntry[] = [];
  const playerLog: CombatLogEntry[] = [];
  let map: MapStateView | undefined;
  let gmMap: MapStateView | undefined;
  gm.on("map:state", state => { gmMap = state; });
  pc.on("map:state", state => { map = state; });
  gm.on("log:new", entry => gmLog.push(entry));
  pc.on("log:new", entry => playerLog.push(entry));
  ok(await gm.emitWithAck("roll:create", { expression: "1d20" }));
  ok(await gm.emitWithAck("roll:create", { expression: "1d20", isSecret: true }));
  assert.equal(ok(await pc.emitWithAck("roll:create", { expression: "1d6", isSecret: true })).entry.isSecret, false);
  assert.equal((await pc.emitWithAck("roll:create", { expression: "abc" })).ok, false);
  await until(() => gmLog.length === 3 && playerLog.length >= 2, "Журнал не доставлен");
  assert.deepEqual(playerLog.map(e => e.isSecret), [false, false]);
  console.log("OK — публичные и секретные броски");

  const extra = (await api("invites", { campaignId }, master.cookie)).result;
  const guest = (await api("join", extra, other.cookie)).result.campaigns
    .find((c: { campaignId: string }) => c.campaignId === campaignId);
  const guestSocket = await connect(campaignId, other.cookie);
  const guestLog: CombatLogEntry[] = [];
  guestSocket.on("log:new", e => guestLog.push(e));
  assert.equal((await pc.emitWithAck("chat:send", { recipientId: legacyId, text: "Не туда" })).ok, false);
  assert.equal((await pc.emitWithAck("chat:send", { recipientId: null, text: "   " })).ok, false);
  ok(await pc.emitWithAck("chat:send", { recipientId: guest.id.toUpperCase(), text: "Тайный ключ 100%_" }));
  ok(await pc.emitWithAck("chat:send", { recipientId: null, text: "Открываем дверь" }));
  await until(() => guestLog.length >= 2 && gmLog.some(e => e.eventType === "chat"), "Чат не доставлен");
  assert.deepEqual(guestLog.map(e => e.eventType), ["whisper", "chat"]);
  assert.equal(gmLog.some(e => e.eventType === "whisper"), false);
  await pool.query(
    `INSERT INTO combat_log (campaign_id, user_id, event_type, payload)
     SELECT $1, $2, 'chat', jsonb_build_object('label', 'Событие ' || i)
     FROM generate_series(1, 55) i`, [campaignId, member.id]
  );
  const first = ok(await pc.emitWithAck("log:page", { query: "", filter: "chat" }));
  assert.equal(first.hasMore, true);
  assert.equal(first.entries.length, 50);
  const older = ok(await pc.emitWithAck("log:page", {
    query: "", filter: "chat", before: first.entries[0].id,
  }));
  assert.equal(older.hasMore, false);
  assert.equal(older.entries.length, 7);
  assert.equal(new Set([...older.entries, ...first.entries].map(e => e.id)).size, 57);
  const search = { query: "тАЙНЫЙ ключ 100%_", filter: "all" as const };
  assert.equal(ok(await guestSocket.emitWithAck("log:page", search)).entries.length, 1);
  assert.equal(ok(await gm.emitWithAck("log:page", search)).entries.length, 0);
  assert.equal(ok(await pc.emitWithAck("log:page", { query: "", filter: "roll" })).entries.length, 2);
  assert.equal(ok(await gm.emitWithAck("log:page", { query: "", filter: "roll" })).entries.length, 3);
  assert.equal((await pc.emitWithAck("log:page", { query: "", filter: "all", before: "9".repeat(19) })).ok, false);
  console.log("OK — сообщения, шёпот и поиск с пагинацией и проверкой прав");

  const sheet = { name: "Торин", kind: "pc" as const, data: createDefaultActorData() };
  const actorId = ok(await gm.emitWithAck("actor:save", sheet)).actorId;
  const sceneId = ok(await gm.emitWithAck("scene:save", {
    name: "Поляна", widthCells: 12, heightCells: 10, gridPx: 64,
  })).id;
  const grid = {
    id: sceneId, name: "Поляна", widthCells: 12, heightCells: 10,
    gridPx: 72, gridOffsetX: -11, gridOffsetY: 19, gridOpacity: 0,
  };
  assert.equal((await pc.emitWithAck("scene:save", grid)).ok, false);
  assert.equal((await gm.emitWithAck("scene:save", { ...grid, gridOpacity: 101 })).ok, false);
  ok(await gm.emitWithAck("scene:save", grid));
  await until(() => map?.scenes[0]?.gridOffsetX === -11 && map.scenes[0].gridOpacity === 0,
    "Настройки сетки не дошли до игрока");
  const areas = () => map?.scenes.find(s => s.id === sceneId)?.templates ?? [];
  const template = { shape: "cone" as const, sizeFt: 15, lineWidthFt: 5,
    x1: 2.5, y1: 1, x2: 3, y2: 5, color: "#38bdf8" };
  const add = { action: "add" as const, sceneId, template };
  const both = await Promise.all([
    gm.emitWithAck("scene:templates", add),
    pc.emitWithAck("scene:templates", { ...add, template: { ...template, shape: "line" } }),
  ]);
  both.forEach(ack => ok(ack));
  await until(() => areas().length === 2, "Обе области должны дойти до игрока");
  const mine = areas().find(t => t.ownerId === member.id)!;
  const theirs = areas().find(t => t.ownerId !== member.id)!;
  assert.equal(mine.shape, "line");
  const remove = { action: "remove" as const, sceneId, ids: [theirs.id, mine.id] };
  assert.equal((await pc.emitWithAck("scene:templates", remove)).ok, false);
  assert.equal((await pc.emitWithAck("scene:templates", {
    ...add, template: { ...template, x1: 40 },
  })).ok, false);
  const nextScene = ok(await gm.emitWithAck("scene:save", {
    name: "Пещера", widthCells: 14, heightCells: 10, gridPx: 64, setActive: true,
  })).id;
  await until(() => map?.activeSceneId === nextScene, "Смена сцены");
  assert.equal(areas().length, 0);
  assert.equal((await pc.emitWithAck("scene:templates", add)).ok, false);
  ok(await gm.emitWithAck("scene:activate", { sceneId }));
  await until(() => areas().length === 2, "Сохранение областей при смене сцены");
  ok(await pc.emitWithAck("scene:templates", { ...remove, ids: [mine.id] }));
  await until(() => areas().length === 1 && areas()[0].id === theirs.id, "Удаление своей области");
  ok(await gm.emitWithAck("scene:templates", remove));
  await until(() => areas().length === 0, "Очистка областей мастером");
  console.log("OK — одновременные шаблоны, права удаления, переключение сцен");
  const tokenId = ok(await gm.emitWithAck("token:create", {
    sceneId, actorId, name: sheet.name, x: 1, y: 1,
  })).id;
  const combatantId = ok(await gm.emitWithAck("token:toCombat", { tokenId, initiativeMode: "roll" })).id;
  assert.equal((await pc.emitWithAck("token:duplicate", { tokenId })).ok, false);
  const copyId = ok(await gm.emitWithAck("token:duplicate", { tokenId })).id;
  const copy = (await pool.query("SELECT * FROM tokens WHERE id=$1", [copyId])).rows[0];
  assert.equal(copy.actor_id, actorId);
  assert.equal(copy.combatant_id, null);
  assert.equal(Math.hypot(copy.x - 1, copy.y - 1), 1);
  ok(await gm.emitWithAck("token:delete", { tokenId: copyId }));
  const assign = { actorId, ownerId: member.id };
  assert.equal((await pc.emitWithAck("actor:assign", assign)).ok, false);
  assert.equal((await gm.emitWithAck("actor:assign", { actorId, ownerId: legacyId })).ok, false);
  ok(await gm.emitWithAck("actor:assign", assign));
  const move = { tokenId, x: 5, y: 6 };
  const token = () => map?.tokens.find(t => t.id === tokenId);
  assert.equal((await pc.emitWithAck("token:move", move)).ok, false);
  ok(await gm.emitWithAck("token:move", { ...move, x: 2 }));
  ok(await gm.emitWithAck("combat:toggleActive", { active: true }));
  await until(() => Boolean(token()?.canMove), "Игрок не может двигать токен после старта");
  const readTurn = async () => (await pool.query(
    "SELECT active_combatant_id, round FROM combats WHERE campaign_id=$1", [campaignId])).rows[0];
  const before = await readTurn();
  assert.equal(before.active_combatant_id, combatantId);
  const end = { direction: "next" as const, endTurn: { combatantId, round: before.round } };
  assert.equal((await guestSocket.emitWithAck("combat:turn", end)).ok, false);
  assert.equal((await pc.emitWithAck("combat:turn", { direction: "next" })).ok, false);
  assert.equal((await pc.emitWithAck("combat:turn", { ...end, direction: "prev" })).ok, false);
  ok(await pc.emitWithAck("combat:turn", end));
  assert.equal((await readTurn()).round, before.round + 1);
  assert.equal((await pc.emitWithAck("combat:turn", end)).ok, false);
  ok(await gm.emitWithAck("combat:undo"));
  assert.deepEqual(await readTurn(), before);
  console.log("OK — копия токена, права на завершение хода, повтор и отмена");
  ok(await pc.emitWithAck("token:move", move));
  await until(() => token()?.x === 5, "Токен не переместился");
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => token()?.x === 2, "Отмена перемещения");
  ok(await gm.emitWithAck("combat:toggleActive", { active: false }));
  assert.equal((await pc.emitWithAck("combat:turn", end)).ok, false);
  await until(() => token()?.canMove === false, "Пауза не дошла до игрока");
  assert.equal((await pc.emitWithAck("token:move", move)).ok, false);
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => Boolean(token()?.canMove), "Отмена паузы");
  ok(await pc.emitWithAck("actor:save", { ...sheet, id: actorId, name: "Гром" }));
  await until(() => token()?.name === "Гром", "Переименование токена");
  const cbt = await pool.query("SELECT name, actor_id FROM combatants WHERE id = $1", [combatantId]);
  assert.deepEqual(cbt.rows[0], { name: "Гром", actor_id: actorId });
  const wounded = { ...sheet, id: actorId, name: "Гром", data: {
    ...sheet.data, hp: { current: 6, max: 10, temp: 1 }, notes: "Старый ключ",
  }};
  ok(await pc.emitWithAck("actor:save", wounded));
  ok(await pc.emitWithAck("actor:save", wounded));
  await until(() => token()?.hpCurrent === 6, "HP из листа");
  assert.equal((await pc.emitWithAck("token:update", { tokenId, hpCurrent: 4 })).ok, false);
  ok(await gm.emitWithAck("token:update", { tokenId, hpCurrent: 12, hpMax: 7 }));
  await until(() => token()?.hpCurrent === 7 && token()?.hpMax === 7, "Ограничение HP на карте");
  const hpLog = ok(await pc.emitWithAck("log:page", { query: "Гром", filter: "combat" }));
  assert.equal(hpLog.entries.filter(e => e.eventType === "hp").length, 2);
  assert.match(hpLog.entries[0].payload.label, /Лист.*10\/10 → 6\/10/);
  assert.match(hpLog.entries[1].payload.label, /Карта.*7\/7/);
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => token()?.hpCurrent === 6, "Отмена HP карты");
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => token()?.hpCurrent === 10 && token()?.hpTemp === 0, "Отмена HP листа");
  const saved = (await pool.query("SELECT data FROM actors WHERE id = $1", [actorId])).rows[0].data;
  assert.equal(saved.notes, wounded.data.notes);
  assert.deepEqual(saved.hp, sheet.data.hp);
  console.log("OK — ручные изменения HP, журнал без дублей и восстановление листа");

  ok(await gm.emitWithAck("combat:toggleCondition", { combatantId, condition: "Концентрация" }));
  ok(await gm.emitWithAck("combat:hp", { combatantId, action: { kind: "temp", amount: 25 } }));
  ok(await gm.emitWithAck("combat:hp", { combatantId, action: { kind: "damage", amount: 23 } }));
  await until(() => playerLog.some(e => e.payload.concentrationDc === 11), "DC концентрации");
  await until(() => token()?.hpTemp === 2, "Урон не дошёл до токена");
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => token()?.hpTemp === 25, "Отмена урона");
  ok(await gm.emitWithAck("combat:turn", { direction: "next" }));
  await until(() => playerLog.some(e => e.eventType === "round"), "Нет записи о раунде");
  assert.ok(playerLog.some(e => e.eventType === "condition"));
  console.log("OK — журнал состояний и раундов, концентрация, отмена урона");
  const edit = { combatantId, name: "Псевдоним", initiative: 18, ac: 17, hpMax: 7 };
  assert.equal((await pc.emitWithAck("combat:edit", edit)).ok, false);
  ok(await gm.emitWithAck("combat:edit", edit));
  await until(() => token()?.hpMax === 7 && token()?.hpCurrent === 7, "Правка максимума HP");
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => token()?.hpMax === 10 && token()?.hpCurrent === 10, "Отмена правки");
  ok(await gm.emitWithAck("combat:toggleCondition", { combatantId, condition: "Сон", rounds: 1 }));
  ok(await gm.emitWithAck("combat:turn", { direction: "next" }));
  await until(() => playerLog.some(e => e.payload.label.includes("истекли")), "Срок состояния");
  await until(() => token()?.conditions.includes("Сон") === false, "Состояние на токене не снято");
  ok(await gm.emitWithAck("combat:undo"));
  await until(() => Boolean(token()?.conditions.includes("Сон")), "Отмена снятия состояния");
  assert.equal((await pc.emitWithAck("combat:deathSave", { combatantId })).ok, false);
  ok(await gm.emitWithAck("combat:hp", { combatantId, action: { kind: "damage", amount: 40 } }));
  ok(await pc.emitWithAck("combat:deathSave", { combatantId }));
  await until(() => playerLog.some(e => e.eventType === "deathSave"), "Спасбросок от смерти");
  ok(await gm.emitWithAck("combat:hp", { combatantId, action: { kind: "heal", amount: 3 } }));
  const healed = await pool.query("SELECT name, death_saves FROM combatants WHERE id = $1", [combatantId]);
  assert.deepEqual(healed.rows[0], { name: "Гром", death_saves: null });
  console.log("OK — правки, длительность состояний, спасбросок и сброс при лечении");
  ok(await gm.emitWithAck("actor:assign", { actorId, ownerId: null }));
  assert.equal((await pc.emitWithAck("token:move", move)).ok, false);
  assert.equal((await pc.emitWithAck("actor:save", { ...sheet, id: actorId })).ok, false);
  console.log("OK — передача листа, пауза, ход, Undo и переименование");

  const enemy = { ...sheet, name: "Гоблин (+)", kind: "monster" as const };
  const id = ok(await gm.emitWithAck("actor:save", enemy)).actorId;
  for (const name of [enemy.name, enemy.name + " 2", "Вожак"]) {
    ok(await gm.emitWithAck("token:create", { sceneId, name, actorId: id, hpCurrent: 4, x: 0, y: 0 }));
  }
  ok(await gm.emitWithAck("actor:toCombat", { actorId: id, initiativeMode: "group", count: 2 }));
  ok(await gm.emitWithAck("actor:save", { ...enemy, id, name: "Орк" }));
  const tokens = await pool.query("SELECT name, hp_current FROM tokens WHERE actor_id = $1", [id]);
  assert.deepEqual(tokens.rows.map(t => t.name).sort(), ["Вожак", "Орк", "Орк 2"]);
  assert.ok(tokens.rows.every(t => t.hp_current === 4));
  const victim = (await pool.query("SELECT id FROM tokens WHERE actor_id = $1 LIMIT 1", [id])).rows[0];
  ok(await gm.emitWithAck("token:update", { tokenId: victim.id, hpCurrent: 3 }));
  assert.equal(ok(await pc.emitWithAck("log:page", { query: "Карта", filter: "combat" }))
    .entries.some(e => e.payload.label.includes("Орк")), false);
  const enemies = await pool.query("SELECT id, name, initiative FROM combatants WHERE actor_id = $1 ORDER BY name", [id]);
  assert.deepEqual(enemies.rows.map(t => t.name), ["Орк 1", "Орк 2"]);
  assert.equal(enemies.rows[0].initiative, enemies.rows[1].initiative);
  ok(await gm.emitWithAck("combat:hp", {
    combatantId: enemies.rows[0].id, action: { kind: "damage", amount: 1 },
  }));
  ok(await gm.emitWithAck("roll:create", { expression: "1d4", label: "Конец" }));
  await until(() => playerLog.at(-1)?.payload.label === "Конец", "Нет итогового броска");
  assert.equal(playerLog.some(e => e.payload.label.includes("Орк")), false);
  await until(() => gmLog.some(e => e.eventType === "hp" && e.isSecret), "Нет записи мастера");
  const alternate = ok(await gm.emitWithAck("token:create", {
    sceneId, name: "Старый вожак", actorId: id, x: 2, y: 1,
  })).id;
  const link = { tokenId: alternate, combatantId: enemies.rows[0].id };
  ok(await gm.emitWithAck("token:linkCombatant", link));
  ok(await gm.emitWithAck("combat:remove", { combatantId: link.combatantId }));
  ok(await gm.emitWithAck("combat:undo"));
  const restored = await pool.query("SELECT name, combatant_id, hp_current FROM tokens WHERE id = $1", [alternate]);
  assert.deepEqual(restored.rows[0], { name: "Старый вожак", combatant_id: link.combatantId, hp_current: 9 });
  console.log("OK — ручная привязка и восстановление копии монстра");
  const mage = { ...sheet, name: "Маг", data: {
    ...sheet.data, spellcastingAbility: "int" as const, spellSlots: { 1: { current: 1, max: 1 } },
    spells: [{ id: "spark", favorite: true, name: "Искра", kind: "save" as const, level: 1,
      ability: "dex" as const, dice: "d6 + 2", extraDice: "", addModifier: false, notes: "", onSave: "half" as const }],
  }};
  const mageId = ok(await pc.emitWithAck("actor:save", mage)).actorId;
  assert.equal((await pool.query("SELECT data FROM actors WHERE id=$1", [mageId])).rows[0].data.spells[0].favorite, true);
  const cast = { actorId: mageId, spellId: "spark", targetId: enemies.rows[1].id, level: 1, pact: false };
  assert.equal((await guestSocket.emitWithAck("spell:cast", cast)).ok, false);
  assert.equal((await pc.emitWithAck("spell:cast", { ...cast, level: 0 })).ok, false);
  assert.equal((await pc.emitWithAck("spell:cast", { ...cast, targetId: randomUUID() })).ok, false);
  const hidden = async () => (await pool.query("SELECT is_hidden FROM combatants WHERE id=$1", [cast.targetId])).rows[0].is_hidden;
  if (!await hidden()) ok(await gm.emitWithAck("combat:toggleHidden", { combatantId: cast.targetId }));
  assert.equal((await pc.emitWithAck("spell:cast", cast)).ok, false);
  ok(await gm.emitWithAck("combat:toggleHidden", { combatantId: cast.targetId }));
  const attempts = await Promise.all([pc.emitWithAck("spell:cast", cast), pc.emitWithAck("spell:cast", cast)]);
  assert.equal(attempts.filter(a => a.ok).length, 1, JSON.stringify(attempts));
  const result = attempts.find(a => a.ok)!;
  assert.ok(result.entry.payload.spell);
  assert.equal(result.entry.payload.result?.expression, "1d6+2");
  assert.equal(result.entry.payload.spell.check, undefined);
  await until(() => gmLog.some(e => e.id === result.entry.id && !!e.payload.spell?.check), "Мастер не получил спасбросок");
  await until(() => playerLog.some(e => e.id === result.entry.id), "Игрок не получил результат");
  assert.equal(playerLog.find(e => e.id === result.entry.id)?.payload.spell?.check, undefined);
  const history = ok(await pc.emitWithAck("log:page", { filter: "roll", query: "Искра" }));
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0].payload.spell?.check, undefined);
  assert.equal((await pc.emitWithAck("actor:save", { ...mage, id: mageId })).ok, false);
  assert.equal((await pool.query("SELECT data FROM actors WHERE id=$1", [mageId])).rows[0].data.spellSlots[1].current, 0);
  console.log("OK — книга, скрытая цель, приватность спасброска и одновременная трата последней ячейки");
  const battlefield = ok(await gm.emitWithAck("scene:save", {
    name: "Озеро", widthCells: 15, heightCells: 12, gridPx: 64, setActive: true,
  })).id;
  const makeTarget = async (x: number, name: string, extra = {}) => ok(await gm.emitWithAck("token:create", {
    sceneId: battlefield, x, y: 5, name, actorId: id, isHidden: false, ...extra,
  })).id;
  const orc1 = await makeTarget(4, "Левый", { sizeCells: 2 });
  const orc2 = await makeTarget(6, "Правый");
  const inCombat = ok(await gm.emitWithAck("token:toCombat", { tokenId: orc1, initiativeMode: "roll" })).id;
  await makeTarget(7, "Скрытый", { isHidden: true });
  await makeTarget(5, "В тумане");
  await makeTarget(9, "Дальний");
  await makeTarget(3, "Предмет", { actorId: null });
  ok(await gm.emitWithAck("scene:fog", { sceneId: battlefield, mode: "add", cells: ["5,5"] }));
  const circle = { ...template, shape: "circle" as const, sizeFt: 10, x1: 5.5, y1: 5.5 };
  const wizard = ok(await pc.emitWithAck("actor:save", { ...mage, name: "Чародей", data: {
    ...mage.data, spellSlots: { 1: { current: 2, max: 2 } },
    spells: [{ ...mage.data.spells[0], name: "Волна", area: { shape: "circle", sizeFt: 10, lineWidthFt: 5 } }],
  }})).actorId;
  const wave = { actorId: wizard, spellId: "spark", level: 1, pact: false, sceneId: battlefield,
    placement: { template: circle } };
  const rejectArea = async (patch: object) => assert.equal((await pc.emitWithAck("spell:area", { ...wave, ...patch })).ok, false);
  await rejectArea({ sceneId });
  await rejectArea({ placement: { templateId: randomUUID() } });
  await rejectArea({ placement: { template: { ...circle, sizeFt: 20 } } });
  await rejectArea({ placement: { template: { ...circle, x1: 14 } } });
  await rejectArea({ targetId: orc1 });
  assert.equal((await guestSocket.emitWithAck("spell:area", wave)).ok, false);
  const remaining = async () => (await pool.query("SELECT data FROM actors WHERE id=$1", [wizard])).rows[0].data.spellSlots[1].current;
  assert.equal(await remaining(), 2);
  ok(await pc.emitWithAck("spell:area", wave));
  await until(() => map?.activeSceneId === battlefield && map.scenes[0].templates.length === 1, "Область не появилась");
  assert.equal(await remaining(), 1);
  const query = { query: "Волна", filter: "roll" as const };
  const all = ok(await gm.emitWithAck("log:page", query)).entries;
  const visible = ok(await pc.emitWithAck("log:page", query)).entries;
  assert.equal(all.length, 4);
  assert.ok(all.every(e => e.payload.spell?.check && e.payload.result?.total === all[0].payload.result?.total));
  assert.deepEqual(visible.map(e => e.payload.spell?.areaTokenId).sort(), [orc1, orc2].sort());
  assert.equal(visible.find(e => e.payload.spell?.areaTokenId === orc1)?.payload.damageMeta?.targetCombatantId, inCombat);
  assert.ok(visible.every(e => !e.payload.spell?.check));
  assert.equal(playerLog.filter(e => e.payload.label.includes("Волна")).length, 2);
  const reuse = { ...wave, placement: { templateId: map!.scenes[0].templates[0].id } };
  ok(await pc.emitWithAck("spell:area", reuse));
  assert.equal(await remaining(), 0);
  await rejectArea({});
  assert.equal((await pool.query("SELECT templates FROM scenes WHERE id=$1", [battlefield])).rows[0].templates.length, 1);
  assert.equal(ok(await pc.emitWithAck("log:page", query)).entries.length, 4);
  console.log("OK — область, общий урон, разные цели, туман, повторное применение и откат");
  const hp = async (target: string) => (await pool.query(
    "SELECT hp_current FROM combatants WHERE id=$1", [target])).rows[0].hp_current;
  const initialHp = await hp(inCombat);
  const damage = { expression: "1d4", targetCombatantId: inCombat, rollKind: "damage" as const };
  assert.equal((await pc.emitWithAck("combat:auto", true)).ok, false);
  ok(await pc.emitWithAck("roll:create", damage));
  assert.equal(await hp(inCombat), initialHp);
  ok(await gm.emitWithAck("combat:auto", true));
  ok(await gm.emitWithAck("roll:create", { ...damage, rollKind: "attack" }));
  ok(await pc.emitWithAck("roll:create", { ...damage, targetCombatantId: null }));
  assert.equal(await hp(inCombat), initialHp);
  const hit = ok(await pc.emitWithAck("roll:create", damage)).entry;
  assert.equal(hit.payload.autoApplied, true);
  assert.equal(await hp(inCombat), initialHp - hit.payload.result!.total);
  assert.equal(map?.tokens.find(t => t.id === orc1)?.hpCurrent, null);
  await until(() => gmMap?.tokens.find(t => t.id === orc1)?.hpCurrent === initialHp - hit.payload.result!.total, "Авто · HP на карте");
  const autoMage = ok(await pc.emitWithAck("actor:save", { ...mage, name: "Целитель", data: {
    ...mage.data, spells: [
      { ...mage.data.spells[0], kind: "heal", level: 0, name: "Ключ", dice: "1d4+5" },
      { ...mage.data.spells[0], id: "storm", level: 0, name: "Шквал" },
    ],
  }})).actorId;
  const heal = ok(await pc.emitWithAck("spell:cast", { ...cast, actorId: autoMage, level: 0, targetId: inCombat })).entry;
  assert.equal(heal.payload.autoApplied, true);
  assert.equal(await hp(inCombat), initialHp);
  const secondTarget = ok(await gm.emitWithAck("token:toCombat", { tokenId: orc2, initiativeMode: "roll" })).id;
  const secondHp = await hp(secondTarget);
  ok(await pc.emitWithAck("spell:area", { ...reuse, actorId: autoMage, spellId: "storm", level: 0 }));
  const storm = ok(await gm.emitWithAck("log:page", { ...query, query: "Шквал" })).entries;
  assert.equal(storm.filter(e => e.payload.autoApplied).length, 2);
  for (const [target, startHp] of [[inCombat, initialHp], [secondTarget, secondHp]] as const) {
    const row = storm.find(e => e.payload.damageMeta?.targetCombatantId === target)!;
    assert.equal(await hp(target), Math.max(0, startHp - row.payload.spell!.amount));
  }
  ok(await gm.emitWithAck("combat:undo"));
  assert.equal(await hp(inCombat), initialHp);
  assert.equal(await hp(secondTarget), secondHp);
  ok(await gm.emitWithAck("combat:auto", false));
  ok(await gm.emitWithAck("roll:create", damage));
  assert.equal(await hp(inCombat), initialHp);
  console.log("OK — Авто только у мастера, урон, лечение, область, общая отмена и отключение");
  await api("logout", {}, player.cookie);
  await until(() => !pc.connected, "Выход не закрыл сокет");
  console.log("OK — копии шаблона, персональные имена и HP, выход из сессии");
}

main().finally(async () => {
  for (const socket of sockets) socket.close();
  try {
    await pool.query("DELETE FROM campaigns WHERE id = ANY($1::uuid[])", [campaigns]);
    await pool.query("DELETE FROM accounts WHERE name = ANY($1::text[])", [names]);
  } finally {
    await pool.end();
  }
}).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
