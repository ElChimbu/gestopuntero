/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Configuración pensada para Tauri: puerto fijo y salida que el WebView2 de Windows entiende.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
  },
  worker: {
    format: "es",
  },
  build: {
    target: "chrome110",
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      // Ventana de configuración + indicador flotante + anillo de permanencia + mini-cámara + teclado
      input: { main: "index.html", hud: "hud.html", dwell: "dwell.html", minicam: "minicam.html", keyboard: "keyboard.html" },
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
