import {
  ClientMessageType,
  INPUT_REDUNDANCY,
  LIMITS,
  createInputCommand,
  type InputCommand,
  type InputMessage,
} from "@nullpoint/shared";

/**
 * Numbers the local player's commands and packs them into `C_INPUT`.
 *
 * One command per fixed tick; one message per rendered frame that produced at
 * least one, so the message rate never exceeds the tick rate however the frame
 * rate varies. Each message repeats up to `INPUT_REDUNDANCY` already-sent
 * commands ahead of the new ones (§4.2): the server ignores what it has, and a
 * message that never arrives costs nothing as long as the next one does.
 */
export class CommandStream {
  private sequence = 0;
  private readonly recent: InputCommand[] = [];
  private unsent = 0;
  private dropped = 0;

  /** Sequence of the newest command created; 0 before the first. */
  get latestSequence(): number {
    return this.sequence;
  }

  /** Commands that were never sent because a backlog exceeded one message. */
  get droppedCommands(): number {
    return this.dropped;
  }

  /** Creates the next command. Yaw and pitch are quantised exactly as the wire will. */
  next(buttons: number, yaw: number, pitch: number): InputCommand {
    this.sequence += 1;
    const command = createInputCommand(this.sequence, buttons, yaw, pitch);
    this.recent.push(command);
    if (this.recent.length > LIMITS.commandCountMax) this.recent.shift();
    this.unsent += 1;
    return command;
  }

  /** The message to send now, or `null` if no command is new since the last. */
  flush(ackSnapshotTick: number): InputMessage | null {
    if (this.unsent === 0) return null;
    if (this.unsent > LIMITS.commandCountMax) {
      this.dropped += this.unsent - LIMITS.commandCountMax;
      this.unsent = LIMITS.commandCountMax;
    }
    const count = Math.min(LIMITS.commandCountMax, this.recent.length, this.unsent + INPUT_REDUNDANCY);
    this.unsent = 0;
    return {
      type: ClientMessageType.Input,
      ackSnapshotTick,
      commands: this.recent.slice(this.recent.length - count),
    };
  }

  /** A new connection starts its own sequence space. */
  reset(): void {
    this.sequence = 0;
    this.recent.length = 0;
    this.unsent = 0;
  }
}
