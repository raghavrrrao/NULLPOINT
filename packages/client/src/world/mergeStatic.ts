import * as THREE from "three";

/** One mesh of one placed model: its geometry, and where and in what colour this copy of it stands. */
export interface StaticPart {
  readonly geometry: THREE.BufferGeometry;
  readonly matrix: THREE.Matrix4;
  /** Laid over the copy's own vertex colours. */
  readonly tint?: number;
}

/**
 * One geometry out of many copies that never move, in world coordinates.
 *
 * Attributes are written out as floats: the files hold them in small integers
 * scaled by each model's own matrix, which copies of different models cannot
 * share. All parts must have the attributes of the first; the parts of one map
 * material do, which the asset pipeline sees to.
 */
export function mergeStatic(parts: readonly StaticPart[]): THREE.BufferGeometry {
  const names = Object.keys(parts[0]?.geometry.attributes ?? {});
  const vertices = parts.reduce((sum, { geometry }) => sum + geometry.getAttribute("position").count, 0);
  const indices = parts.reduce((sum, { geometry }) => sum + indexCount(geometry), 0);

  const merged = new THREE.BufferGeometry();
  for (const name of names) {
    const size = name === "uv" ? 2 : 3;
    merged.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size));
  }
  const index = new Uint32Array(indices);

  const value = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  const tint = new THREE.Color();
  let vertexAt = 0;
  let indexAt = 0;
  for (const part of parts) {
    const { geometry, matrix } = part;
    const count = geometry.getAttribute("position").count;
    normalMatrix.getNormalMatrix(matrix);
    // Linear, as vertex colours are.
    tint.set(part.tint ?? 0xffffff);
    for (const name of names) {
      const from = geometry.getAttribute(name);
      const to = merged.getAttribute(name);
      if (from === undefined || from.count !== count) throw new Error(`a part has no "${name}" to merge`);
      for (let i = 0; i < count; i++) {
        value.set(from.getX(i), from.getY(i), to.itemSize > 2 ? from.getZ(i) : 0);
        if (name === "position") value.applyMatrix4(matrix);
        else if (name === "normal") value.applyMatrix3(normalMatrix).normalize();
        else if (name === "color") value.set(value.x * tint.r, value.y * tint.g, value.z * tint.b);
        to.setXY(vertexAt + i, value.x, value.y);
        if (to.itemSize > 2) to.setZ(vertexAt + i, value.z);
      }
    }
    for (let i = 0, end = indexCount(geometry); i < end; i++) {
      index[indexAt++] = vertexAt + (geometry.index?.getX(i) ?? i);
    }
    vertexAt += count;
  }
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function indexCount(geometry: THREE.BufferGeometry): number {
  return geometry.index?.count ?? geometry.getAttribute("position").count;
}
