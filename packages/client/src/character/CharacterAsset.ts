import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { PLAYER_CONFIG, createLogger } from "@nullpoint/shared";

import { CHARACTER_GLTF_URL, resolveCharacterResource } from "./characterAssets.ts";
import { createLocomotionClips, LocomotionClip } from "./clips.ts";
import { buildHumanoidRig } from "./humanoidRig.ts";
import { QUATERNIUS_BONE_MAP, QUATERNIUS_RIG } from "./quaterniusSkeleton.ts";
import { createHumanoidRig, normalizeToHeight, type HumanoidRig } from "./rig.ts";
import { copyModel, disposeCopy, disposeModel, prepareModel } from "./sharedModel.ts";

const log = createLogger("character");

export type CharacterSource = "placeholder" | "glb";

export interface CharacterAsset {
  /** Character origin at the feet; position and yaw are applied here. */
  readonly root: THREE.Object3D;
  readonly clips: ReadonlyMap<LocomotionClip, THREE.AnimationClip>;
  readonly source: CharacterSource;
  /**
   * Clips the asset itself supplied, as opposed to the generated locomotion that
   * fills the rest. Empty for an asset that ships no animation.
   */
  readonly assetClips: readonly LocomotionClip[];
  /** Rendered height after normalisation, metres. */
  readonly height: number;
  /**
   * The gameplay rig — semantic joints, weapon socket and IK metrics.
   *
   * Present for both the procedural placeholder and a mapped glTF skeleton, so
   * the aim pose and arm IK run unchanged against either.
   */
  readonly rig: HumanoidRig | null;
  /** Frees what is this character's own. The model it was made from is the library's. */
  dispose(): void;
}

/**
 * Clip names accepted for each state when loading a GLB, in priority order.
 *
 * Covers the usual Mixamo and Quaternius spellings. Matching is
 * case-insensitive and ignores Mixamo's `mixamo.com|` track prefix.
 */
const CLIP_NAME_CANDIDATES: Readonly<Record<LocomotionClip, readonly string[]>> = {
  [LocomotionClip.Idle]: ["idle", "idle_a", "breathingidle", "standing"],
  [LocomotionClip.Walk]: ["walk", "walking", "walk_forward"],
  [LocomotionClip.Run]: ["run", "running", "jog", "run_forward"],
  [LocomotionClip.Sprint]: ["sprint", "sprinting", "runfast", "fastrun"],
  [LocomotionClip.Jump]: ["jump", "jump_start", "jumpup", "jumping"],
  [LocomotionClip.Fall]: ["fall", "falling", "fallidle", "jump_idle", "inair"],
  [LocomotionClip.Land]: ["land", "landing", "jump_land", "jumpdown"],
  [LocomotionClip.CrouchIdle]: ["crouchidle", "crouch", "crouching", "sneakidle"],
  [LocomotionClip.CrouchMove]: ["crouchwalk", "crouchmove", "sneak", "sneakwalk"],
};

const ALL_CLIPS: readonly LocomotionClip[] = Object.values(LocomotionClip);

function normaliseClipName(name: string): string {
  const withoutPrefix = name.includes("|") ? (name.split("|").pop() ?? name) : name;
  return withoutPrefix.toLowerCase().replace(/[\s_-]/g, "");
}

function matchClips(clips: readonly THREE.AnimationClip[]): Map<LocomotionClip, THREE.AnimationClip> {
  const byName = new Map<string, THREE.AnimationClip>();
  for (const clip of clips) byName.set(normaliseClipName(clip.name), clip);

  const matched = new Map<LocomotionClip, THREE.AnimationClip>();
  for (const slot of ALL_CLIPS) {
    for (const candidate of CLIP_NAME_CANDIDATES[slot]) {
      const clip = byName.get(normaliseClipName(candidate));
      if (clip !== undefined) {
        matched.set(slot, clip);
        break;
      }
    }
  }
  return matched;
}

/**
 * Fills any slot the asset did not supply with generated locomotion.
 *
 * An asset's own clips always win — authored animation beats anything generated
 * here — so dropping in a real clip library later replaces these a state at a
 * time, with no code change.
 */
function withGeneratedClips(
  rig: HumanoidRig,
  supplied: Map<LocomotionClip, THREE.AnimationClip>,
): Map<LocomotionClip, THREE.AnimationClip> {
  const generated = createLocomotionClips(rig);
  const merged = new Map(generated);
  for (const [slot, clip] of supplied) merged.set(slot, clip);
  return merged;
}

