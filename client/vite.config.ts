import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // Доступно из браузера Windows по localhost:5173
    port: 5173,
    // Проксируем запросы к бэкенду: браузер думает, что всё живёт на одном адресе (без CORS)
    proxy: {
      "/api": "http://localhost:3000",
      "/health": "http://localhost:3000",
      "/uploads": "http://127.0.0.1:3000",
      "/socket.io": {
        target: "http://localhost:3000",
        ws: true, // Включаем проксирование WebSocket-соединений
      },
    },
  },
});