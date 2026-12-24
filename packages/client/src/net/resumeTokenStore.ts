import { RESUME_TOKEN_BYTES, createLogger } from "@nullpoint/shared";

import type { ResumeTokenStore } from "./NetworkSession.ts";

const log = createLogger("net");

/** The part of `Storage` this needs, so a test can supply its own. */
export interface TokenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const HEX = /^[0-9a-f]+$/;

/**
 * A resume token kept in storage, as hex, under a key naming the server it is
 * for — so a token is only ever offered back to the server that issued it.
 *
 * Meant for `sessionStorage`: a tab keeps its token across a reload, and the
 * browser keeps it when it discards a background tab and reloads it later, but
 * no other tab ever sees it (`NETWORK_PROTOCOL.md` §3.1). Storage can be
 * missing or throw — a blocked origin, a full quota — and a token that cannot
 * be kept must never stop the game, so every failure just means "no token".
 */
export function storedResumeToken(storage: TokenStorage | null, serverUrl: string): ResumeTokenStore {
  const key = `nullpoint.resume.v1 ${serverUrl}`;
  return {
    load(): Uint8Array | null {
      try {
        return parseToken(storage?.getItem(key) ?? null);
      } catch (error) {
        log.warn("resume token could not be read", error);
        return null;
      }
    },
    save(token: Uint8Array): void {
      try {
        storage?.setItem(key, toHex(token));
      } catch (error) {
        log.warn("resume token could not be kept", error);
      }
    },
    clear(): void {
      try {
        storage?.removeItem(key);
      } catch (error) {
        log.warn("resume token could not be cleared", error);
      }
    },
  };
}

/** A stored token, or `null` for anything that is not exactly one. */
export function parseToken(text: string | null): Uint8Array | null {
  if (text === null || text.length !== RESUME_TOKEN_BYTES * 2 || !HEX.test(text)) return null;
  const token = new Uint8Array(RESUME_TOKEN_BYTES);
  for (let i = 0; i < RESUME_TOKEN_BYTES; i++) token[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return token;
}

function toHex(token: Uint8Array): string {
  let out = "";
  for (const byte of token) out += byte.toString(16).padStart(2, "0");
  return out;
}
