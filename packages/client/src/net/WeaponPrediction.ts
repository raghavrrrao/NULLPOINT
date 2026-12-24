import {
  ASSAULT_RIFLE,
  PREDICTION_HISTORY,
  SIM_DT,
  adoptSelfWeapon,
  createWeaponRuntime,
  stepWeaponCommand,
  type InputCommand,
  type SelfState,
  type WeaponDefinition,
  type WeaponRuntime,
  type WeaponTickResult,
} from "@nullpoint/shared";

/**
 * The local player's weapon, predicted command by command
 * (`NETWORK_PROTOCOL.md` §4.2.2).
 *
 * The server steps every player's weapon once per command it applies, from the
 * command's buttons alone; this steps the same shared code once per command the
 * client sends, so the two agree on every shot, round and reload. Each snapshot
 * carries the server's weapon as of the acknowledged command — its self block —
 * and the weapon is put back to that and the commands since replayed, exactly
 * as movement is reconciled.
 *
 * Predicted shots are only ever drawn and reported. Whether one hit anything,
 * and what it did, is the server's to say.
 */

/** A shot the predicted weapon fired. */
export interface PredictedShot {
  readonly sequence: number;
  /** Which of the command's shots, 0 first: `shotIndex` on the wire. */
  readonly shotIndex: number;
  /** The weapon's shot count after this shot. Seeds its spread, as on the server. */
  readonly shotCounter: number;
  readonly aiming: boolean;
}

export interface WeaponPredictionStats {
  /** Snapshots whose weapon left the prediction as it was. */
  readonly confirmed: number;
  /** Snapshots that changed the predicted magazine, reserve, state or shot count. */
  readonly corrected: number;
  readonly replayed: number;
}

/** What a dead player's weapon does: nothing. */
const IDLE_RESULT: Readonly<WeaponTickResult> = {
  shotsFired: 0,
  reloadCompleted: false,
  reloadStarted: false,
  dryFired: false,
};

interface Sent {
  sequence: number;
  buttons: number;
  /**
   * The buttons of the command before it, which its presses are edges from.
   * Kept with it so that a replay needs nothing from the acknowledged command,
   * which a snapshot may name before the client sent anything, or name again.
   */
  previous: number;
}

export class WeaponPrediction {
  readonly runtime: WeaponRuntime;
  private readonly definition: WeaponDefinition;
  private readonly history: Sent[] = [];
  /** Buttons of the newest command, dead or alive: presses are edges from it. */
  private previousButtons = 0;
  private isDead = false;
  private acknowledged = 0;
  private counts = { confirmed: 0, corrected: 0, replayed: 0 };

  constructor(definition: WeaponDefinition = ASSAULT_RIFLE) {
    this.definition = definition;
    this.runtime = createWeaponRuntime(definition);
  }

  get stats(): WeaponPredictionStats {
    return { ...this.counts };
  }

  /** The server last said the player was dead: the weapon does not run. */
  get dead(): boolean {
    return this.isDead;
  }

  /**
   * Steps the weapon for a new command and appends what it fired to `out`.
   * Returns what the step did, for the sounds and effects that follow it.
   */
  predict(command: Readonly<InputCommand>, out: PredictedShot[]): Readonly<WeaponTickResult> {
    const previous = this.previousButtons;
    this.remember(command, previous);
    this.previousButtons = command.buttons;
    if (this.isDead) return IDLE_RESULT;
    const before = this.runtime.shotsFired;
    const result = stepWeaponCommand(this.runtime, command.buttons, previous, SIM_DT, this.definition);
    const fired = result.shotsFired;
    for (let index = 0; index < fired; index++) {
      out.push({
        sequence: command.sequence,
        shotIndex: index,
        shotCounter: before + index + 1,
        aiming: this.runtime.aiming,
      });
    }
    return result;
  }

  /**
   * Takes the server's weapon as of command `ack` and replays every command
   * since. Shots fired again in the replay were drawn and reported when they
   * were first predicted, and are not repeated.
   */
  reconcile(ack: number, self: Readonly<SelfState>): void {
    if (ack < this.acknowledged) return;
    this.acknowledged = ack;
    const magazine = this.runtime.magazine;
    const reserve = this.runtime.reserve;
    const state = this.runtime.state;
    const shotsFired = this.runtime.shotsFired;

    // What is left is every command the server had not applied: with nothing
    // left, the server's weapon is the present one.
    while (this.history.length > 0 && (this.history[0]?.sequence ?? 0) <= ack) this.history.shift();

    adoptSelfWeapon(this.runtime, self);
    this.isDead = self.respawnMs > 0;
    if (!this.isDead) {
      for (const entry of this.history) {
        stepWeaponCommand(this.runtime, entry.buttons, entry.previous, SIM_DT, this.definition);
      }
    }
    this.counts.replayed += this.history.length;

    const changed =
      this.runtime.magazine !== magazine ||
      this.runtime.reserve !== reserve ||
      this.runtime.state !== state ||
      this.runtime.shotsFired !== shotsFired;
    if (changed) this.counts.corrected += 1;
    else this.counts.confirmed += 1;
  }

  /** A new session: nothing sent before will be acknowledged, and the server's first command follows none. */
  reset(): void {
    this.history.length = 0;
    this.previousButtons = 0;
    this.acknowledged = 0;
    this.isDead = false;
  }

  private remember(command: Readonly<InputCommand>, previous: number): void {
    let entry: Sent | undefined;
    // Reuse the oldest entry rather than allocating one per tick.
    if (this.history.length >= PREDICTION_HISTORY) entry = this.history.shift();
    if (entry === undefined) entry = { sequence: 0, buttons: 0, previous: 0 };
    entry.sequence = command.sequence;
    entry.buttons = command.buttons;
    entry.previous = previous;
    this.history.push(entry);
  }
}
