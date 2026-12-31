import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const api = "http://127.0.0.1:3000";

/**
 * Cloudflare Access asks people to sign in before the page loads. Vite serves the
 * page in development, so first ask the API, whose local stand-in for Access
 * redirects anyone who isn't signed in.
 */
function localAccess(): Plugin {
  return {
    name: "local-access",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== "/") return next();
        const { cookie } = request.headers;
        fetch(api, { redirect: "manual", headers: cookie ? { cookie } : {} })
          .then((answer) => {
            const location = answer.headers.get("location");
            if (!location) return next();
            response
              .writeHead(302, { location, "cache-control": "no-store" })
              .end();
          })
          .catch(() => {
            response
              .writeHead(503, { refresh: "1", "content-type": "text/plain" })
              .end("Waiting for the API to start");
          });
      });
    },
  };
}

export default defineConfig({
  plugins: [localAccess(), react()],
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: api, ws: true },
      "/test-access": api,
      "/cdn-cgi/access": api,
      "/healthz": api,
    },
  },
});
