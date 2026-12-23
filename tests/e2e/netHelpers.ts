import type { Browser, BrowserContext, Page } from "@playwright/test";

import { MAP01_GAMEPLAY, type GameplayMap } from "../../packages/shared/src/index.ts";
import { NetworkSession } from "../../packages/client/src/net/NetworkSession.ts";
import { GameServer } from "../../packages/server/src/net/gameServer.ts";
import { ServerWorld, initPhysics } from "../../packages/server/src/sim/world.ts";
import { nodeTimers } from "../fixtures/nodeTimers.ts";
import { wsSocket } from "../fixtures/wsSocket.ts";
import { ConsoleWatcher, frames, snapshot, type GameSnapshot } from "./helpers.ts";

/** What `inspect().net` reports in networked play. */
export interface NetInspect {
  status: string;
  statusDetail: string;
  playerId: number;
  mapId: string;
  connections: number;
  /** Connections that took back this page's player rather than joining anew (`NETWORK_PROTOCOL.md` §3.1). */
  resumes: number;
  reconnectAttempts: number;
  nextAttemptInMs: number;
  rttMs: number;
  interpolationDelayMs: number;
  bytesInPerSecond: number;
  bytesOutPerSecond: number;
  snapshotsPerSecond: number;
  inputsPerSecond: number;
  snapshots: { received: number; full: number; deltas: number; missingBaseline: number; incomplete: number; stale: number };
  ackTick: number;
  latestSequence: number;
  players: Array<{ id: number; name: string; local: boolean }>;
  spawned: boolean;
  prediction: {
    confirmed: number;
    corrected: number;
    resets: number;
    replayed: number;
    lastError: number;
    worstError: number;
    pending: number;
  };
  correctionOffset: number;
  playback: { interpolate: number; extrapolate: number; hold: number };
  netgraphVisible: boolean;
  netgraphText: string;
  bannerText: string;
  remotes: Array<{
    id: number;
    name: string;
    visible: boolean;
    position: { x: number; y: number; z: number };
    /** The body's facing as drawn, radians. */
    yaw: number;
    mode: string;
    movementState: string;
    hasModel: boolean;
    clip: string;
    /** Upper arms' angles from straight down, degrees: ~90 in a T-pose. */
    arms: { left: number; right: number } | null;
    health: number;
    dead: boolean;
    /** 0 standing to 1 lying, as drawn. */
    fall: number;
    aiming: boolean;
    reloading: boolean;
    hasRifle: boolean;
    /** That player's shots this page has drawn. */
    shotsShown: number;
  }>;
  /** `NetworkCombat.inspect()` (Phase 5). */
  combat: CombatInspect;
}

export interface CombatInspect {
  dead: boolean;
  health: number;
  weapon: { magazine: number; reserve: number; state: string; shotsFired: number };
  weaponPrediction: { confirmed: number; corrected: number; replayed: number };
  hits: number;
  kills: number;
  headshots: number;
  damageDealt: number;
  damaged: number;
  damageTaken: number;
  deaths: number;
  respawns: number;
  remoteShots: number;
  staleShots: number;
  hitMarkers: number;
  killMarkers: number;
  headshotMarkers: number;
  damageArcs: number;
  /** Newest damage arc, radians: 0 ahead, π/2 to the right. */
  damageAngle: number;
  deathVisible: boolean;
  deathText: string;
  /** Splashes drawn so far, by what they were for. */
  blood: { hits: number; kills: number };
  bloodInAir: number;
  pendingRemoteShots: number;
  lastHit: { victimId: number; damage: number; zone: number; killed: boolean } | null;
  lastDamaged: { attackerId: number; damage: number; health: number } | null;
  lastDeath: { victimId: number; killerId: number; headshot: boolean; respawnMs: number } | null;
}

type NetSnapshot = GameSnapshot & { net: NetInspect | null };

/** A game snapshot taken in networked play: `net` is always present. */
export interface NetResult {
  readonly state: GameSnapshot;
  readonly net: NetInspect;
}

/**
 * The real game server, in the test process, on a free loopback port.
 *
 * Real time, as the browsers are. The deterministic, clock-injected coverage
 * of the same code lives in `tests/integration/netclient.test.ts`; this suite
 * is about real browsers.
 */
export class LocalServer {
  private readonly world: ServerWorld;
  readonly server: GameServer;
  readonly port: number;

  private constructor(world: ServerWorld, server: GameServer, port: number) {
    this.world = world;
    this.server = server;
    this.port = port;
  }

  static async start(port = 0, map: GameplayMap = MAP01_GAMEPLAY): Promise<LocalServer> {
    await initPhysics();
    const world = new ServerWorld(map);
    const server = new GameServer(world, { port, devAuth: true });
    const bound = await server.ready();
    server.start();
    return new LocalServer(world, server, bound);
  }

