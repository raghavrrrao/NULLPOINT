import {
  ClientMessageType,
  FIXED_SIZES,
  HELLO_MIN_BYTES,
  INPUT_COMMAND_BYTES,
  INPUT_HEADER_BYTES,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  ReasonCode,
  RESERVED_CLIENT_IDS,
  VERSION_PREFIX_BYTES,
} from "./constants.ts";
import { ByteReader } from "./cursor.ts";
import { decodeFailure, decodeSuccess, type DecodeResult } from "./messages.ts";

/**
 * The cheap, header-only checks of `NETWORK_PROTOCOL.md` §6, split out of the
 * full decoder so a server can run them **in the documented order**.
 *
 * §6 interleaves per-connection state between the stateless checks: the
 * handshake gate (step 5) sits between the type check (step 4) and the length
 * check (step 6), and the rate limit (step 7) between length and field domains
 * (step 8). A single `decode` call cannot honour that order, because it does not
 * know the connection. These functions read only the header bytes and never
 * interpret a field, so running them first and the full decoder last gives
 * exactly the §6 sequence.
 *
 * `decodeClientMessage` still performs every one of these checks itself, so it
 * remains safe to call on its own.
 */

/** §6 steps 2–4. On success, the frame's client→server type id. */
export function preflightClientFrame(bytes: Uint8Array): DecodeResult<ClientMessageType> {
  if (bytes.byteLength > MAX_FRAME_BYTES) {
    return decodeFailure(ReasonCode.MessageTooLarge, `frame ${bytes.byteLength} > ${MAX_FRAME_BYTES}`);
  }
  const type = bytes[0];
  if (type === undefined) {
    return decodeFailure(ReasonCode.ProtocolError, "empty frame");
  }
  switch (type) {
    case ClientMessageType.Hello:
    case ClientMessageType.Input:
    case ClientMessageType.Ping:
    case ClientMessageType.Leave:
    case ClientMessageType.Shot:
      return decodeSuccess(type);
    default: {
      const note = RESERVED_CLIENT_IDS.includes(type) ? " (reserved for a later phase)" : "";
      return decodeFailure(ReasonCode.UnknownMessage, `unknown type 0x${type.toString(16)}${note}`);
    }
  }
}

/**
 * §6 step 6: the frame length matches what its type declares.
 *
 * Variable-size messages declare their size in the header — `C_HELLO` through
 * its string's `u16` length prefix, `C_INPUT` through `commandCount`. Whether
 * the declared count or string length is itself *in domain* is a field check
 * (step 8) and is left to the decoder.
 */
export function checkClientFrameLength(type: ClientMessageType, bytes: Uint8Array): DecodeResult<true> {
  const length = bytes.byteLength;
  let expected: number;

  switch (type) {
    case ClientMessageType.Hello: {
      // Only this version's layout is judged here. A hello declaring another
      // version is laid out differently, so its length means nothing to this
      // rule; it goes on to the decoder, which refuses it first thing with
      // REASON_VERSION_MISMATCH — what its client needs to hear (§6, step 6).
      if (length >= VERSION_PREFIX_BYTES) {
        const declared = new ByteReader(bytes.subarray(1, VERSION_PREFIX_BYTES)).u16();
        if (declared !== PROTOCOL_VERSION) return decodeSuccess(true);
      }
      if (length < HELLO_MIN_BYTES) {
        return decodeFailure(ReasonCode.BadLength, `C_HELLO needs ${HELLO_MIN_BYTES}+ bytes`);
      }
      // The token's u16 length prefix at offset 3, read through `ByteReader` so
      // byte order stays decided in one place (`cursor.ts`).
      expected = HELLO_MIN_BYTES + new ByteReader(bytes.subarray(3, 5)).u16();
      break;
    }
    case ClientMessageType.Input: {
      const count = bytes[5];
      if (length < INPUT_HEADER_BYTES || count === undefined) {
        return decodeFailure(ReasonCode.BadLength, "C_INPUT header truncated");
      }
      expected = INPUT_HEADER_BYTES + count * INPUT_COMMAND_BYTES;
      break;
    }
    case ClientMessageType.Ping:
      expected = FIXED_SIZES.ping;
      break;
    case ClientMessageType.Leave:
      expected = FIXED_SIZES.leave;
      break;
    case ClientMessageType.Shot:
      expected = FIXED_SIZES.shot;
      break;
  }

  if (length !== expected) {
    return decodeFailure(ReasonCode.BadLength, `type 0x${type.toString(16)} declares ${expected} bytes, frame is ${length}`);
  }
  return decodeSuccess(true);
}
