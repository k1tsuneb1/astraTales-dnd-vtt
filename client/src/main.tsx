import { lazy, StrictMode, Suspense, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { Lobby } from "./Lobby";
import type { Campaign } from "../../src/types/events";
import "./styles.css";

const Table = lazy(async () => ({ default: (await import("./App")).App }));

function Root() {
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const leave = useCallback(() => setCampaign(null), []);
  if (!campaign) return <Lobby onEnter={setCampaign} />;
  return (
    <Suspense fallback={<div className="map-empty">Открываем кампанию…</div>}>
      <Table currentUser={campaign} handleLeave={leave} />
    </Suspense>
  );
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Не найден #root");

// StrictMode в dev-режиме дважды монтирует компоненты, чтобы сразу ловить утечки подписок/сокетов
createRoot(rootEl).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
