/** Width of the window rates are measured over, ms. */
const WINDOW_MS = 1000;

/**
 * Bytes and messages per second over the last second.
 *
 * Counts payload bytes — what the protocol puts on the wire — not WebSocket or
 * TCP framing, so the figures compare directly with `NETWORK_PROTOCOL.md` §8.
 */
export class RateMeter {
  private readonly times: number[] = [];
  private readonly sizes: number[] = [];
  private bytesInWindow = 0;
  private total = 0;
  private totalMessages = 0;

  record(bytes: number, nowMs: number): void {
    this.times.push(nowMs);
    this.sizes.push(bytes);
    this.bytesInWindow += bytes;
    this.total += bytes;
    this.totalMessages += 1;
    this.trim(nowMs);
  }

  bytesPerSecond(nowMs: number): number {
    this.trim(nowMs);
    return (this.bytesInWindow * 1000) / WINDOW_MS;
  }

  messagesPerSecond(nowMs: number): number {
    this.trim(nowMs);
    return (this.times.length * 1000) / WINDOW_MS;
  }

  get totalBytes(): number {
    return this.total;
  }

  get totalCount(): number {
    return this.totalMessages;
  }

  private trim(nowMs: number): void {
    while (this.times.length > 0 && (this.times[0] ?? nowMs) <= nowMs - WINDOW_MS) {
      this.times.shift();
      this.bytesInWindow -= this.sizes.shift() ?? 0;
    }
  }
}
