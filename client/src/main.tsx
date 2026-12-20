import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Не найден #root");

// StrictMode в dev-режиме дважды монтирует компоненты, чтобы сразу ловить утечки подписок/сокетов
createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);