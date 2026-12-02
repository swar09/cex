import { handle } from "./src/app";
import { config } from "./src/config";
import { migrate } from "./src/db";

await migrate();

const server = Bun.serve({
  hostname: config.AUTH_SERVICE_HOST,
  port: config.AUTH_SERVICE_PORT,
  fetch: handle,
});

console.log(`auth-service listening on ${server.hostname}:${server.port}`);
