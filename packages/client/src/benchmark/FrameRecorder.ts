/**
 * Times every animation frame of the page from outside the game, by standing
 * between it and `requestAnimationFrame`: nothing in the game changes to be
 * measured, so what is measured is the game.
 */

/** Timer queries in flight at once. The GPU answers a few frames late. */
const MAX_PENDING_QUERIES = 16;

/** `EXT_disjoint_timer_query_webgl2`, which TypeScript's DOM library does not declare. */
interface TimerQueryExtension {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
}

export class FrameRecorder {
  readonly frameMs: number[] = [];
  readonly scriptMs: number[] = [];
  readonly gpuMs: number[] = [];
  /** Called at the start of every frame, recorded or not, with the time since the last, s. */
  onFrame: (dt: number) => void = () => {};

  private recording = false;
  private lastFrame: number | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private timer: TimerQueryExtension | null = null;
  private readonly pending: WebGLQuery[] = [];

  /** Puts the recorder in the way. Before the game asks for its first frame. */
  install(): void {
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => request((now) => this.frame(now, callback));
  }

  /** The canvas's own context, for GPU timing. After the game has made it. */
  attach(gl: WebGL2RenderingContext): void {
    this.gl = gl;
    this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2") as TimerQueryExtension | null;
  }

  start(): void {
    this.lastFrame = null;
    this.recording = true;
  }

  stop(): void {
    this.recording = false;
  }

  private frame(now: number, callback: FrameRequestCallback): void {
    const since = this.lastFrame === null ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    this.onFrame(since / 1000);
    if (!this.recording) {
      callback(now);
      return;
    }
    if (since > 0) this.frameMs.push(since);
    this.collect();
    const query = this.beginQuery();
    const started = performance.now();
    callback(now);
    this.scriptMs.push(performance.now() - started);
    this.endQuery(query);
  }

  private beginQuery(): WebGLQuery | null {
    if (this.gl === null || this.timer === null || this.pending.length >= MAX_PENDING_QUERIES) return null;
    const query = this.gl.createQuery();
    this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query);
    return query;
  }

  private endQuery(query: WebGLQuery | null): void {
    if (this.gl === null || this.timer === null || query === null) return;
    this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.pending.push(query);
  }

  /** Takes the answers that have come in. */
  private collect(): void {
    const { gl, timer } = this;
    if (gl === null || timer === null) return;
    // The GPU's clock was interrupted: everything in flight is meaningless.
    const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT) === true;
    for (;;) {
      const query = this.pending[0];
      if (query === undefined) return;
      if (!disjoint) {
        if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) !== true) return;
        const nanoseconds: unknown = gl.getQueryParameter(query, gl.QUERY_RESULT);
        if (typeof nanoseconds === "number") this.gpuMs.push(nanoseconds / 1e6);
      }
      gl.deleteQuery(query);
      this.pending.shift();
    }
  }
}
