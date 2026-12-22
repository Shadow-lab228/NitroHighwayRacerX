/**
 * NVDE debug visualisation (physics lab only): Rapier collider wireframes,
 * wheel rays, contact points, centre of mass and chassis axes.
 */
import * as THREE from 'three';

export function createDebugDraw(scene, physics, vehicle) {
  const flags = { colliders: false, rays: true, contacts: true, com: true, axes: false };

  // Collider wireframes from Rapier's debug render pipeline.
  const colliderGeo = new THREE.BufferGeometry();
  const colliderMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthTest: false });
  const colliderLines = new THREE.LineSegments(colliderGeo, colliderMat);
  colliderLines.frustumCulled = false;
  colliderLines.renderOrder = 10;
  scene.add(colliderLines);
  let colliderCapacity = 0;

  // Wheel rays: 4 segments, hard point -> contact (green) or full ray (red).
  const rayGeo = new THREE.BufferGeometry();
  const rayPos = new Float32Array(4 * 2 * 3);
  const rayCol = new Float32Array(4 * 2 * 3);
  rayGeo.setAttribute('position', new THREE.BufferAttribute(rayPos, 3));
  rayGeo.setAttribute('color', new THREE.BufferAttribute(rayCol, 3));
  const rayLines = new THREE.LineSegments(rayGeo, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false }));
  rayLines.frustumCulled = false;
  rayLines.renderOrder = 11;
  scene.add(rayLines);

  const contactGeo = new THREE.SphereGeometry(0.07, 10, 8);
  const contactMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false });
  const contacts = [0, 1, 2, 3].map(() => {
    const m = new THREE.Mesh(contactGeo, contactMat);
    m.renderOrder = 12;
    scene.add(m);
    return m;
  });

  const comMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 14, 10),
    new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false })
  );
  comMesh.renderOrder = 12;
  scene.add(comMesh);

  const axes = new THREE.AxesHelper(2.2);
  axes.material.depthTest = false;
  axes.renderOrder = 12;
  scene.add(axes);

  const tmpQ = { x: 0, y: 0, z: 0, w: 1 };
  const quat = new THREE.Quaternion();
  const down = new THREE.Vector3();

  function update(visualRoot) {
    colliderLines.visible = flags.colliders;
    if (flags.colliders) {
      const buffers = physics.world.debugRender();
      const n = buffers.vertices.length;
      if (n > colliderCapacity) {
        // Whole vertices only (3 floats each), with headroom for colliders added later.
        colliderCapacity = Math.ceil((n / 3) * 1.25) * 3;
        colliderGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(colliderCapacity), 3));
        colliderGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colliderCapacity), 3));
      }
      colliderGeo.attributes.position.array.set(buffers.vertices);
      const colors = buffers.colors; // RGBA per vertex
      const cArr = colliderGeo.attributes.color.array;
      for (let v = 0, k = 0; v < colors.length; v += 4, k += 3) {
        cArr[k] = colors[v];
        cArr[k + 1] = colors[v + 1];
        cArr[k + 2] = colors[v + 2];
      }
      colliderGeo.setDrawRange(0, n / 3);
      colliderGeo.attributes.position.needsUpdate = true;
      colliderGeo.attributes.color.needsUpdate = true;
    }

    rayLines.visible = flags.rays;
    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheelRender[i];
      const hp = w.hardPoint;
      const o = i * 6;
      rayPos[o] = hp.x;
      rayPos[o + 1] = hp.y;
      rayPos[o + 2] = hp.z;
      if (w.contact) {
        rayPos[o + 3] = w.contactPoint.x;
        rayPos[o + 4] = w.contactPoint.y;
        rayPos[o + 5] = w.contactPoint.z;
      } else {
        const len = vehicle.spec.suspension.restLength + w.radius;
        // Approximate the world ray with the chassis' down axis.
        vehicle.body.rotation(tmpQ);
        quat.set(tmpQ.x, tmpQ.y, tmpQ.z, tmpQ.w);
        const qv = down.set(0, -len, 0).applyQuaternion(quat);
        rayPos[o + 3] = hp.x + qv.x;
        rayPos[o + 4] = hp.y + qv.y;
        rayPos[o + 5] = hp.z + qv.z;
      }
      const r = w.contact ? 0.13 : 0.94;
      const g = w.contact ? 0.77 : 0.27;
      const b = w.contact ? 0.37 : 0.27;
      rayCol.set([r, g, b, r, g, b], o);
      contacts[i].visible = flags.contacts && w.contact;
      if (w.contact) contacts[i].position.set(w.contactPoint.x, w.contactPoint.y, w.contactPoint.z);
    }
    rayGeo.attributes.position.needsUpdate = true;
    rayGeo.attributes.color.needsUpdate = true;

    comMesh.visible = flags.com;
    if (flags.com) {
      const c = vehicle.body.worldCom();
      comMesh.position.set(c.x, c.y, c.z);
    }
    axes.visible = flags.axes;
    if (flags.axes && visualRoot) {
      axes.position.copy(visualRoot.position);
      axes.quaternion.copy(visualRoot.quaternion);
    }
  }

  return { flags, update };
}
