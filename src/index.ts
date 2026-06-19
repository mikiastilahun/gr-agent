import "dotenv/config";
import { loadConfig } from "./config.js";
import { buildAgent } from "./agent.js";
import { startServer } from "./server.js";

async function main() {
  const config = await loadConfig();
  const built = await buildAgent(config);
  await startServer(built, config);

  const shutdown = async (signal: string) => {
    console.log(`\n[shutdown] received ${signal}, closing MCP clients...`);
    try {
      await built.closeMcp();
    } catch (err) {
      console.error("[shutdown] error closing MCP clients:", err);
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
