import "./env";
import { createServer, startServer } from "./server";

async function main() {
  const server = await createServer();

  const shutDown = async (signal: NodeJS.Signals) => {
    server.log.info({ signal }, "Received shutdown signal");
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      server.log.error({ err }, "Error during shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", shutDown);
  process.on("SIGTERM", shutDown);

  try {
    await startServer(server);
  } catch (err) {
    server.log.error({ err }, "Failed to start server");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Unhandled error", err);
  process.exit(1);
});
