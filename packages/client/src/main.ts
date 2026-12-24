import { LogLevel, createLogger, setLogLevel } from "@nullpoint/shared";

import { Game } from "./core/Game.ts";
import { resolveMap } from "./map/index.ts";
import { browserSocket, browserTimers, parseServerUrl } from "./net/browserSocket.ts";
import { NetworkSession } from "./net/NetworkSession.ts";
import { storedResumeToken } from "./net/resumeTokenStore.ts";

const log = createLogger("boot");

setLogLevel(import.meta.env.DEV ? LogLevel.Debug : LogLevel.Warn);

function requireElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`missing required element #${id}`);
  return element;
}

function requireChild(parent: HTMLElement, selector: string): HTMLElement {
  const element = parent.querySelector(selector);
  if (!(element instanceof HTMLElement)) throw new Error(`missing required element #${parent.id} ${selector}`);
  return element;
}

function showFatal(message: string, error: unknown): void {
  const panel = document.getElementById("fatal");
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (panel !== null) {
    panel.hidden = false;
    panel.textContent = `NULLPOINT failed to start\n\n${message}\n\n${detail}`;
  }
  log.error(message, error);
}

async function bootstrap(): Promise<void> {
  const container = requireElement("app");
  const hud = requireElement("debug-hud");
  const lockOverlay = requireElement("lock-overlay");
  const crosshair = requireElement("crosshair");
  const hitMarker = requireElement("hit-marker");
  const ammo = requireElement("ammo");
  const netgraph = requireElement("netgraph");
  const netStatus = requireElement("net-status");
  const lookSettings = requireElement("look-settings");
  const healthRoot = requireElement("health");
  const deathRoot = requireElement("death-overlay");
  const health = {
    root: healthRoot,
    fill: requireChild(healthRoot, ".fill"),
    ghost: requireChild(healthRoot, ".ghost"),
    value: requireChild(healthRoot, ".value"),
  };
  const damage = { arcs: requireElement("damage-arcs"), vignette: requireElement("damage-vignette") };
  const death = {
    root: deathRoot,
    killer: requireChild(deathRoot, ".killer"),
    countdown: requireChild(deathRoot, ".countdown"),
  };

  const params = new URLSearchParams(window.location.search);
  // `?map=` selects a map. Unknown ids fall back to the default rather than
  // failing to start; the regression suites use it to load the training arena.
  const map = resolveMap(params.get("map"));
  const session = sessionIfAsked(params, map.id);
  // Statically false in every other build, which then drops the module.
  const benchmark =
    import.meta.env.MODE === "benchmark" ? (await import("./benchmark/index.ts")).prepareBenchmark(params) : null;
  const game = await Game.create(
    { container, hud, lockOverlay, crosshair, hitMarker, ammo, netgraph, netStatus, lookSettings, health, damage, death },
    map,
    session,
  );
  game.start();
  if (session !== null) {
    // Only once the first frame is drawn: building the game and compiling its
    // shaders can hold the page for seconds on a slow machine, and a connected
    // client that falls silent is disconnected (`NETWORK_PROTOCOL.md` §3). The
    // banner shows how it goes.
    afterFirstFrame(() => session.start().catch((error: unknown) => log.warn("not joined", error)));
  }

  benchmark?.run(game).catch((error: unknown) => showFatal("The benchmark stopped.", error));

  if (import.meta.env.DEV) {
    // Development-only automation surface. `import.meta.env.DEV` is statically
    // false in a production build, so this block is dropped entirely
    // (`ARCHITECTURE.md` §10: test hooks are stripped from production builds).
    Object.defineProperty(window, "__NULLPOINT__", {
      value: {
        ready: true,
        inspect: () => game.inspect(),
        applyMouseDelta: (dx: number, dy: number) => game.applyMouseDelta(dx, dy),
        teleport: (x: number, y: number, z: number) => game.teleport(x, y, z),
        hideOverlay: () => game.hideOverlay(),
        resetTargets: () => game.resetTargets(),
        healPlayer: () => game.healPlayer(),
        damagePlayer: (amount: number) => game.damagePlayer(amount),
        bodyLandmarks: () => game.bodyLandmarks(),
        dispose: () => game.dispose(),
      },
      configurable: true,
    });
  }
}

/**
 * Runs once the frame already requested has been drawn: a callback queued after
 * the loop's runs after the loop's render. A page that draws nothing — a
 * background tab — gets it after a second instead.
 */
function afterFirstFrame(run: () => void): void {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    run();
  };
  window.requestAnimationFrame(once);
  window.setTimeout(once, 1000);
}

/**
 * `?server=ws://localhost:8080` joins a server; without it the game runs the
 * single-player sandbox, unchanged. `?name=` is the development token, which
 * the server also takes as the display name.
 *
 * The session is created, not started: the client plays the map it has built,
 * and a server running another one is refused at its welcome.
 */
function sessionIfAsked(params: URLSearchParams, mapId: string): NetworkSession | null {
  const server = params.get("server");
  if (server === null) return null;
  const url = parseServerUrl(server).toString();
  return new NetworkSession({
    url,
    token: params.get("name") ?? "player",
    createSocket: browserSocket,
    timers: browserTimers,
    now: () => performance.now(),
    mapId,
    resumeStore: storedResumeToken(tabStorage(), url),
  });
}

/** This tab's `sessionStorage`, or nothing where even reading the property throws (a blocked origin). */
function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

bootstrap().catch((error: unknown) => {
  showFatal("An error occurred during startup.", error);
});

// A WebGL or WASM failure inside the frame loop would otherwise be invisible
// except in the console; surface it the same way as a startup failure.
window.addEventListener("error", (event) => {
  log.error("uncaught error", event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  log.error("unhandled rejection", event.reason);
});
