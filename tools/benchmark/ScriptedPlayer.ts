import {
  ASSAULT_RIFLE,
  Button,
  ClientMessageType,
  CombatEventKind,
  MAP01_GAMEPLAY,
  PROTOCOL_VERSION,
  SIM_HZ,
  ServerMessageType,
  decodeServerMessage,
  encodeClientMessage,
  wrapAngle,
  type Vec3,
} from "../../packages/shared/src/index.ts";
import { SHOOTING_PITCH } from "../../packages/client/src/benchmark/report.ts";
import { CourseRunner, turnToward } from "../../packages/client/src/benchmark/course.ts";
import { SnapshotReceiver } from "../../packages/client/src/net/SnapshotReceiver.ts";
import { wsSocket } from "../../tests/fixtures/wsSocket.ts";

const SEND_INTERVAL_MS = 1000 / 30;
/** Most commands sent at once after a stall; the server drops a longer burst anyway. */
const MAX_BURST = 4;
const TURN_PER_COMMAND = 5 / SIM_HZ;
/** A magazine and its reload, in commands, and when in that the reload is pressed. */
const MAGAZINE_COMMANDS = Math.ceil(((ASSAULT_RIFLE.magazineSize * 60) / ASSAULT_RIFLE.fireRateRpm + ASSAULT_RIFLE.reloadSeconds + 0.2) * SIM_HZ);
const RELOAD_AT = Math.ceil(((ASSAULT_RIFLE.magazineSize * 60) / ASSAULT_RIFLE.fireRateRpm + 0.1) * SIM_HZ);

/**
 * Another player for the measured page to draw: a real connection that sprints
 * round the course. It decides nothing beyond where the course goes next, and
 * exists only to be load.
 */
export class ScriptedPlayer {
  private readonly socket;
  private readonly receiver = new SnapshotReceiver();
  private readonly reversed: boolean;
  private readonly mapId: string;
  private playerId: number | null = null;
  private course: CourseRunner | null = null;
  private position: Readonly<Vec3> | null = null;
  private yaw = 0;
  private sequence = 0;
  /** The first command that fires, or null while not to. */
  private firingSince: number | null = null;
  private holding = false;
  /** Shots the server told of, by who fired. */
  readonly shotsSeen = new Map<number, number>();
  private lastSendMs = 0;
  private owed = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(url: string, index: number, mapId: string = MAP01_GAMEPLAY.id) {
    this.mapId = mapId;
    this.reversed = index % 2 === 1;
    this.socket = wsSocket(url);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () =>
      this.socket.send(
        encodeClientMessage({ type: ClientMessageType.Hello, protocolVersion: PROTOCOL_VERSION, idToken: `runner${index}` }),
      );
    this.socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) this.receive(new Uint8Array(event.data));
    };
  }

  /** From `after` commands on, fires on the run, and reloads. */
  shoot(after: number): void {
    this.firingSince = this.sequence + after;
  }

  holdFire(): void {
    this.holding = true;
  }

  get id(): number | null {
    return this.playerId;
  }

  close(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.socket.close(1000);
  }

  private receive(bytes: Uint8Array): void {
    const decoded = decodeServerMessage(bytes);
    if (!decoded.ok) throw new Error(`undecodable server frame: ${decoded.detail}`);
    const { message } = decoded;
    if (message.type === ServerMessageType.Welcome) {
      this.playerId = message.playerId;
      this.lastSendMs = performance.now();
      this.timer = setInterval(() => this.send(), SEND_INTERVAL_MS);
    } else if (message.type === ServerMessageType.Snapshot && this.playerId !== null) {
      const state = this.receiver.receive(message)?.states.get(this.playerId);
      if (state !== undefined) this.position = state.position;
    } else if (message.type === ServerMessageType.Combat && message.event.kind === CombatEventKind.Shot) {
      const { shooterId } = message.event;
      this.shotsSeen.set(shooterId, (this.shotsSeen.get(shooterId) ?? 0) + 1);
    }
  }

  private send(): void {
    const now = performance.now();
    this.owed = Math.min(MAX_BURST, this.owed + ((now - this.lastSendMs) * SIM_HZ) / 1000);
    this.lastSendMs = now;
    const commands = [];
    for (; this.owed >= 1; this.owed -= 1) {
      let buttons = 0;
      if (this.position !== null) {
        this.course ??= new CourseRunner(this.position, this.reversed, this.mapId);
        this.yaw = wrapAngle(turnToward(this.yaw, this.course.steer(this.position.x, this.position.z), TURN_PER_COMMAND));
        buttons = Button.Forward | Button.Sprint;
      }
      this.sequence += 1;
      if (this.firingSince !== null && this.sequence >= this.firingSince && !this.holding) {
        buttons |= (this.sequence - this.firingSince) % MAGAZINE_COMMANDS === RELOAD_AT ? Button.Reload : Button.Fire;
      }
      commands.push({ sequence: this.sequence, buttons, yaw: this.yaw, pitch: this.firingSince === null ? 0 : SHOOTING_PITCH });
    }
    if (commands.length === 0) return;
    this.socket.send(encodeClientMessage({ type: ClientMessageType.Input, ackSnapshotTick: this.receiver.ackTick, commands }));
  }
}
