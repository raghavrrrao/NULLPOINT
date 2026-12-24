import assert from "node:assert/strict";
import { describe, it } from "node:test";

import * as THREE from "three";

import { BulletMarks } from "../../packages/client/src/combat/BulletMarks.ts";
import { CHIP_POOL, ImpactDebris, PUFF_POOL, SPARK_POOL } from "../../packages/client/src/combat/ImpactDebris.ts";
import { ImpactEffects } from "../../packages/client/src/combat/ImpactEffects.ts";
import { MARK_CELL, MARK_ROWS, MARK_SHAPES, createMarkTexture } from "../../packages/client/src/combat/markTexture.ts";
import type { SurfaceKind } from "../../packages/client/src/world/mapMaterials.ts";
import type { StruckSurface } from "../../packages/client/src/world/SurfaceMap.ts";

const FRAME = 1 / 60;
const STRAIGHT = { x: 0, y: 0, z: -1 };

const wall = (kind: SurfaceKind, over: Partial<StruckSurface> = {}): StruckSurface => ({
  kind,
  point: { x: 1, y: 1.5, z: -4 },
  normal: { x: 0, y: 0, z: 1 },
  room: 1,
  solid: true,
  ...over,
});

/** Opacity of the pictures of the marks, by kind and shape. */
function pictures(): { kind: SurfaceKind; shape: number; alpha: (x: number, y: number) => number }[] {
  const { data, width } = createMarkTexture().image as { data: Uint8Array; width: number };
  return MARK_ROWS.flatMap((kind, row) =>
    Array.from({ length: MARK_SHAPES }, (_, shape) => ({
      kind,
      shape,
      alpha: (x: number, y: number) => data[((row * MARK_CELL + y) * width + shape * MARK_CELL + x) * 4 + 3] ?? -1,
    })),
  );
}

describe("the pictures of bullet marks", () => {
  it("fade out before their square edge, and are solid in the middle", () => {
    for (const { kind, shape, alpha } of pictures()) {
      const last = MARK_CELL - 1;
      for (let i = 0; i < MARK_CELL; i++) {
        for (const edge of [alpha(i, 0), alpha(i, last), alpha(0, i), alpha(last, i)]) assert.equal(edge, 0, `${kind} ${shape}`);
      }
      assert.ok(alpha(MARK_CELL / 2, MARK_CELL / 2) > 240, `${kind} ${shape} has no hole`);
    }
  });

  it("are irregular, and no two alike", () => {
    const outlines = pictures().map(({ alpha }) =>
      Array.from({ length: 36 }, (_, i) => {
        const angle = (i * Math.PI) / 18;
        let r = 0;
        for (let step = 0; step < MARK_CELL / 2; step++) {
          const at = (part: number): number => Math.floor(MARK_CELL / 2 + step * part);
          if (alpha(at(Math.cos(angle)), at(Math.sin(angle))) > 128) r = step;
        }
        return r;
      }),
    );
    for (const outline of outlines) assert.ok(Math.max(...outline) - Math.min(...outline) >= 3, `as good as a circle: ${outline.join(" ")}`);
    assert.equal(new Set(outlines.map(String)).size, outlines.length);
  });
});

