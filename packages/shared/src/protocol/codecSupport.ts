import { LIMITS, MAX_FRAME_BYTES, ReasonCode } from "./constants.ts";
import { ByteReader, ReadOverrunError, type ByteWriter } from "./cursor.ts";
import { decodeFailure, decodeSuccess, type DecodeResult } from "./messages.ts";
import { encodePitch, encodeYaw } from "./quantise.ts";

/**
 * What every part of the codec shares: frame limits, the encoder's refusals,
 * and the decoder's conversion of a read fault into a reason code.
 */

/** A frame the receiver would refuse at §6 step 2 is never produced. */
export function finishFrame(writer: ByteWriter): Uint8Array {
  if (writer.length > MAX_FRAME_BYTES) {
    throw new RangeError(`encoded frame of ${writer.length} bytes exceeds MAX_FRAME_BYTES (${MAX_FRAME_BYTES})`);
  }
  return writer.finish();
}

/** The mask claims a field, so its value must be present. */
export function required<T>(value: T | undefined, field: string, playerId: number): T {
  if (value === undefined) {
    throw new RangeError(`entity ${playerId}: fieldMask sets ${field} but no value was given`);
  }
  return value;
}

/**
 * Angles are checked before quantising: `encodeYaw(NaN)` would otherwise come
 * out as a valid-looking `0`, hiding a broken simulation value.
 */
export function quantisedYaw(yaw: number): number {
  if (!Number.isFinite(yaw)) throw new RangeError(`yaw is not finite: ${yaw}`);
  return encodeYaw(yaw);
}

export function quantisedPitch(pitch: number): number {
  if (!Number.isFinite(pitch)) throw new RangeError(`pitch is not finite: ${pitch}`);
  return encodePitch(pitch);
}

/** A player id the wire allows: `1`–`65534` (§5.1). */
export function isPlayerId(value: number): boolean {
  return value >= LIMITS.playerIdMin && value <= LIMITS.playerIdMax;
}

/** A read overrun is a truncated frame; anything else is a genuine fault. */
export function failFromThrow(error: unknown): DecodeResult<never> {
  if (error instanceof ReadOverrunError) {
    return decodeFailure(ReasonCode.BadLength, `truncated frame: ${error.message}`);
  }
  if (error instanceof TypeError) {
    // `TextDecoder` with `fatal: true` throws this on invalid UTF-8.
    return decodeFailure(ReasonCode.InvalidField, "invalid UTF-8 in a string field");
  }
  return decodeFailure(ReasonCode.InternalError, error instanceof Error ? error.message : "decode failed");
}

export function decodeFixed<T>(
  bytes: Uint8Array,
  size: number,
  read: (reader: ByteReader) => T,
): DecodeResult<T> {
  if (bytes.byteLength !== size) {
    return decodeFailure(ReasonCode.BadLength, `expected ${size} bytes, got ${bytes.byteLength}`);
  }
  return decodeSuccess(read(new ByteReader(bytes)));
}

/**
 * Like {@link decodeFixed}, for a message whose fields have domains: `read`
 * reports the first violation it finds as a failure.
 */
export function decodeFixedChecked<T>(
  bytes: Uint8Array,
  size: number,
  read: (reader: ByteReader) => DecodeResult<T>,
): DecodeResult<T> {
  if (bytes.byteLength !== size) {
    return decodeFailure(ReasonCode.BadLength, `expected ${size} bytes, got ${bytes.byteLength}`);
  }
  return read(new ByteReader(bytes));
}
