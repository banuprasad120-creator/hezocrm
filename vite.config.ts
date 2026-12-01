import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import netlify from "@netlify/vite-plugin-tanstack-start";
import { nitro } from "nitro/vite";

const isVercel = Boolean(process.env.VERCEL);

export default defineConfig({
  plugins: [
    isVercel
      ? nitro()
      : netlify({
          dev: {
            edgeFunctions: { enabled: false },
          },
        }),
    tanstackStart({
      server: { entry: "server" },
    }),
    tsconfigPaths(),
    react(),
    tailwindcss(),
  ],
  server: {
    port: 3000,
    host: true,
  },
});



