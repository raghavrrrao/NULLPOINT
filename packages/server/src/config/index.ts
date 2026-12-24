/**
 * Server runtime configuration.
 *
 * Read from the environment with explicit defaults, never from a committed
 * file: `CLAUDE.md` §11 keeps secrets and deployment specifics out of the
 * repository.
 *
 * **Every default is the safe one.** The server binds loopback only, admits
 * nobody until an auth mode is chosen, and accepts browser connections only
 * from the local development client. Reaching it from another machine, or
 * letting anything in without a verified identity, each take an explicit
 * setting (`PROJECT.md` Q13: local-only until Phase 10).
 */

function port(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535 || String(parsed) !== raw.trim()) {
    throw new Error(`${name}=${raw} is not a valid port`);
  }
  return parsed;
}

/** Hosts that only this machine can reach. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/**
 * Browser origins accepted when none are configured: the Vite dev server and
 * `vite preview` on their default ports, by both local names.
 */
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
];

export interface ServerConfig {
  readonly port: number;
  /** Interface to bind. Loopback by default; anything else is LAN exposure. */
  readonly host: string;
  /** Map the development room runs. */
  readonly mapId: string;
  /**
   * Development auth mode: accept any non-empty token.
   *
   * `NETWORK_PROTOCOL.md` §4.1: `idToken` exists on the wire from Phase 3, but
   * Firebase Admin verification does not land until Phase 7. Off unless asked
   * for, and refused outright in production.
   */
  readonly devAuth: boolean;
  /** Exact `Origin` values a browser may connect from (§5.4). */
  readonly allowedOrigins: readonly string[];
}

/**
 * Parses configuration from an environment and command line.
 *
 * Both are parameters rather than read from `process` so the rules can be
 * unit-tested without mutating the real environment.
 */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  argv: readonly string[] = process.argv.slice(2),
): ServerConfig {
  const production = env["NODE_ENV"] === "production";

  // Opt-in: the `--dev-auth` flag (used by `npm run dev:server`, so it works on
  // every shell) or `NULLPOINT_DEV_AUTH=1`. Anything else leaves it off.
  const devAuthEnv = env["NULLPOINT_DEV_AUTH"];
  if (devAuthEnv !== undefined && devAuthEnv !== "" && devAuthEnv !== "0" && devAuthEnv !== "1") {
    throw new Error(`NULLPOINT_DEV_AUTH=${devAuthEnv} must be 0 or 1`);
  }
  const devAuth = argv.includes("--dev-auth") || devAuthEnv === "1";
  if (production && devAuth) {
    throw new Error("development auth mode is not permitted in production");
  }

  const host = (env["NULLPOINT_HOST"] ?? "").trim() || "127.0.0.1";

  const originsRaw = env["NULLPOINT_ALLOWED_ORIGINS"];
  const allowedOrigins =
    originsRaw === undefined || originsRaw.trim() === ""
      ? DEFAULT_ALLOWED_ORIGINS
      : originsRaw.split(",").map((origin) => origin.trim()).filter((origin) => origin !== "");
  for (const origin of allowedOrigins) {
    // Exact scheme://host[:port] only. A wildcard, a path or a bare host would
    // either never match or match far more than intended.
    if (!/^https?:\/\/[^/\s*]+$/.test(origin)) {
      throw new Error(`NULLPOINT_ALLOWED_ORIGINS entry "${origin}" must look like http://host:port`);
    }
  }

  return {
    port: port(env["NULLPOINT_PORT"], 8080, "NULLPOINT_PORT"),
    host,
    mapId: env["NULLPOINT_MAP"] ?? "MAP01",
    devAuth,
    allowedOrigins,
  };
}
