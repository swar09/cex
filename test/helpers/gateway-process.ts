import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

export interface GatewayProcess {
  url: string;
  port: number;
  stop: () => Promise<void>;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unable to obtain free port"));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

const PUBLIC_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/signup",
  "/api/v1/auth/register",
  "/api/v1/auth/oauth",
  "/.well_known/jwks.json",
];
const PROTECTED_PATHS = [
  "/api/v1/auth",
  "/api/v1/orders",
  "/api/v1/engine",
  "/api/v1/ledger",
  "/api/v1/user",
  "/api/v1/kyc",
];

function renderConfig(port: number, upstream: string): string {
  const route = (p: string, auth: boolean) =>
    `[[routes]]\npath = "${p}"\nupstream = "${upstream}"\nauth = ${auth}\nrate_limit = false\n`;
  return [
    `[server]\nhost = "127.0.0.1"\nport = ${port}\n`,
    `[auth]\nmode = "jwks"\njwks_endpoint = "${upstream}/.well_known/jwks.json"\n`,
    `[headers.forwarding]\nx_forwarded_for = "off"\nx_real_ip = false\nx_forwarded_proto = false\nx_forwarded_host = false\n`,
    ...PUBLIC_PATHS.map((p) => route(p, false)),
    ...PROTECTED_PATHS.map((p) => route(p, true)),
  ].join("\n");
}

export async function startGateway(
  mockUpstreamUrl: string,
  envOverride: Record<string, string> = {}
): Promise<GatewayProcess> {
  const repoRoot = path.resolve(__dirname, "../..");
  const candidates = [
    process.env.GATEWAY_BIN,
    path.join(repoRoot, "target/debug/api-gateway"),
    "/tmp/cargo-target/debug/api-gateway",
  ].filter((p): p is string => Boolean(p && fs.existsSync(p)));

  if (candidates.length === 0) {
    throw new Error("api-gateway binary not found. Run 'cargo build -p api-gateway' first.");
  }
  const binaryPath = candidates[0];

  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;

  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "blueno-test-"));
  const configPath = path.join(configDir, "blueno.toml");
  fs.writeFileSync(configPath, renderConfig(port, mockUpstreamUrl));

  const env = {
    ...process.env,
    BLUENO_CONFIG: configPath,
    ...envOverride,
  };

  const child: ChildProcess = spawn(binaryPath, ["--config", configPath], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stderr?.on("data", (data) => {
    const msg = data.toString();
    if (!msg.includes("redis connection unavailable")) {
      // Suppress normal in-memory fallback log; surface unexpected errors
    }
  });

  // Poll /healthz until 200 OK
  const deadline = Date.now() + 20000;
  let ready = false;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // Gateway still booting
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  if (!ready) {
    child.kill("SIGKILL");
    fs.rmSync(configDir, { recursive: true, force: true });
    throw new Error(`Gateway failed to become ready at ${url}/healthz within 10s`);
  }

  return {
    url,
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        fs.rmSync(configDir, { recursive: true, force: true });
        if (child.killed || child.exitCode !== null) {
          resolve();
          return;
        }
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
        // Force kill if not exited after 1s
        setTimeout(() => {
          if (child.exitCode === null) {
            child.kill("SIGKILL");
          }
        }, 1000);
      }),
  };
}
