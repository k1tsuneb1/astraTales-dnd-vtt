import { useEffect, useState } from "react";
import type { Socket } from "socket.io-client";
import { tokensInArea } from "../../src/engine/area";
import type { ActorView, AreaCast, Spell } from "../../src/types/dnd";
import type { ClientToServerEvents, ServerToClientEvents } from "../../src/types/events";
import type { SceneView, TemplateConfig, TemplateDraft, TokenView } from "../../src/types/map";

export const shapes = { circle: "Круг", cone: "Конус", cube: "Куб", line: "Линия" };
export function describeArea(area: TemplateConfig) {
  return shapes[area.shape] + " " + (area.shape === "circle" ? "R" : "") + area.sizeFt +
    (area.shape === "line" ? "×" + area.lineWidthFt : "") + " фт";
}
export type AimInput = Omit<AreaCast, "placement" | "sceneId">;
export type StartAim = (input: AimInput, spell: Spell) => void;

type Aim = AimInput & { sceneId: string; spell: Spell };
type Options = {
  scene: SceneView | null; actors: ActorView[]; tokens: TokenView[]; config: TemplateConfig;
  socket: Socket<ServerToClientEvents, ClientToServerEvents> | null;
  done: (success: boolean) => void;
};

export function useAreaAim({ scene, actors, tokens, config, socket, done }: Options) {
  const [aim, setAim] = useState<Aim | null>(null);
  const [draft, setDraft] = useState<TemplateDraft | null>(null);
  const [placedId, setPlacedId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const actor = actors.find(a => a.id === aim?.actorId);
  const spell = aim?.spell;
  const fixed = spell?.area;
  const settings = fixed ?? config;
  const options = (scene?.templates ?? []).filter(t => !fixed ||
    (t.shape === fixed.shape && t.sizeFt === fixed.sizeFt &&
      (t.shape !== "line" || t.lineWidthFt === fixed.lineWidthFt)));
  const existing = options.find(t => t.id === placedId);
  const preview = aim && draft && !placedId ? { ...draft, ...settings } : null;
  const area = aim ? existing ?? preview : null;
  const hit = area ? tokensInArea(area, tokens) : [];
  const needsSheet = spell?.kind === "save";
  const eligible = hit.filter(t => !needsSheet || t.hasSheet);
  const skipped = hit.filter(t => needsSheet && !t.hasSheet);

  function cancel() {
    if (busy) return;
    setAim(null);
    done(false);
  }
  useEffect(() => {
    if (!aim || busy) return;
    if (scene?.id !== aim.sceneId || !actor?.data.spells?.some(s => s.id === aim.spellId)) {
      cancel();
      return;
    }
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [aim, scene?.id, actor, busy]);

  async function confirm() {
    if (!aim || !area || busy || !socket?.connected || !eligible.length) return;
    setBusy(true);
    setError("");
    try {
      const { actorId, sceneId, spellId, pact, level } = aim;
      const response = await socket.timeout(10000).emitWithAck("spell:area", {
        actorId, spellId, sceneId, level, pact,
        placement: existing ? { templateId: existing.id } : { template: area },
      });
      if (!response.ok) return setError(response.error);
      setAim(null);
      done(true);
    } catch {
      setError("Нет подтверждения. Проверь чат перед повторным применением.");
    } finally { setBusy(false); }
  }

  return {
    active: !!aim, settings, fixed: !!fixed || !!existing, cancel,
    begin(input: AimInput, spell: Spell) {
      if (!scene) return;
      setAim({ ...input, spell, sceneId: scene.id });
      setError(""); setDraft(null); setPlacedId("");
    },
    place(template: TemplateDraft) {
      if (busy) return;
      setError(""); setPlacedId(""); setDraft(template);
    },
    preview,
    targetIds: aim ? new Set(eligible.map(t => t.id)) : undefined,
    controls: aim && <section className="tool-popover area-aim">
      <div className="row">
        <strong>{aim.spell.name}</strong>
        <span className="spell-rank">{aim.level ? (aim.pact ? "Договор · " : "") + aim.level + " кр." : "Заговор"}</span>
        <span>{describeArea(area ?? settings)}</span>
        {!!options.length && <select className="select-input" aria-label="Шаблон на карте"
          disabled={busy} value={existing?.id ?? ""} onChange={e => {
            setPlacedId(e.target.value); setDraft(null); setError("");
          }}>
          <option value="">Новая область</option>
          {options.map((t, i) => <option key={t.id} value={t.id}>
            №{i + 1} · {describeArea(t)} · {Math.floor(t.x1) + 1}, {Math.floor(t.y1) + 1}
          </option>)}
        </select>}
      </div>
      <div className="row" aria-live="polite">
        {placedId && !existing ? <span className="spell-hint">Шаблон удалён. Нарисуй новую область.</span> : !area ? <span>{settings.shape === "circle" ? "Нажми на карте, чтобы выбрать центр" :
          "Потяни от начальной точки в сторону действия"}</span> :
          <><b>Цели ({eligible.length})</b>
            <span>{eligible.map(t => t.name).join(", ") || "Нет подходящих целей"}</span></>}
        {!!skipped.length && <span className="spell-hint">Пропуск без листа · {skipped.map(t => t.name).join(", ")}</span>}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="row">
        <span className="muted">{actor?.name} · Учитываются союзники и сам заклинатель</span>
        <span className="spacer" />
        <button className="chip" disabled={busy} onClick={cancel}>Отмена · Esc</button>
        <button disabled={busy || !eligible.length || !socket?.connected} onClick={() => void confirm()}>
          {busy ? "Бросок…" : "Применить область"}
        </button>
      </div>
    </section>,
  };
}
