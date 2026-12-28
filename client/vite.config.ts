import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const { PORT } = loadEnv(mode, "..", "PORT");
  const target = `http://127.0.0.1:${PORT || 3000}`;
  return {
    plugins: [react()],
    server: {
      host: true, // Доступно из браузера Windows по localhost:5173
      port: 5173,
      // Проксируем запросы к бэкенду: браузер думает, что всё живёт на одном адресе (без CORS)
      proxy: {
        "/api": target,
        "/health": target,
        "/uploads": target,
        "/socket.io": {
          target,
          ws: true, // Включаем проксирование WebSocket-соединений
        },
      },
    },
  };
});