describe("bullet marks", () => {
  const basis = (marks: BulletMarks, index = 0): { x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3; at: THREE.Vector3 } => {
    const matrix = new THREE.Matrix4();
    marks.mesh.getMatrixAt(index, matrix);
    const [x, y, z] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    matrix.extractBasis(x, y, z);
    return { x, y, z, at: new THREE.Vector3().setFromMatrixPosition(matrix) };
  };

  it("lie flat on the surface, just off it, whichever way it faces", () => {
    for (const normal of [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 2, -3).normalize()]) {
      for (const kind of MARK_ROWS) {
        const marks = new BulletMarks();
        marks.add(wall(kind, { normal }), new THREE.Vector3(0.3, -0.5, -1).normalize());
        const { x, y, z, at } = basis(marks);
        assert.ok(z.angleTo(normal) < 1e-3);
        assert.ok(Math.abs(x.dot(normal)) < 1e-6 && Math.abs(y.dot(normal)) < 1e-6 && Math.abs(x.dot(y)) < 1e-6);
        // Facing out, not in: turned the other way it would not be drawn.
        assert.ok(x.clone().cross(y).dot(normal) > 0);
        const lift = at.sub(new THREE.Vector3(1, 1.5, -4));
        assert.ok(lift.dot(normal) > 0.002 && lift.length() < 0.01, `${lift.length()} m off the wall`);
      }
    }
  });

  it("are longer the way a round grazed along, and only slightly", () => {
    const marks = new BulletMarks();
    marks.add(wall("metal"), new THREE.Vector3(1, 0, -0.3).normalize());
    const { x, y } = basis(marks);
    assert.ok(Math.abs(y.clone().normalize().x) > 0.99, "not along the shot");
    const ratio = y.length() / x.length();
    assert.ok(ratio > 1.2 && ratio < 1.8, `${ratio} times as long as wide`);
  });

  it("do not hang over an edge", () => {
    const marks = new BulletMarks();
    marks.add(wall("concrete", { room: 0.03 }), STRAIGHT);
    assert.ok(basis(marks).x.length() <= 0.0601 && basis(marks).y.length() <= 0.0601);
  });

  it("stay as long as they are set to, and then cost nothing", () => {
    const marks = new BulletMarks({ seconds: 5, most: 8 });
    assert.equal(marks.mesh.visible, false);
    marks.add(wall("wood"), STRAIGHT);
    for (let t = 0; t < 4.9; t += FRAME) marks.update(FRAME);
    assert.equal(marks.count, 1);
    assert.ok(marks.mesh.visible);
    for (let t = 0; t < 0.3; t += FRAME) marks.update(FRAME);
    assert.equal(marks.count, 0);
    assert.equal(marks.mesh.visible, false);
  });

  it("never number more than their limit: the oldest goes", () => {
    const marks = new BulletMarks({ seconds: 60, most: 8 });
    for (let i = 0; i < 20; i++) marks.add(wall("metal", { point: { x: i, y: 0, z: 0 } }), STRAIGHT);
    assert.equal(marks.count, 8);
    assert.equal(marks.mesh.count, 8);
    const left = Array.from({ length: 8 }, (_, i) => Math.round(basis(marks, i).at.x)).sort((a, b) => a - b);
    assert.deepEqual(left, [12, 13, 14, 15, 16, 17, 18, 19]);
  });
});

