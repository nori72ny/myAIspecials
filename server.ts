import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import "dotenv/config";

import { createMcpProductionRuntimeFromEnv, createMcpProductionSessionRouterFromEnv } from "./src/mcp/mcpProductionRuntime";
import { createOriginApp } from "./src/server/createOriginApp";
import { createGateFetch } from "./src/server/gate/gateFetch";
import { productionStaticProtection } from "./src/server/productionStatic";

function resolvePort(): number {
  const rawPort = process.env.TEST_PORT || process.env.PORT || "3000";
  const port = Number.parseInt(rawPort, 10);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid server port: ${rawPort}`);
  }

  return port;
}

async function startServer() {
  const gateFetch = createGateFetch(process.env);
  const mcp = createMcpProductionRuntimeFromEnv(process.env, gateFetch);
  const app = createOriginApp(process.env, {
    mcp,
    mcpAgent: mcp?.agentRouter,
    mcpSession: createMcpProductionSessionRouterFromEnv(process.env, gateFetch),
    gateFetch,
  });
  const PORT = resolvePort();

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(productionStaticProtection);
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
