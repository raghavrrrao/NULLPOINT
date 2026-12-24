/**
 * What the trial compares, fixed before any of it was run
 * (`docs/texture-compression.md` §7). F was added at the same time.
 */

export interface TrialTexture {
  readonly name: string;
  readonly role: "colour" | "normal" | "roughness";
  /** The character's material that wears it. */
  readonly material: string;
  readonly alpha: boolean;
}

/** What the shipped character uses (`client/src/character/characterAssets.ts`). */
export const TRIAL_TEXTURES: readonly TrialTexture[] = [
  { name: "T_Superhero_Male_Dark", role: "colour", material: "MI_Superhero_Male", alpha: false },
  { name: "T_Superhero_Male_Normal", role: "normal", material: "MI_Superhero_Male", alpha: false },
  { name: "T_Superhero_Male_Roughness", role: "roughness", material: "MI_Superhero_Male", alpha: false },
  { name: "T_Hair_1_BaseColor", role: "colour", material: "MI_Hair_1", alpha: false },
  { name: "T_Hair_1_Normal", role: "normal", material: "MI_Hair_1", alpha: false },
  { name: "T_Eye_Brown", role: "colour", material: "MI_Eyes", alpha: true },
  { name: "T_Eye_Normal", role: "normal", material: "MI_Eyes", alpha: true },
];

export type CaseId = "A" | "B" | "C" | "D" | "E" | "F" | "G";

export interface TrialCase {
  readonly id: CaseId;
  readonly name: string;
  readonly file: "png" | "ktx2";
  /** Longest side, pixels. */
  readonly limit: number;
  /** ETC1S for the colour maps instead of UASTC. */
  readonly etc1sColour: boolean;
  /** UASTC's optional pass that trades a little quality for a smaller file. */
  readonly rdo: boolean;
}

export const TRIAL_CASES: readonly TrialCase[] = [
  { id: "A", name: "PNG 2048, the originals", file: "png", limit: 2048, etc1sColour: false, rdo: false },
  { id: "B", name: "PNG 1024", file: "png", limit: 1024, etc1sColour: false, rdo: false },
  { id: "C", name: "UASTC", file: "ktx2", limit: 2048, etc1sColour: false, rdo: false },
  { id: "D", name: "ETC1S colour, UASTC data", file: "ktx2", limit: 2048, etc1sColour: true, rdo: false },
  { id: "E", name: "UASTC 1024", file: "ktx2", limit: 1024, etc1sColour: false, rdo: false },
  { id: "F", name: "UASTC with RDO", file: "ktx2", limit: 2048, etc1sColour: false, rdo: true },
  // Added after the decision: the files the game now loads.
  { id: "G", name: "PNG 1024, as the game loads", file: "png", limit: 1024, etc1sColour: false, rdo: false },
];
