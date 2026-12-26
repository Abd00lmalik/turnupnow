import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    // Compile-time brand strings (overridable at build time for custom deployments).
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "1.0.0"),
  },
  build: {
    sourcemap: false,
    target: "es2022",
  },
  server: {
    port: 5173,
  },
});
