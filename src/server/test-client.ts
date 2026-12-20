import { io, type Socket } from "socket.io-client";
import { pool } from "../db/pool";
import type {
  ClientToServerEvents,
  CombatLogEntry,
  ServerToClientEvents,
} from "../types/events";

// На клиенте порядок дженериков ОБРАТНЫЙ по сравнению с сервером:
// сначала входящие (от сервера), потом исходящие (к серверу)
type TypedSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

type DevSetupResponse = {
  campaignId: string;
  gm: { id: string; name: string; role: "gm" };
  player: { id: string; name: string; role: "player" };
};

const BASE_URL = "http://localhost:3000";

// Оборачиваем событие connect в Promise, чтобы можно было писать обычный await
function waitConnect(socket: TypedSocket): Promise<void> {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", reject);
  });
}

async function main() {
  // 1. Создаём временную кампанию через HTTP-ручку сервера
  const res = await fetch(`${BASE_URL}/api/dev/setup`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status} при /api/dev/setup`);
  const setup = (await res.json()) as DevSetupResponse;

  // 2. Открываем два сокета — с userId мастера и игрока
  const gmSocket: TypedSocket = io(BASE_URL, { auth: { userId: setup.gm.id } });
  const playerSocket: TypedSocket = io(BASE_URL, {
    auth: { userId: setup.player.id },
  });

  // Собираем сюда всё, что реально прилетело каждому клиенту
  const gmSeen: CombatLogEntry[] = [];
  const playerSeen: CombatLogEntry[] = [];
  gmSocket.on("log:new", (entry) => gmSeen.push(entry));
  playerSocket.on("log:new", (entry) => playerSeen.push(entry));

  try {
    await Promise.all([waitConnect(gmSocket), waitConnect(playerSocket)]);

    // 3. Обычный бросок мастера — должны увидеть оба
    const pubAck = await gmSocket.emitWithAck("roll:create", {
      expression: "1d20+5",
      label: "Открытый бросок GM",
    });
    console.log("Открытый:", pubAck.ok ? pubAck.entry.payload.result.total : pubAck.error);

    // 4. Скрытый бросок мастера — должен увидеть ТОЛЬКО мастер
    const secretAck = await gmSocket.emitWithAck("roll:create", {
      expression: "1d20+2",
      label: "Секретная проверка ловушки",
      isSecret: true,
    });
    console.log("Секрет GM:", secretAck.ok ? secretAck.entry.payload.result.total : secretAck.error);

    // 5. Игрок пытается прислать isSecret: true — сервер обязан сбросить флаг на false
    const spoofAck = await playerSocket.emitWithAck("roll:create", {
      expression: "1d20",
      label: "Попытка игрока скрыть бросок",
      isSecret: true,
    });
    console.log("Попытка игрока isSecret:", spoofAck.ok ? spoofAck.entry.isSecret : spoofAck.error);

    // 6. Невалидная формула — должна вернуться контролируемая ошибка
    const badAck = await playerSocket.emitWithAck("roll:create", {
      expression: "abc",
    });
    console.log("Невалидная формула:", badAck);

    // Небольшая пауза, чтобы все широковещательные события точно долетели
    await new Promise((r) => setTimeout(r, 200));

    console.log("\nИтого увидел GM:", gmSeen.map((e) => e.payload.label));
    console.log("Итого увидел Игрок:", playerSeen.map((e) => e.payload.label));
  } finally {
    gmSocket.close();
    playerSocket.close();
    // Удаляем тестовую кампанию (пользователи и лог удалятся каскадно через ON DELETE CASCADE)
    await pool.query("DELETE FROM campaigns WHERE id = $1", [setup.campaignId]);
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Тест упал:", err);
  process.exitCode = 1;
});