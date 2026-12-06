/**
 * Pooled weapon effects: muzzle flash (sprite + point light), bullet-hole
 * decals, impact sparks, explosion light. All lights are created once and
 * kept in the scene with intensity 0 (toggling lights would recompile shaders).
 */
import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  PointLight,
  Quaternion,
  SRGBColorSpace,
  Sprite,
  SpriteMaterial,
  Vector3,
  type Scene,
} from 'three';

function canvasTex(size: number, draw: (c: CanvasRenderingContext2D, s: number) => void, srgb = true): CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d')!;
  draw(ctx, size);
  const t = new CanvasTexture(cv);
  if (srgb) t.colorSpace = SRGBColorSpace;
  return t;
}

function flashTexture(): CanvasTexture {
  return canvasTex(128, (c, s) => {
    const h = s / 2;
    const g = c.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, 'rgba(255,255,240,1)');
    g.addColorStop(0.18, 'rgba(255,220,150,0.9)');
    g.addColorStop(0.45, 'rgba(255,140,40,0.35)');
    g.addColorStop(1, 'rgba(255,90,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    // star petals
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.3;
      c.save();
      c.translate(h, h);
      c.rotate(a);
      const pg = c.createLinearGradient(0, 0, h, 0);
      pg.addColorStop(0, 'rgba(255,230,170,0.9)');
      pg.addColorStop(1, 'rgba(255,120,20,0)');
      c.fillStyle = pg;
      c.beginPath();
      c.moveTo(0, -5);
      c.lineTo(h * (0.75 + Math.random() * 0.25), 0);
      c.lineTo(0, 5);
      c.fill();
      c.restore();
    }
  });
}

function holeTexture(): CanvasTexture {
  return canvasTex(64, (c, s) => {
    const h = s / 2;
    const g = c.createRadialGradient(h, h, 0, h, h, h);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.22, 'rgba(8,8,8,0.98)');
    g.addColorStop(0.35, 'rgba(40,38,35,0.75)');
    g.addColorStop(0.6, 'rgba(70,65,60,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    c.strokeStyle = 'rgba(20,20,20,0.6)';
    c.lineWidth = 1;
    for (let i = 0; i < 9; i++) {
      const a = Math.random() * Math.PI * 2;
      c.beginPath();
      c.moveTo(h + Math.cos(a) * 6, h + Math.sin(a) * 6);
      c.lineTo(h + Math.cos(a) * (12 + Math.random() * 14), h + Math.sin(a) * (12 + Math.random() * 14));
      c.stroke();
    }
  });
}

const DECALS = 80;
const SPARKS = 160;

export class Effects {
  readonly muzzleLight = new PointLight(0xffb060, 0, 7, 2);
  readonly blastLight = new PointLight(0xfff4e0, 0, 30, 2);
  private flash: Sprite;
  private flashMat: SpriteMaterial;
  private flashT = 0;
  private fresh = false; // flash triggered this frame: keep it for at least one rendered frame
  private flashDur = 0.05;
  private muzzlePeak = 0;
  private blastT = 0;
  private blastPeak = 0;
  private blastDur = 0.25;

  private decals: Mesh[] = [];
  private decalIdx = 0;

  private sparks: InstancedMesh;
  private sparkPos: Vector3[] = [];
  private sparkVel: Vector3[] = [];
  private sparkLife: number[] = [];
  private sparkIdx = 0;
  private m4 = new Matrix4();
  private q = new Quaternion();
  private s = new Vector3();
  private up = new Vector3(0, 0, 1);
  private tmp = new Vector3();

