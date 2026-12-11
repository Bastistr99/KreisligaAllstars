import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base './': laeuft unter jedem Pfad (GitHub Pages Unterordner, lokale Vorschau)
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2020", chunkSizeWarningLimit: 900 },
});
