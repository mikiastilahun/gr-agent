import "dotenv/config";
import { loadConfig } from "./config.js";
import { buildAgent } from "./agent.js";
import { startServer } from "./server.js";

async function main() {
  const config = await loadConfig();
  const built = await buildAgent(config);
  await startServer(built, config);

  // Close MCP connections cleanly on shutdown.
  const shutdown = async (signal: string) => {
    console.log(`\n[shutdown] received ${signal}, closing MCP client...`);
    try {
      await built.client?.close();
    } catch (err) {
      console.error("[shutdown] error closing MCP client:", err);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