  constructor(private scene: Scene, camera: Object3D) {
    // Muzzle light lives in world space (moved to the muzzle on each shot).
    this.muzzleLight.castShadow = false;
    scene.add(this.muzzleLight);
    this.blastLight.castShadow = false;
    scene.add(this.blastLight);

    this.flashMat = new SpriteMaterial({ map: flashTexture(), blending: AdditiveBlending, depthWrite: false, transparent: true, color: new Color(6, 4.5, 3) });
    this.flash = new Sprite(this.flashMat);
    this.flash.visible = false;
    this.flash.renderOrder = 10;
    this.flash.frustumCulled = false;
    camera.add(this.flash); // positioned at the viewmodel muzzle in camera space

    const holeMat = new MeshStandardMaterial({
      map: holeTexture(), transparent: true, depthWrite: false, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    const geo = new PlaneGeometry(0.06, 0.06);
    for (let i = 0; i < DECALS; i++) {
      const d = new Mesh(geo, holeMat);
      d.visible = false;
      d.renderOrder = 1;
      d.matrixAutoUpdate = false;
      scene.add(d);
      this.decals.push(d);
    }

    this.sparks = new InstancedMesh(
      new BoxGeometry(0.006, 0.006, 0.09),
      new MeshBasicMaterial({ color: new Color(9, 5, 1.6), toneMapped: true }),
      SPARKS,
    );
    this.sparks.instanceMatrix.setUsage(DynamicDrawUsage);
    this.sparks.frustumCulled = false;
    this.sparks.castShadow = false;
    for (let i = 0; i < SPARKS; i++) {
      this.sparkPos.push(new Vector3());
      this.sparkVel.push(new Vector3());
      this.sparkLife.push(0);
      this.m4.makeScale(0, 0, 0);
      this.sparks.setMatrixAt(i, this.m4);
    }
    scene.add(this.sparks);
  }

  /** `localMuzzle`: muzzle in camera space; `worldMuzzle`: same point in world space. */
  muzzleFlash(localMuzzle: Vector3, worldMuzzle: Vector3, suppressed: boolean): void {
    this.flash.position.copy(localMuzzle);
    const sc = suppressed ? 0.05 + Math.random() * 0.02 : 0.16 + Math.random() * 0.08;
    this.flash.scale.set(sc, sc, sc);
    this.flashMat.rotation = Math.random() * Math.PI * 2;
    this.flashMat.color.setRGB(6, 4.5, 3).multiplyScalar(suppressed ? 0.35 : 1);
    this.flash.visible = true;
    this.flashT = 0;
    this.flashDur = suppressed ? 0.03 : 0.05;
    this.muzzleLight.position.copy(worldMuzzle);
    this.muzzlePeak = suppressed ? 0.6 : 9;
    this.fresh = true;
  }

  explosionLight(pos: Vector3, peak: number, dur: number, color = 0xfff4e0): void {
    this.blastLight.position.copy(pos);
    this.blastLight.color.set(color);
    this.blastPeak = peak;
    this.blastDur = dur;
    this.blastT = 0;
  }

  decal(point: Vector3, normal: Vector3): void {
    const d = this.decals[this.decalIdx];
    this.decalIdx = (this.decalIdx + 1) % DECALS;
    this.q.setFromUnitVectors(this.up, normal);
    const rot = new Quaternion().setFromAxisAngle(this.up, Math.random() * Math.PI * 2);
    this.q.multiply(rot);
    const sc = 0.7 + Math.random() * 0.5;
    this.tmp.copy(point).addScaledVector(normal, 0.003);
    d.matrix.compose(this.tmp, this.q, this.s.set(sc, sc, sc));
    d.matrixWorldNeedsUpdate = true;
    d.visible = true;
  }

  sparksAt(point: Vector3, normal: Vector3, count = 8): void {
    for (let n = 0; n < count; n++) {
      const i = this.sparkIdx;
      this.sparkIdx = (this.sparkIdx + 1) % SPARKS;
      this.sparkPos[i].copy(point).addScaledVector(normal, 0.01);
      const v = this.sparkVel[i]
        .set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5)
        .multiplyScalar(2.2)
        .addScaledVector(normal, 1.5 + Math.random() * 2.5);
      v.multiplyScalar(0.8 + Math.random());
      this.sparkLife[i] = 0.12 + Math.random() * 0.22;
    }
  }

  update(dt: number): void {
    // muzzle (skip decay on the frame it was triggered so low frame rates still show it)
    if (this.fresh) {
      this.fresh = false;
    } else {
      if (this.flash.visible) {
        this.flashT += dt;
        if (this.flashT > this.flashDur) this.flash.visible = false;
      }
      if (this.muzzlePeak > 0) {
        this.muzzlePeak *= Math.exp(-dt * 40);
        if (this.muzzlePeak < 0.02) this.muzzlePeak = 0;
      }
    }
    this.muzzleLight.intensity = this.muzzlePeak;
    // blast
    if (this.blastPeak > 0) {
      this.blastT += dt;
      const k = Math.max(0, 1 - this.blastT / this.blastDur);
      this.blastLight.intensity = this.blastPeak * k * k;
      if (k <= 0) this.blastPeak = 0;
    } else this.blastLight.intensity = 0;

    // sparks
    let any = false;
    for (let i = 0; i < SPARKS; i++) {
      if (this.sparkLife[i] <= 0) continue;
      any = true;
      this.sparkLife[i] -= dt;
      const v = this.sparkVel[i];
      v.y -= 9.81 * dt;
      this.sparkPos[i].addScaledVector(v, dt);
      if (this.sparkLife[i] <= 0) {
        this.m4.makeScale(0, 0, 0);
      } else {
        this.tmp.copy(v).normalize();
        this.q.setFromUnitVectors(this.up, this.tmp);
        const len = Math.min(1.5, v.length() * 0.25) * Math.min(1, this.sparkLife[i] * 8);
        this.m4.compose(this.sparkPos[i], this.q, this.s.set(1, 1, len));
      }
      this.sparks.setMatrixAt(i, this.m4);
    }
    if (any) this.sparks.instanceMatrix.needsUpdate = true;
  }

  reset(): void {
    for (const d of this.decals) d.visible = false;
    this.sparkLife.fill(0);
    this.m4.makeScale(0, 0, 0);
    for (let i = 0; i < SPARKS; i++) this.sparks.setMatrixAt(i, this.m4);
    this.sparks.instanceMatrix.needsUpdate = true;
    this.flash.visible = false;
    this.muzzlePeak = this.blastPeak = 0;
    this.muzzleLight.intensity = this.blastLight.intensity = 0;
  }

  dispose(): void {
    this.muzzleLight.removeFromParent();
    this.blastLight.removeFromParent();
    this.flash.removeFromParent();
    this.sparks.removeFromParent();
    this.decals.forEach((d) => d.removeFromParent());
  }
}
