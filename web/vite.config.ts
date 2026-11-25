import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  plugins: [react()],
  resolve: { alias: { "@shared": path.resolve(here, "../shared") } },
  build: {
    outDir: path.resolve(here, "../dist/web"),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        // Pages load on their own (see App.tsx). React and the icons are shared by every page, so they get one
        // chunk each instead of dozens of tiny ones, and stay cached between releases that only change pages.
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler|cookie|set-cookie-parser)[\\/]/ },
            { name: "icons", test: /node_modules[\\/]lucide-react[\\/]/ },
          ],
        },
      },
    },
  },
  server: { port: 5173, proxy: { "/api": "http://localhost:3100", "/health": "http://localhost:3100" } },
});
