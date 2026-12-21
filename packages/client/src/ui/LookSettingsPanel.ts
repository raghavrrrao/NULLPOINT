import { LOOK_SCALE_MAX, LOOK_SCALE_MIN, LOOK_SCALE_STEP, type LookSettings, type LookSettingsStore } from "../settings/lookSettings.ts";

/**
 * The two mouse-sensitivity sliders on the pause overlay.
 *
 * Each change applies at once and is saved, so the next session starts with it.
 * Clicks inside the panel stay inside it: the overlay behind captures the
 * pointer on click, and dragging a slider must not start the game.
 */
export class LookSettingsPanel {
  private readonly horizontal: HTMLInputElement;
  private readonly vertical: HTMLInputElement;
  private readonly horizontalValue: HTMLOutputElement;
  private readonly verticalValue: HTMLOutputElement;
  private readonly store: LookSettingsStore;
  private readonly apply: (settings: LookSettings) => void;
  private current: LookSettings;

  constructor(container: HTMLElement, store: LookSettingsStore, apply: (settings: LookSettings) => void) {
    this.horizontal = requireChild(container, "input[name=look-horizontal]", HTMLInputElement);
    this.vertical = requireChild(container, "input[name=look-vertical]", HTMLInputElement);
    this.horizontalValue = requireChild(container, "output[name=look-horizontal-value]", HTMLOutputElement);
    this.verticalValue = requireChild(container, "output[name=look-vertical-value]", HTMLOutputElement);
    this.store = store;
    this.apply = apply;

    for (const input of [this.horizontal, this.vertical]) {
      input.min = String(LOOK_SCALE_MIN);
      input.max = String(LOOK_SCALE_MAX);
      input.step = String(LOOK_SCALE_STEP);
      input.addEventListener("input", this.onInput);
    }
    for (const type of ["click", "mousedown", "pointerdown"] as const) {
      container.addEventListener(type, stopPropagation);
    }

    this.current = store.load();
    this.show(this.current);
    apply(this.current);
  }

  get settings(): LookSettings {
    return this.current;
  }

  private readonly onInput = (): void => {
    this.current = this.store.save({ horizontal: Number(this.horizontal.value), vertical: Number(this.vertical.value) });
    this.show(this.current);
    this.apply(this.current);
  };

  private show(settings: LookSettings): void {
    this.horizontal.value = String(settings.horizontal);
    this.vertical.value = String(settings.vertical);
    // Text only: the value is a number, but nothing here is ever parsed as markup.
    this.horizontalValue.textContent = `${settings.horizontal.toFixed(2)}×`;
    this.verticalValue.textContent = `${settings.vertical.toFixed(2)}×`;
  }
}

function stopPropagation(event: Event): void {
  event.stopPropagation();
}

function requireChild<T extends Element>(container: HTMLElement, selector: string, type: new () => T): T {
  const element = container.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`missing ${selector} in #${container.id}`);
  return element;
}
