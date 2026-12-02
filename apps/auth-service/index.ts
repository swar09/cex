import { ZodError } from "zod";
import { config } from "./src/config";
import { migrate } from "./src/db";
import { getJwks, health, login, logout, signup, updatePassword, verifyPassword } from "./src/handlers";
import { HttpError, reply } from "./src/http";

type Handler = (req: Request) => Response | Promise<Response>;

const routes = new Map<string, Handler>([
  ["POST /api/v1/auth/signup", signup],
  ["POST /api/v1/auth/login", login],
  ["POST /api/v1/auth/logout", logout],
  ["POST /api/v1/auth/password/update", updatePassword],
  ["POST /api/v1/auth/password/verify", verifyPassword],
  ["GET /.well_known/jwks.json", getJwks],
  ["GET /healthz", health],
]);

async function handle(req: Request): Promise<Response> {
  const { pathname } = new URL(req.url);
  const handler = routes.get(`${req.method} ${pathname}`);
  if (!handler) {
    return reply(404, { code: "NOT_FOUND", message: "Route not found." });
  }
  try {
    return await handler(req);
  } catch (error) {
    if (error instanceof HttpError) {
      return reply(error.status, error.body);
    }
    if (error instanceof ZodError) {
      return reply(400, { code: "VALIDATION_ERROR", message: error.message });
    }
    console.error(error);
    return reply(500, { code: "INTERNAL_ERROR", message: "Internal server error." });
  }
}

await migrate();

const server = Bun.serve({
  hostname: config.AUTH_SERVICE_HOST,
  port: config.AUTH_SERVICE_PORT,
  fetch: handle,
});

console.log(`auth-service listening on ${server.hostname}:${server.port}`);
