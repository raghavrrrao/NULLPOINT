import {
  COMBAT_FLAG_RESERVED_MASK,
  COMBAT_MESSAGE_BYTES,
  COMBAT_HEADSHOT,
  COMBAT_KILLED,
  ClientMessageType,
  CombatEventKind,
  FIXED_SIZES,
  LIMITS,
  ReasonCode,
  ServerMessageType,
} from "./constants.ts";
import { decodeFixedChecked, isPlayerId, quantisedYaw } from "./codecSupport.ts";
import type { ByteReader, ByteWriter } from "./cursor.ts";
import {
  decodeFailure,
  decodeSuccess,
  type ClientMessage,
  type CombatEvent,
  type CombatMessage,
  type DecodeResult,
  type ServerMessage,
  type ShotReportMessage,
} from "./messages.ts";
import { decodeYaw } from "./quantise.ts";
import type { Vec3 } from "../math/index.ts";

/**
 * The combat messages: `C_SHOT` (§4.5) and `S_COMBAT` (§5.7).
 *
 * Neither carries anything a receiver must take on trust. A shot report is the
 * client's account of its camera, checked and bounded by the server; a combat
 * event is the server's decision, checked here only so a broken server cannot
 * crash a client.
 */

// ------------------------------------------------------------------ C_SHOT --

/** Metres to the wire's millimetres. The caller has kept the offset inside its reach. */
function millimetres(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`camera offset is not finite: ${value}`);
  return Math.round(value * 1000);
}

export function writeShotReport(writer: ByteWriter, message: ShotReportMessage): void {
  writer.u8(ClientMessageType.Shot);
  writer.u32(message.sequence);
  writer.u8(message.shotIndex);
  writer.u32(message.viewTimeMs);
  writer.i16(millimetres(message.cameraOffset.x));
  writer.i16(millimetres(message.cameraOffset.y));
  writer.i16(millimetres(message.cameraOffset.z));
}

export function decodeShotReport(bytes: Uint8Array): DecodeResult<ClientMessage> {
  return decodeFixedChecked(bytes, FIXED_SIZES.shot, (reader) => {
    reader.u8();
    const sequence = reader.u32();
    const shotIndex = reader.u8();
    const viewTimeMs = reader.u32();
    const x = reader.i16();
    const y = reader.i16();
    const z = reader.i16();
    if (shotIndex > LIMITS.shotIndexMax) {
      return decodeFailure(ReasonCode.InvalidField, `shotIndex ${shotIndex} outside 0–${LIMITS.shotIndexMax}`);
    }
    // Squared, in integers: no rounding can let a long offset through.
    if (x * x + y * y + z * z > LIMITS.cameraOffsetMaxMm * LIMITS.cameraOffsetMaxMm) {
      return decodeFailure(ReasonCode.InvalidField, `cameraOffset longer than ${LIMITS.cameraOffsetMaxMm} mm`);
    }
    return decodeSuccess({
      type: ClientMessageType.Shot,
      sequence,
      shotIndex,
      viewTimeMs,
      cameraOffset: { x: x / 1000, y: y / 1000, z: z / 1000 },
    });
  });
}

// ---------------------------------------------------------------- S_COMBAT --

function writeVec3(writer: ByteWriter, value: Readonly<Vec3>): void {
  writer.f32(value.x);
  writer.f32(value.y);
  writer.f32(value.z);
}

function readVec3(reader: ByteReader): Vec3 {
  return { x: reader.f32(), y: reader.f32(), z: reader.f32() };
}

export function writeCombat(writer: ByteWriter, message: CombatMessage): void {
  const event = message.event;
  writer.u8(ServerMessageType.Combat);
  writer.u8(event.kind);
  switch (event.kind) {
    case CombatEventKind.Shot:
      writer.u16(event.shooterId);
      writer.u32(event.serverTimeMs);
      writeVec3(writer, event.end);
      writer.u8(event.outcome);
      return;
    case CombatEventKind.Hit:
      writer.u16(event.victimId);
      writer.u16(event.damage);
      writer.u8(event.zone);
      writer.u8(event.killed ? COMBAT_KILLED : 0);
      writeVec3(writer, event.point);
      return;
    case CombatEventKind.Damaged:
      writer.u16(event.attackerId);
      writer.u16(event.damage);
      writer.u8(event.zone);
      writer.u16(event.health);
      writeVec3(writer, event.attackerPosition);
      return;
    case CombatEventKind.Death:
      writer.u16(event.victimId);
      writer.u16(event.killerId);
      writer.u8(event.headshot ? COMBAT_HEADSHOT : 0);
      writer.u16(event.respawnMs);
      writer.u16(quantisedYaw(event.shotYaw));
      return;
    case CombatEventKind.Respawn:
      writer.u16(event.playerId);
      writeVec3(writer, event.position);
      writer.u16(quantisedYaw(event.yaw));
      return;
  }
}