describe("what a round throws up", () => {
  it("is sparks from metal, and chips or splinters from anything else", () => {
    for (const kind of MARK_ROWS) {
      const debris = new ImpactDebris();
      debris.burst(kind, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, STRAIGHT);
      assert.equal(debris.sparkCount > 0, kind === "metal", kind);
      assert.equal(debris.chipCount > 0, kind !== "metal", kind);
      assert.equal(debris.puffCount, 1);
    }
  });

  it("flies out of the wall, and on the way the round glanced", () => {
    const debris = new ImpactDebris();
    debris.burst("metal", { x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 1 }, new THREE.Vector3(1, 0, -0.5).normalize());
    for (let i = 0; i < 4; i++) debris.update(FRAME);
    const sparks = debris.group.getObjectByName("sparks");
    assert.ok(sparks instanceof THREE.InstancedMesh);
    const matrix = new THREE.Matrix4();
    const middle = new THREE.Vector3();
    for (let i = 0; i < sparks.count; i++) {
      sparks.getMatrixAt(i, matrix);
      const at = new THREE.Vector3().setFromMatrixPosition(matrix);
      assert.ok(at.z > 0, "a spark went into the wall");
      middle.addScaledVector(at, 1 / sparks.count);
    }
    assert.ok(middle.x > 0.05, `on average ${middle.x} m along`);
  });

  it("is over within a second, and then not drawn", () => {
    const debris = new ImpactDebris();
    for (const kind of MARK_ROWS) debris.burst(kind, { x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 });
    for (let t = 0; t < 1; t += FRAME) debris.update(FRAME);
    assert.equal(debris.sparkCount + debris.chipCount + debris.puffCount, 0);
    assert.ok(debris.group.children.every((child) => !child.visible));
  });

  it("is bounded, however many are firing", () => {
    const debris = new ImpactDebris();
    for (let i = 0; i < 400; i++) debris.burst(i % 2 === 0 ? "metal" : "wood", { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, STRAIGHT);
    assert.equal(debris.sparkCount, SPARK_POOL);
    assert.equal(debris.chipCount, CHIP_POOL);
    assert.equal(debris.puffCount, PUFF_POOL);
  });
});

describe("tracers", () => {
  it("are one draw however many are in the air, each from muzzle to end", () => {
    const effects = new ImpactEffects({ at: () => null });
    const mesh = effects.group.getObjectByName("tracers");
    assert.ok(mesh instanceof THREE.InstancedMesh);
    assert.deepEqual([mesh.visible, mesh.count], [false, 1], "hidden, with one to draw ahead of time");
    const shots = [
      [new THREE.Vector3(0, 1.4, 0), new THREE.Vector3(8, 1, -20)],
      [new THREE.Vector3(3, 1.4, 5), new THREE.Vector3(-4, 6, 5)],
    ] as const;
    for (const [from, to] of shots) effects.spawnTracer(from, to);
    assert.deepEqual([mesh.visible, mesh.count], [true, 2]);
    for (const [i, [from, to]] of shots.entries()) {
      const matrix = new THREE.Matrix4();
      mesh.getMatrixAt(i, matrix);
      const ends = [-0.5, 0.5].map((z) => new THREE.Vector3(0, 0, z).applyMatrix4(matrix));
      assert.ok(ends.some((end) => end.distanceTo(from) < 1e-4) && ends.some((end) => end.distanceTo(to) < 1e-4));
    }
    effects.update(0.05);
    assert.equal(mesh.count, 2);
    effects.update(0.01);
    assert.equal(mesh.visible, false);
  });
});

describe("impacts", () => {
  const effects = (surface: StruckSurface | null): ImpactEffects => new ImpactEffects({ at: () => surface });

  it("mark the visible surface where the shot is said to have stopped", () => {
    const shown = effects(wall("metal"));
    shown.strikeMap({ x: 1, y: 1.5, z: -4 }, { x: 1, y: 1.5, z: 3 });
    const { marks, sparks, lastMark, lastKind } = shown.inspect();
    assert.deepEqual([marks, sparks > 0, lastKind], [1, true, "metal"]);
    assert.ok(Math.hypot((lastMark?.point[0] ?? 0) - 1, (lastMark?.point[1] ?? 0) - 1.5, (lastMark?.point[2] ?? 0) + 4) < 0.01);
  });

  it("leave their mark only once it is asked for, and then throw nothing up again", () => {
    const shown = effects(wall("concrete"));
    shown.showImpact({ x: 1, y: 1.5, z: -4 }, { x: 1, y: 1.5, z: 3 });
    assert.equal(shown.inspect().marks, 0);
    assert.ok(shown.activeCount > 0, "seen at once");
    for (let t = 0; t < 3; t += FRAME) shown.update(FRAME);
    shown.mark({ x: 1, y: 1.5, z: -4 }, { x: 1, y: 1.5, z: 3 });
    assert.equal(shown.activeCount, 0, "no second burst");
    const { marks, lastMark } = shown.inspect();
    assert.equal(marks, 1);
    assert.ok(Math.hypot((lastMark?.point[0] ?? 0) - 1, (lastMark?.point[1] ?? 0) - 1.5, (lastMark?.point[2] ?? 0) + 4) < 0.01);
  });

  it("leave no mark in a gap, on nothing, or on a target", () => {
    const gap = effects(wall("metal", { solid: false }));
    gap.strikeMap({ x: 1, y: 1.5, z: -4 }, { x: 1, y: 1.5, z: 3 });
    assert.equal(gap.inspect().marks, 0);
    const nothing = effects(null);
    nothing.strikeMap({ x: 1, y: 1.5, z: -4 }, { x: 1, y: 1.5, z: 3 });
    nothing.strikeTarget({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 });
    assert.deepEqual([nothing.inspect().marks, nothing.activeCount], [0, 1]);
  });
});
