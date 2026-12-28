import { useEffect, useRef, useState } from "react";
import type { Campaign, LobbyState, SessionUser } from "../../src/types/events";
import type { ActorView } from "../../src/types/dnd";
import "./lobby.css";

async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch("/api/" + path, {
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || !result) throw new Error(result?.error ?? "Сервер недоступен");
  return result;
}

export function Lobby({ onEnter }: { onEnter: (campaign: Campaign) => void }) {
  const [account, setAccount] = useState<LobbyState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [register, setRegister] = useState(false);
  const [code, setCode] = useState(() => new URLSearchParams(location.hash.slice(1)).get("join") ?? "");

  useEffect(() => {
    let current = true;
    request<LobbyState>("session").then(data => {
      if (current) setAccount(data);
    }).catch(err => {
      if (current && err.message !== "Войди в аккаунт") setError("Не удалось проверить сессию");
    }).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, []);

  async function submit(action: string, body: object) {
    setError("");
    setBusy(true);
    try {
      const result = await request<LobbyState>(action, body);
      setAccount(action === "logout" ? null : result);
      if (action === "join") {
        history.replaceState(null, "", location.pathname + location.search);
        setCode("");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Нет ответа от сервера");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="lobby">
      <section className="lobby-box">
        <div className="lobby-brand">
          <svg width="48" height="52" viewBox="0 0 48 52" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
            <path d="M24 2 45 14V38L24 50 3 38V14Z M3 14 24 11 45 14 36 34 24 50 12 34 3 14 M24 2V11L12 34H36L24 11 M3 38 12 34 M45 38 36 34" />
            <path d="M24 18 25.5 24 30 25 25.5 26 24 31 22.5 26 18 25 22.5 24Z" fill="currentColor" />
          </svg>
          AstraTales
        </div>
        {account ? (
          <>
            <div className="row">
              <strong>{account.name}</strong>
              <span className="spacer" />
              <button className="chip" disabled={busy} onClick={() => void submit("logout", {})}>Выйти</button>
            </div>
            <h1>Мои кампании</h1>
            {!account.campaigns.length && <p className="muted">Создай кампанию как мастер или присоединись по приглашению.</p>}
            {account.campaigns.map(c => (
              <button className="campaign-link" key={c.id} disabled={busy} onClick={() => onEnter(c)}>
                <span>{c.campaignName}</span>
                <span className={c.role === "gm" ? "badge badge--gm" : "badge"}>
                  {c.role === "gm" ? "Мастер" : "Игрок"}
                </span> →
              </button>
            ))}
            <form className="lobby-action" onSubmit={e => {
              e.preventDefault();
              const form = e.currentTarget;
              void submit("campaigns", { name: new FormData(form).get("name") });
            }}>
              <input type="text" name="name" aria-label="Название кампании" placeholder="Название кампании" maxLength={80} required />
              <button disabled={busy}>Создать</button>
            </form>
            <form className="lobby-action" onSubmit={e => {
              e.preventDefault();
              void submit("join", { code: code.split("#join=").at(-1)?.trim() });
            }}>
              <input type="text" value={code} aria-label="Приглашение" placeholder="Ссылка или код приглашения" onChange={e => setCode(e.target.value)} required />
              <button disabled={busy}>Принять</button>
            </form>
          </>
        ) : (
          <form className="form" onSubmit={e => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void submit(register ? "register" : "login", { name: data.get("name"), password: data.get("password") });
          }}>
            <h1>{register ? "Регистрация" : "Вход за игровой стол"}</h1>
            {code && <p className="muted">После входа можно будет принять приглашение.</p>}
            <label>Логин<input type="text" autoComplete="username" name="name" minLength={2} maxLength={32} required /></label>
            <label>Пароль<input type="password" autoComplete={register ? "new-password" : "current-password"}
              name="password" minLength={10} maxLength={256} placeholder="Не меньше 10 символов" required /></label>
            <button disabled={busy}>{register ? "Зарегистрироваться" : "Войти"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => {
              setRegister(!register);
              setError("");
            }}>{register ? "Уже есть аккаунт" : "Создать аккаунт"}</button>
          </form>
        )}
        {error && <p role="alert" className="error">{error}</p>}
      </section>
    </main>
  );
}

type PartyProps = {
  campaign: Campaign;
  members: SessionUser[];
  actors: ActorView[];
  assign: (actorId: string, ownerId: string | null) => Promise<void>;
  onClose: () => void;
};

export function Party({ campaign, members, actors, assign, onClose }: PartyProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await fn(); }
    catch (err) { setError(err instanceof Error ? err.message : "Нет ответа от сервера"); }
    finally { setBusy(false); }
  }

  return (
    <dialog className="party card" ref={dialog} onCancel={onClose} aria-label="Участники кампании">
      <div className="form">
        <div className="row"><strong>{campaign.campaignName}</strong><span className="spacer" />
          <button className="chip" onClick={onClose}>Закрыть</button>
        </div>
        {members.map(m => <div key={m.id}>{m.name} · {m.role === "gm" ? "Мастер" : "Игрок"}</div>)}
        {campaign.role === "gm" && <>
          <button disabled={busy} onClick={() => void run(async () => {
            const result = await request<{ code: string }>("invites", { campaignId: campaign.campaignId });
            setUrl(location.origin + "/#join=" + result.code);
            setCopied(false);
          })}>Создать приглашение</button>
          {url && <>
            <p className="muted">Одна ссылка для одного игрока. Действует 24 часа.</p>
            <div className="lobby-action">
              <input aria-label="Ссылка приглашения" type="text" readOnly value={url} onFocus={e => e.currentTarget.select()} />
              <button className="secondary" onClick={() => void run(async () => {
                if (!navigator.clipboard) throw new Error("Выдели и скопируй ссылку вручную");
                await navigator.clipboard.writeText(url);
                setCopied(true);
              })}>{copied ? "Скопировано" : "Копировать"}</button>
            </div>
          </>}
          <strong>Владельцы листов</strong>
          <p className="muted">Владелец видит весь лист, может менять и удалять его, двигать открытые токены во время игры.</p>
          {actors.map(actor => (
            <label className="lobby-action" key={actor.id}>
              <span>{actor.name}</span>
              <select className="select-input" disabled={busy} value={actor.ownerId ?? ""}
                onChange={e => void run(() => assign(actor.id, e.target.value || null))}>
                <option value="">Без владельца</option>
                {actor.ownerId && !members.some(m => m.id === actor.ownerId) &&
                  <option value={actor.ownerId}>{actor.ownerName} (старый участник)</option>}
                {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
          ))}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </dialog>
  );
}