/**
 * Builds the clearly-marked placeholder character.
 *
 * `PROJECT.md` Q10/Q12/Q19 leave art direction and asset sourcing undecided, and
 * no suitably licensed rigged humanoid was available at Phase 1 (see
 * `ASSET_CREDITS.md`). Rather than stall the phase, the prototype ships a
 * procedural humanoid with authored clips; the GLB path below is the seam the
 * real asset drops into.
 */
function createPlaceholderCharacter(): CharacterAsset {
  const rig = createHumanoidRig();
  normalizeToHeight(rig.root, PLAYER_CONFIG.standHeight);

  log.warn(
    "using the PLACEHOLDER procedural character — no licensed rigged asset is present. " +
      "Set VITE_CHARACTER_GLB to load a real one.",
  );

  return {
    root: rig.root,
    clips: createLocomotionClips(rig),
    source: "placeholder",
    assetClips: [],
    height: PLAYER_CONFIG.standHeight,
    rig,
    dispose: () => rig.dispose(),
  };
}

/** A loaded model, as authored: never posed or drawn itself, only copied. */
interface CharacterModel {
  readonly scene: THREE.Object3D;
  readonly animations: readonly THREE.AnimationClip[];
}

async function loadModel(url: string): Promise<CharacterModel> {
  // The glTF references its buffer and textures by bare filename. Vite
  // fingerprints emitted assets, so those names no longer exist as paths —
  // every request is routed through the emitted-asset map instead.
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(resolveCharacterResource);

  const gltf = await new GLTFLoader(manager).loadAsync(url);

  prepareModel(gltf.scene);

  log.info(`loaded character from ${url}: ${gltf.animations.length} clips`);
  return { scene: gltf.scene, animations: gltf.animations };
}

function buildCharacter(model: CharacterModel): CharacterAsset {
  const scene = copyModel(model.scene);
  const built = buildHumanoidRig(scene, QUATERNIUS_BONE_MAP, {
    ...QUATERNIUS_RIG,
    targetHeight: PLAYER_CONFIG.standHeight,
  });

  if (built === null) {
    disposeCopy(scene);
    throw new Error("character skeleton could not be mapped; see the log for the missing joints");
  }

  // Read the bind pose and bake before anything poses the skeleton: the
  // retargeter measures the character's rest frame, and a posed skeleton would
  // silently bake the pose into every clip.
  const supplied = matchClips(model.animations);
  const clips = withGeneratedClips(built.rig, supplied);
  const assetClips = [...supplied.keys()];

  if (assetClips.length < ALL_CLIPS.length) {
    const generated = ALL_CLIPS.filter((slot) => !supplied.has(slot));
    log.warn(
      `character supplies no clip for: ${generated.join(", ")}; using generated locomotion. ` +
        "See ASSET_CREDITS.md.",
    );
  }

  return {
    root: built.rig.root,
    clips,
    source: "glb",
    assetClips,
    height: built.sourceHeight * built.appliedScale,
    rig: built.rig,
    dispose: () => built.rig.dispose(),
  };
}

/**
 * Makes the characters of one game, local and remote, from one loaded model.
 *
 * The model is fetched for the first character and kept: its geometry and
 * textures are shared by all (`sharedModel.ts`). If it cannot be loaded, the
 * character is the placeholder rather than the game failing to start, and the
 * next one tries again.
 */
export class CharacterLibrary {
  private model: Promise<CharacterModel> | null = null;
  private disposed = false;

  async create(): Promise<CharacterAsset> {
    // An explicit override wins, otherwise the bundled Quaternius character.
    const override = import.meta.env["VITE_CHARACTER_GLB"];
    const url = typeof override === "string" && override.length > 0 ? override : CHARACTER_GLTF_URL;

    try {
      this.model ??= loadModel(url);
      return buildCharacter(await this.model);
    } catch (error) {
      this.model = null;
      // Loudly, not silently: a missing character is a real problem, but it must
      // not stop the game from starting.
      log.error(`failed to load the character from ${url}; falling back to placeholder`, error);
      return createPlaceholderCharacter();
    }
  }

  /**
   * The model itself, or `null` if it did not load: for `Renderer.prepare` only.
   * Its materials are those of every character but the local one, which is made
   * to fade, and live as long as the game, so what is prepared stays so.
   */
  async sharedModel(): Promise<THREE.Object3D | null> {
    return (await this.model)?.scene ?? null;
  }

  /** Frees the shared model. Call it after every character has been disposed of. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.model
      ?.then((model) => disposeModel(model.scene))
      .catch(() => log.debug("no character model to free: it never loaded"));
  }
}
