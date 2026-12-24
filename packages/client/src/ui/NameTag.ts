import * as THREE from "three";

const CANVAS_WIDTH = 512;
const CANVAS_HEIGHT = 96;
const FONT_PX = 44;
/** World size of the tag, metres. Matches the canvas aspect ratio. */
const WORLD_HEIGHT = 0.3;

/**
 * A player's name floating above them.
 *
 * **SEC-8.** The name is drawn with `CanvasRenderingContext2D.fillText`, which
 * paints glyphs and cannot interpret markup: whatever a player chose as their
 * name — `<img onerror=…>` included — is shown as exactly those characters and
 * never reaches the DOM. The text has already been sanitised and length-capped
 * on the server and again on receipt; this is the third layer, not the only one.
 *
 * Depth-tested, so a tag is hidden by the wall the player is hidden by.
 */
export class NameTag {
  readonly sprite: THREE.Sprite;
  readonly text: string;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.SpriteMaterial;

  constructor(text: string) {
    this.text = text;
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    const context = canvas.getContext("2d");
    if (context !== null) {
      context.font = `600 ${FONT_PX}px ui-monospace, Menlo, Consolas, monospace`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.lineWidth = 8;
      context.strokeStyle = "rgba(6, 8, 11, 0.85)";
      context.fillStyle = "#eaf2f7";
      // `maxWidth` squeezes rather than clips a long name.
      context.strokeText(text, CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2, CANVAS_WIDTH - 24);
      context.fillText(text, CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2, CANVAS_WIDTH - 24);
    }
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.material = new THREE.SpriteMaterial({ map: this.texture, transparent: true, depthWrite: false });
    this.sprite = new THREE.Sprite(this.material);
    this.sprite.name = "name-tag";
    this.sprite.scale.set((WORLD_HEIGHT * CANVAS_WIDTH) / CANVAS_HEIGHT, WORLD_HEIGHT, 1);
    this.sprite.renderOrder = 10;
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
  }
}
