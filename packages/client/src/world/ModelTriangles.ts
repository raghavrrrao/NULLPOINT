import * as THREE from "three";

/** Edge of a cell, m: about as long as the shots looked for in it. */
const CELL = 0.5;
/** As near as each other, m: no more than rounding apart. */
const SAME = 1e-6;

export interface TriangleHit {
  readonly mesh: THREE.Mesh;
  readonly distance: number;
  /** Of the triangle, the way its winding faces, in the model's space. Unit length. */
  readonly normal: THREE.Vector3;
}

interface Triangle {
  readonly a: THREE.Vector3;
  readonly b: THREE.Vector3;
  readonly c: THREE.Vector3;
  readonly mesh: THREE.Mesh;
  readonly normal: THREE.Vector3;
  readonly side: THREE.Side;
}

/**
 * A model's triangles, sorted into cells once, so that a short ray is tried
 * against the few near it. `THREE.Raycaster` tries every one, which with
 * everyone firing was the dearest part of showing a shot. Finds what it finds,
 * but where two faces lie back to back in one place: then not either, as
 * rounding has it, but the one the ray meets from the front.
 */
export class ModelTriangles {
  private readonly triangles: Triangle[] = [];
  private readonly cells = new Map<string, number[]>();
  private readonly at = new THREE.Vector3();
  private readonly bounds = new THREE.Box3();

  constructor(model: THREE.Object3D) {
    model.updateWorldMatrix(true, true);
    model.traverse((node) => {
      if (node instanceof THREE.Mesh) this.add(node);
    });
  }

  /** The nearest triangle within `far` along the ray, by the sides its material shows. */
  nearest(ray: THREE.Ray, far: number): TriangleHit | null {
    const bounds = this.bounds.setFromPoints([ray.origin, ray.at(far, this.at)]);
    let nearest = Infinity;
    let found: Triangle | null = null;
    forEachCell(bounds, (key) => {
      for (const index of this.cells.get(key) ?? []) {
        const triangle = this.triangles[index];
        if (triangle === undefined) continue;
        const { a, b, c, side } = triangle;
        const hit =
          side === THREE.BackSide
            ? ray.intersectTriangle(c, b, a, true, this.at)
            : ray.intersectTriangle(a, b, c, side === THREE.FrontSide, this.at);
        if (hit === null) continue;
        const distance = ray.origin.distanceTo(hit);
        if (distance > far || distance > nearest + SAME) continue;
        if (found !== null && distance > nearest - SAME && !(facing(triangle, ray) && !facing(found, ray))) continue;
        nearest = distance;
        found = triangle;
      }
    });
    // Assigned only in the callback above, which the compiler does not follow.
    const triangle = found as Triangle | null;
    return triangle === null ? null : { mesh: triangle.mesh, distance: nearest, normal: triangle.normal.clone() };
  }

  private add(mesh: THREE.Mesh): void {
    const position = mesh.geometry.getAttribute("position");
    const index = mesh.geometry.getIndex();
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (position === undefined || material === undefined) return;
    const corner = (i: number): THREE.Vector3 =>
      new THREE.Vector3().fromBufferAttribute(position, index === null ? i : index.getX(i)).applyMatrix4(mesh.matrixWorld);
    const count = index?.count ?? position.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)];
      const id = this.triangles.push({ a, b, c, mesh, normal: THREE.Triangle.getNormal(a, b, c, new THREE.Vector3()), side: material.side }) - 1;
      forEachCell(this.bounds.setFromPoints([a, b, c]), (key) => {
        const cell = this.cells.get(key);
        if (cell === undefined) this.cells.set(key, [id]);
        else cell.push(id);
      });
    }
  }
}

function facing({ normal }: Triangle, ray: THREE.Ray): boolean {
  return normal.dot(ray.direction) < 0;
}

function forEachCell({ min, max }: THREE.Box3, visit: (key: string) => void): void {
  for (let x = Math.floor(min.x / CELL); x <= Math.floor(max.x / CELL); x++) {
    for (let y = Math.floor(min.y / CELL); y <= Math.floor(max.y / CELL); y++) {
      for (let z = Math.floor(min.z / CELL); z <= Math.floor(max.z / CELL); z++) visit(`${x},${y},${z}`);
    }
  }
}