  get url(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  get players(): number {
    return this.server.diagnostics.players;
  }

  /** Players whose connection ended without a goodbye, held for resumption. */
  get suspended(): number {
    return this.server.diagnostics.suspended;
  }

  /**
   * Times the room departed from a client's commands — an idle run, a queue
   * overflow or an input gap (`RoomDiagnostics`) — summed over every player.
   */
  get departures(): number {
    const room = this.server.diagnostics;
    return room.idleRuns + room.queueOverflows + room.inputGaps;
  }

  async stop(): Promise<void> {
    await this.server.stop();
    this.world.dispose();
  }
}

export interface JoinedPage {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly console: ConsoleWatcher;
}

/**
 * Opens a page in its own browser context — a separate player.
 *
 * Small, because these tests read positions and diagnostics, never pixels, and
 * a software renderer's frame grows with them: two pages at 960 × 540 drew a
 * frame in a median 250 ms on a loaded machine, at 480 × 270 in 117 ms.
 */
export async function openPage(browser: Browser, name: string, serverUrl: string, map?: string): Promise<JoinedPage> {
  const context = await browser.newContext({ viewport: { width: 480, height: 270 } });
  const page = await context.newPage();
  const console = new ConsoleWatcher(page);
  const mapParam = map === undefined ? "" : `&map=${encodeURIComponent(map)}`;
  await page.goto(`/?server=${encodeURIComponent(serverUrl)}&name=${encodeURIComponent(name)}${mapParam}`);
  return { context, page, console };
}

/**
 * Waits until the page's game is built and running. A networked page connects
 * only after that, so nothing about its connection — the banner included — can
 * be seen before. The ceiling is `joinGame`'s.
 */
export async function untilRunning(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as { __NULLPOINT__?: { ready?: boolean } }).__NULLPOINT__?.ready === true,
    undefined,
    { timeout: 60_000 },
  );
}

/**
 * Opens a page and waits until the server has placed its player.
 *
 * The ceiling allows for a whole join on a software renderer under load —
 * loading, building the map, and a retry if a stall outlasted the handshake —
 * which has taken over 40 s. It is a ceiling, not a duration the test assumes.
 */
export async function joinGame(browser: Browser, name: string, serverUrl: string, map?: string): Promise<JoinedPage> {
  const joined = await openPage(browser, name, serverUrl, map);
  await joined.page.waitForFunction(
    () =>
      (window as unknown as { __NULLPOINT__?: { inspect(): { net: { spawned: boolean } | null } } }).__NULLPOINT__?.inspect()
        .net?.spawned === true,
    undefined,
    { timeout: 60_000 },
  );
  await joined.page.evaluate(() => {
    (window as unknown as { __NULLPOINT__: { hideOverlay(): void } }).__NULLPOINT__.hideOverlay();
  });
  return joined;
}

export async function netState(page: Page): Promise<NetResult> {
  const state = (await snapshot(page)) as NetSnapshot;
  if (state.net === null) throw new Error("the page is not in networked play");
  return { state, net: state.net };
}

/**
 * Polls until `predicate` holds, a few frames at a time; fails with the last
 * state if it never does. Waits on the condition, not on a duration.
 */
export async function untilNet(
  page: Page,
  description: string,
  predicate: (state: GameSnapshot, net: NetInspect) => boolean,
  attempts = 300,
): Promise<NetResult> {
  let last: NetResult | null = null;
  for (let i = 0; i < attempts; i++) {
    last = await netState(page);
    if (predicate(last.state, last.net)) return last;
    await frames(page, 2);
  }
  throw new Error(`timed out waiting for: ${description}\nlast net state: ${JSON.stringify(last?.net ?? null)}`);
}

export type RemoteView = NetInspect["remotes"][number];

export function remoteNamed(net: NetInspect, name: string): RemoteView | undefined {
  return net.remotes.find((remote) => remote.name === name);
}

export function requireRemote(net: NetInspect, name: string): RemoteView {
  const remote = remoteNamed(net, name);
  if (remote === undefined) throw new Error(`no remote player named ${name}: ${JSON.stringify(net.remotes)}`);
  return remote;
}

export function horizontalDistance(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * A headless player: the client's own network session in Node, joined and
 * idle. Used to fill the room without opening eight browsers.
 */
export class HeadlessPlayer {
  readonly session: NetworkSession;
  private readonly pumpTimer: NodeJS.Timeout;

  private constructor(session: NetworkSession) {
    this.session = session;
    // Nothing listens; draining keeps the event queue from growing.
    this.pumpTimer = setInterval(() => session.pump(), 100);
  }

  static async join(name: string, serverUrl: string): Promise<HeadlessPlayer> {
    const session = new NetworkSession({
      url: serverUrl,
      token: name,
      createSocket: wsSocket,
      timers: nodeTimers(),
      now: () => performance.now(),
    });
    await session.start();
    return new HeadlessPlayer(session);
  }

  leave(): void {
    clearInterval(this.pumpTimer);
    this.session.stop();
  }
}
