import {
  ENTITY_FIELD_RESERVED_MASK,
  EntityField,
  LIMITS,
  ReasonCode,
  SNAPSHOT_FLAG_RESERVED_MASK,
  STATE_FLAG_RESERVED_MASK,
  ServerMessageType,
  WeaponStateCode,
} from "./constants.ts";
import { quantisedPitch, quantisedYaw, required } from "./codecSupport.ts";
import { ByteReader, type ByteWriter } from "./cursor.ts";
import {
  decodeFailure,
  decodeSuccess,
  type DecodeResult,
  type EntityState,
  type SelfState,
  type ServerMessage,
  type SnapshotMessage,
} from "./messages.ts";
import { decodePitch, decodeYaw } from "./quantise.ts";

/**
 * `S_SNAPSHOT` (§5.3): the header, the recipient's `self` block (v4), and the
 * entity list, each entity's fields in ascending bit order.
 */

const WEAPON_STATE_CODES: ReadonlySet<number> = new Set(Object.values(WeaponStateCode));

function writeSelf(writer: ByteWriter, self: Readonly<SelfState>): void {
  if (!Number.isFinite(self.cooldown) || !Number.isFinite(self.reloadRemaining)) {
    throw new RangeError(`self block clocks are not finite: ${self.cooldown}, ${self.reloadRemaining}`);
  }
  writer.u8(self.magazine);
  writer.u16(self.reserve);
  writer.u8(self.weaponState);
  writer.f32(self.cooldown);
  writer.f32(self.reloadRemaining);
  writer.u32(self.shotCounter);
  writer.u16(self.respawnMs);
}

export function writeSnapshot(writer: ByteWriter, message: SnapshotMessage): void {
  writer.u8(ServerMessageType.Snapshot);
  writer.u32(message.tick);
  writer.u32(message.serverTimeMs);
  writer.u32(message.ackInputSequence);
  writer.u8(message.flags);
  writer.u32(message.baselineTick);
  writeSelf(writer, message.self);
  writer.u8(message.entities.length);
  for (const entity of message.entities) {
    writer.u16(entity.playerId);
    writer.u16(entity.fieldMask);
    // Ascending bit order, and every field the mask claims. Skipping a
    // claimed field would shift every later byte of the frame.
    const id = entity.playerId;
    if ((entity.fieldMask & EntityField.Position) !== 0) {
      const position = required(entity.position, "position", id);
      writer.f32(position.x);
      writer.f32(position.y);
      writer.f32(position.z);
    }
    if ((entity.fieldMask & EntityField.Velocity) !== 0) {
      const velocity = required(entity.velocity, "velocity", id);
      writer.f32(velocity.x);
      writer.f32(velocity.y);
      writer.f32(velocity.z);
    }
    if ((entity.fieldMask & EntityField.Yaw) !== 0) {
      writer.u16(quantisedYaw(required(entity.yaw, "yaw", id)));
    }
    if ((entity.fieldMask & EntityField.Pitch) !== 0) {
      writer.i16(quantisedPitch(required(entity.pitch, "pitch", id)));
    }
    if ((entity.fieldMask & EntityField.StateFlags) !== 0) {
      writer.u8(required(entity.stateFlags, "stateFlags", id));
    }
    if ((entity.fieldMask & EntityField.Health) !== 0) {
      writer.u16(required(entity.health, "health", id));
    }
  }
}

function readSelf(reader: ByteReader): DecodeResult<SelfState> {
  const magazine = reader.u8();
  const reserve = reader.u16();
  const weaponState = reader.u8();
  const cooldown = reader.f32();
  const reloadRemaining = reader.f32();
  const shotCounter = reader.u32();
  const respawnMs = reader.u16();
  if (!WEAPON_STATE_CODES.has(weaponState)) {
    return decodeFailure(ReasonCode.InvalidField, `self.weaponState ${weaponState} outside 0–3`);
  }
  if (!Number.isFinite(cooldown) || !Number.isFinite(reloadRemaining)) {
    return decodeFailure(ReasonCode.InvalidField, "self block clock is not finite");
  }
  return decodeSuccess({
    magazine,
    reserve,
    weaponState: weaponState as WeaponStateCode,
    cooldown,
    reloadRemaining,
    shotCounter,
    respawnMs,
  });
}

export function decodeSnapshot(bytes: Uint8Array): DecodeResult<ServerMessage> {
  const reader = new ByteReader(bytes);
  reader.u8();
  const tick = reader.u32();
  const serverTimeMs = reader.u32();
  const ackInputSequence = reader.u32();
  const flags = reader.u8();
  const baselineTick = reader.u32();
  const self = readSelf(reader);
  if (!self.ok) return self;
  const entityCount = reader.u8();

  if ((flags & SNAPSHOT_FLAG_RESERVED_MASK) !== 0) {
    return decodeFailure(ReasonCode.InvalidField, `snapshot flags 0x${flags.toString(16)} sets a reserved bit`);
  }

  const entities: EntityState[] = [];
  for (let i = 0; i < entityCount; i++) {
    const playerId = reader.u16();
    const fieldMask = reader.u16();

    if ((fieldMask & ENTITY_FIELD_RESERVED_MASK) !== 0) {
      return decodeFailure(ReasonCode.InvalidField, `fieldMask 0x${fieldMask.toString(16)} sets a reserved bit`);
    }

    const entity: {
      playerId: number;
      fieldMask: number;
      position?: { x: number; y: number; z: number };
      velocity?: { x: number; y: number; z: number };
      yaw?: number;
      pitch?: number;
      stateFlags?: number;
      health?: number;
    } = { playerId, fieldMask };

    if ((fieldMask & EntityField.Position) !== 0) {
      entity.position = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
    }
    if ((fieldMask & EntityField.Velocity) !== 0) {
      entity.velocity = { x: reader.f32(), y: reader.f32(), z: reader.f32() };
    }
    if ((fieldMask & EntityField.Yaw) !== 0) entity.yaw = decodeYaw(reader.u16());
    if ((fieldMask & EntityField.Pitch) !== 0) entity.pitch = decodePitch(reader.i16());
    if ((fieldMask & EntityField.StateFlags) !== 0) {
      const stateFlags = reader.u8();
      if ((stateFlags & STATE_FLAG_RESERVED_MASK) !== 0) {
        return decodeFailure(
          ReasonCode.InvalidField,
          `stateFlags 0x${stateFlags.toString(16)} sets a reserved bit`,
        );
      }
      entity.stateFlags = stateFlags;
    }
    if ((fieldMask & EntityField.Health) !== 0) {
      const health = reader.u16();
      if (health > LIMITS.healthMax) {
        return decodeFailure(ReasonCode.InvalidField, `health ${health} over ${LIMITS.healthMax}`);
      }
      entity.health = health;
    }

    entities.push(entity);
  }

  if (reader.remaining !== 0) {
    return decodeFailure(ReasonCode.BadLength, `${reader.remaining} trailing bytes after S_SNAPSHOT`);
  }

  return decodeSuccess({
    type: ServerMessageType.Snapshot,
    tick,
    serverTimeMs,
    ackInputSequence,
    flags,
    baselineTick,
    self: self.message,
    entities,
  });
}
