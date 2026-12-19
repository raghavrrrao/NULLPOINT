import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_ALLOWED_ORIGINS,
  isLoopbackHost,
  loadConfig,
} from "../../packages/server/src/config/index.ts";

/**
 * The server's safe defaults (`PROJECT.md` Q13: local only).
 *
 * `loadConfig` takes the environment and arguments as parameters, so these
 * rules are checked without touching the real process environment.
 */

describe("server configuration defaults", () => {
  it("binds loopback, port 8080, dev auth off, local dev origins only", () => {
    const config = loadConfig({}, []);
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.port, 8080);
    assert.equal(config.devAuth, false);
    assert.deepEqual(config.allowedOrigins, DEFAULT_ALLOWED_ORIGINS);
    assert.equal(config.mapId, "MAP01");
  });

  it("only ever defaults to origins on this machine", () => {
    for (const origin of DEFAULT_ALLOWED_ORIGINS) {
      assert.ok(isLoopbackHost(new URL(origin).hostname), origin);
    }
  });
});

describe("development auth is opt-in", () => {
  it("turns on with --dev-auth or NULLPOINT_DEV_AUTH=1, and nothing else", () => {
    assert.equal(loadConfig({}, ["--dev-auth"]).devAuth, true);
    assert.equal(loadConfig({ NULLPOINT_DEV_AUTH: "1" }, []).devAuth, true);
    assert.equal(loadConfig({ NULLPOINT_DEV_AUTH: "0" }, []).devAuth, false);
    assert.equal(loadConfig({ NULLPOINT_DEV_AUTH: "" }, []).devAuth, false);
  });

  it("refuses an ambiguous value rather than guess", () => {
    for (const value of ["yes", "true", "on", "2"]) {
      assert.throws(() => loadConfig({ NULLPOINT_DEV_AUTH: value }, []), /must be 0 or 1/, value);
    }
  });

  it("refuses to start in production with it on, by either route", () => {
    assert.throws(() => loadConfig({ NODE_ENV: "production" }, ["--dev-auth"]), /production/);
    assert.throws(() => loadConfig({ NODE_ENV: "production", NULLPOINT_DEV_AUTH: "1" }, []), /production/);
    assert.equal(loadConfig({ NODE_ENV: "production" }, []).devAuth, false);
  });
});

describe("LAN exposure is explicit", () => {
  it("binds another interface only when NULLPOINT_HOST says so", () => {
    assert.equal(loadConfig({ NULLPOINT_HOST: "0.0.0.0" }, []).host, "0.0.0.0");
    assert.equal(loadConfig({ NULLPOINT_HOST: "  " }, []).host, "127.0.0.1");
  });

  it("recognises loopback names", () => {
    for (const host of ["127.0.0.1", "::1", "localhost", "LOCALHOST"]) assert.ok(isLoopbackHost(host), host);
    for (const host of ["0.0.0.0", "192.168.1.10", "::", "example.com"]) assert.ok(!isLoopbackHost(host), host);
  });
});

describe("allowed origins", () => {
  it("parses a comma-separated list", () => {
    const config = loadConfig({ NULLPOINT_ALLOWED_ORIGINS: "http://192.168.1.10:5173, https://play.example" }, []);
    assert.deepEqual(config.allowedOrigins, ["http://192.168.1.10:5173", "https://play.example"]);
  });

  it("refuses wildcards, paths and bare hosts", () => {
    for (const bad of ["*", "http://*.example", "http://localhost:5173/game", "localhost:5173", "ws://localhost:8080"]) {
      assert.throws(() => loadConfig({ NULLPOINT_ALLOWED_ORIGINS: bad }, []), /must look like/, bad);
    }
  });
});

describe("port", () => {
  it("refuses anything that is not a whole port number", () => {
    for (const bad of ["0", "65536", "80x", "-1", "8080.5"]) {
      assert.throws(() => loadConfig({ NULLPOINT_PORT: bad }, []), /not a valid port/, bad);
    }
    assert.equal(loadConfig({ NULLPOINT_PORT: "9000" }, []).port, 9000);
  });
});
