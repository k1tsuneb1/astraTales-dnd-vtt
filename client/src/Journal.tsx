import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { LOG_PAGE_SIZE } from "../../src/types/events";
import type { Socket } from "socket.io-client";
import type {
  ClientToServerEvents, CombatLogEntry, LogFilter, LogPage, ServerToClientEvents, SessionUser,
} from "../../src/types/events";

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

function mergeEntries(a: CombatLogEntry[], b: CombatLogEntry[]) {
  // BIGSERIAL приходит строкой. Ответ на поиск и прямая трансляция могут пересекаться.
  const entries = new Map([...a, ...b].map(entry => [entry.id, entry]));
  return [...entries.values()].sort((x, y) => x.id.length - y.id.length || x.id.localeCompare(y.id));
}

function matches(entry: CombatLogEntry, filter: LogFilter, query: string) {
  const { eventType, userName, payload } = entry;
  const chat = eventType === "chat" || eventType === "whisper";
  if (filter === "chat" && !chat) return false;
  if (filter === "combat" && (chat || eventType === "roll")) return false;
  if ((filter === "roll" || filter === "whisper") && filter !== eventType) return false;
  return !query || [userName, payload.label, payload.recipientName, payload.result?.expression,
    payload.attackCheck?.targetName, payload.damageMeta?.targetName]
    .some(field => field?.toLowerCase().includes(query));
}

const emptyPage: LogPage = { entries: [], hasMore: false };

function recentPage(page: LogPage, incoming: CombatLogEntry[]): LogPage {
  const entries = mergeEntries(page.entries, incoming);
  return { entries: entries.slice(-LOG_PAGE_SIZE), hasMore: page.hasMore || entries.length > LOG_PAGE_SIZE };
}

export function useJournal(socket: RefObject<Client | null>, connected: boolean, open: boolean) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LogFilter>("all");
  const [historyVersion, setHistoryVersion] = useState(0);
  const [page, setPage] = useState<LogPage>(emptyPage);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<LogPage>(emptyPage);
  const version = useRef(0);
  const log = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const anchor = useRef<number | null>(null);
  const term = query.trim().toLowerCase();

  const onDisconnect = useCallback(() => {
    latest.current = emptyPage;
    version.current++;
  }, []);
  const onHistory = useCallback((entries: CombatLogEntry[], hasMore: boolean) => {
    // Между подключением и выдачей истории уже могли прийти новые события.
    latest.current = recentPage({ entries, hasMore: hasMore || latest.current.hasMore }, latest.current.entries);
    setHistoryVersion(n => n + 1);
  }, []);
  const onEntry = useCallback((entry: CombatLogEntry) => {
    latest.current = recentPage(latest.current, [entry]);
    setPage(prev => ({ ...prev, entries: mergeEntries(prev.entries, [entry]) }));
  }, []);

  const load = useCallback(async (before?: string) => {
    const client = socket.current;
    if (!client?.connected) return;
    const id = ++version.current;
    setBusy(true);
    setError("");
    try {
      const result = await client.timeout(6000).emitWithAck("log:page", { query: term, filter, before });
      if (id !== version.current) return;
      if (!result.ok) throw new Error(result.error);
      if (before && log.current) anchor.current = log.current.scrollHeight - log.current.scrollTop;
      setPage(prev => ({
        entries: mergeEntries(result.entries, prev.entries),
        hasMore: result.hasMore,
      }));
    } catch {
      if (id === version.current) setError("Не удалось загрузить журнал");
    } finally {
      if (id === version.current) setBusy(false);
    }
  }, [term, filter, socket]);

  useEffect(() => {
    if (!connected) return;
    follow.current = true;
    anchor.current = null;
    setError("");
    const filtered = Boolean(term) || filter !== "all";
    setBusy(filtered);
    setPage(filtered ? emptyPage : latest.current);
    const timer = filtered ? window.setTimeout(() => void load(), 250) : undefined;
    return () => {
      version.current++;
      window.clearTimeout(timer);
    };
  }, [connected, historyVersion, load, term, filter, attempt]);

  const entries = page.entries.filter(e => matches(e, filter, term));
  useLayoutEffect(() => {
    const node = log.current;
    if (!node || !open) return;
    if (anchor.current !== null) {
      node.scrollTop = node.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (follow.current) node.scrollTop = node.scrollHeight;
  }, [page, open]);

  function onScroll() {
    const node = log.current;
    if (node) follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 36;
  }

  return {
    entries, log, onDisconnect, onHistory, onEntry, onScroll,
    controls: <div className="journal-controls">
      <input type="search" className="select-input" aria-label="Поиск по журналу"
        placeholder="Поиск по всей кампании" value={query} maxLength={120} onChange={e => setQuery(e.target.value)} />
      <select className="select-input" aria-label="Тип записи" value={filter}
        onChange={e => setFilter(e.target.value as LogFilter)}>
        <option value="all">Все записи</option>
        <option value="roll">Броски</option>
        <option value="combat">Бой</option>
        <option value="chat">Сообщения</option>
        <option value="whisper">Шёпот</option>
      </select>
    </div>,
    beforeEntries: <>
      {error && <button className="chip" disabled={!connected} onClick={() =>
        entries.length ? void load(entries[0].id) : setAttempt(n => n + 1)}>{error} · Повторить</button>}
      {!error && page.hasMore && entries.length > 0 &&
        <button className="chip" disabled={!connected || busy} onClick={() => void load(entries[0].id)}>
          {busy ? "Загрузка…" : "Показать более ранние записи"}
        </button>}
      {!error && !entries.length && <p className="muted">
        {busy ? "Поиск…" : term || filter !== "all" ? "Нет совпадений" : "Журнал пока пуст"}
      </p>}
    </>,
  };
}

export function MessageForm({ socket, members, userId }: {
  socket: Client | null; members: SessionUser[]; userId: string;
}) {
  const [text, setText] = useState("");
  const [recipientId, setRecipientId] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const others = members.filter(m => m.id !== userId);
  const missing = recipientId !== "" && !others.some(m => m.id === recipientId);
  async function send() {
    if (sending || !socket?.connected || !text.trim() || missing) return;
    setSending(true);
    setError("");
    try {
      const ack = await socket.timeout(5000).emitWithAck("chat:send", { text, recipientId: recipientId || null });
      if (ack.ok) setText("");
      else setError(ack.error);
    } catch {
      setError("Нет подтверждения. Проверь журнал перед повторной отправкой.");
    } finally {
      setSending(false);
    }
  }
  return <form className="form" onSubmit={e => { e.preventDefault(); void send(); }}>
    <textarea aria-label="Текст сообщения" rows={2} className="notes-area" disabled={sending}
      value={text} maxLength={2000} onChange={e => setText(e.target.value)}
      placeholder="Enter — отправить, Shift + Enter — новая строка"
      onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void send();
        }
      }} />
    <div className="journal-controls">
      <select className="select-input" aria-label="Получатель" disabled={sending}
        value={recipientId} onChange={e => setRecipientId(e.target.value)}>
        <option value="">Вся кампания</option>
        {missing && <option value={recipientId}>Получатель недоступен</option>}
        {others.map(m => <option key={m.id} value={m.id}>Шёпот → {m.name}</option>)}
      </select>
      <button disabled={!socket?.connected || !text.trim() || sending || missing}>
        {recipientId ? "Шепнуть" : "Отправить"}
      </button>
    </div>
    {error && <p role="alert" className="error">{error}</p>}
  </form>;
}