const KINDS: ReadonlySet<number> = new Set(Object.values(CombatEventKind));

function invalid(detail: string): DecodeResult<never> {
  return decodeFailure(ReasonCode.InvalidField, detail);
}

function checkId(id: number, field: string): DecodeResult<true> {
  return isPlayerId(id) ? decodeSuccess(true) : invalid(`S_COMBAT ${field} ${id} outside 1–65534`);
}

function checkZone(zone: number): DecodeResult<true> {
  return zone === 1 || zone === 2 ? decodeSuccess(true) : invalid(`S_COMBAT zone ${zone} outside 1–2`);
}

function checkFlags(flags: number): DecodeResult<true> {
  return (flags & COMBAT_FLAG_RESERVED_MASK) === 0
    ? decodeSuccess(true)
    : invalid(`S_COMBAT flags 0x${flags.toString(16)} set reserved bits`);
}

/** A point an effect will be drawn at: a NaN would reach the renderer. */
function checkPoint({ x, y, z }: Readonly<Vec3>): DecodeResult<true> {
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
    ? decodeSuccess(true)
    : invalid(`S_COMBAT point (${x}, ${y}, ${z}) is not finite`);
}

function readEvent(kind: number, reader: ByteReader): DecodeResult<CombatEvent> {
  switch (kind) {
    case CombatEventKind.Shot: {
      const shooterId = reader.u16();
      const serverTimeMs = reader.u32();
      const end = readVec3(reader);
      const outcome = reader.u8();
      const id = checkId(shooterId, "shooterId");
      if (!id.ok) return id;
      if (outcome > 2) return invalid(`S_COMBAT outcome ${outcome} outside 0–2`);
      return decodeSuccess({ kind: CombatEventKind.Shot, shooterId, serverTimeMs, end, outcome });
    }
    case CombatEventKind.Hit: {
      const victimId = reader.u16();
      const damage = reader.u16();
      const zone = reader.u8();
      const flags = reader.u8();
      const point = readVec3(reader);
      for (const check of [checkId(victimId, "victimId"), checkZone(zone), checkFlags(flags), checkPoint(point)]) {
        if (!check.ok) return check;
      }
      return decodeSuccess({
        kind: CombatEventKind.Hit,
        victimId,
        damage,
        zone,
        killed: (flags & COMBAT_KILLED) !== 0,
        point,
      });
    }
    case CombatEventKind.Damaged: {
      const attackerId = reader.u16();
      const damage = reader.u16();
      const zone = reader.u8();
      const health = reader.u16();
      const attackerPosition = readVec3(reader);
      for (const check of [checkId(attackerId, "attackerId"), checkZone(zone)]) {
        if (!check.ok) return check;
      }
      if (health > LIMITS.healthMax) return invalid(`S_COMBAT health ${health} over ${LIMITS.healthMax}`);
      return decodeSuccess({ kind: CombatEventKind.Damaged, attackerId, damage, zone, health, attackerPosition });
    }
    case CombatEventKind.Death: {
      const victimId = reader.u16();
      const killerId = reader.u16();
      const flags = reader.u8();
      const respawnMs = reader.u16();
      const shotYaw = decodeYaw(reader.u16());
      for (const check of [checkId(victimId, "victimId"), checkId(killerId, "killerId"), checkFlags(flags)]) {
        if (!check.ok) return check;
      }
      return decodeSuccess({
        kind: CombatEventKind.Death,
        victimId,
        killerId,
        headshot: (flags & COMBAT_HEADSHOT) !== 0,
        respawnMs,
        shotYaw,
      });
    }
    case CombatEventKind.Respawn: {
      const playerId = reader.u16();
      const position = readVec3(reader);
      const yaw = decodeYaw(reader.u16());
      const id = checkId(playerId, "playerId");
      if (!id.ok) return id;
      return decodeSuccess({ kind: CombatEventKind.Respawn, playerId, position, yaw });
    }
    default:
      return invalid(`S_COMBAT kind ${kind} outside 1–5`);
  }
}

export function decodeCombat(bytes: Uint8Array): DecodeResult<ServerMessage> {
  // The kind decides the length, so it is read — and judged — first.
  if (bytes.byteLength < 2) return decodeFailure(ReasonCode.BadLength, "S_COMBAT needs a kind");
  const kind = bytes[1] ?? 0;
  if (!KINDS.has(kind)) return invalid(`S_COMBAT kind ${kind} outside 1–5`);
  return decodeFixedChecked(bytes, COMBAT_MESSAGE_BYTES[kind as CombatEventKind], (reader) => {
    reader.u8();
    reader.u8();
    const event = readEvent(kind, reader);
    if (!event.ok) return event;
    return decodeSuccess({ type: ServerMessageType.Combat, event: event.message });
  });
}
