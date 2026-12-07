import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/** 一般的な FDM の積層ピッチと線幅 (mm) */
const LAYER_HEIGHT = 0.2;
const LINE_WIDTH = 0.42;

/**
 * フィラメントで印刷したプラスチックの見た目。
 * 形状は変えずに法線だけを揺らし、側面には積層の筋、上面には斜めの充填ラインを出す。
 * 模様は部品自身の座標で計算するので、分解表示で持ち上げてもずれない。
 */
function createFilamentMaterial(color: string) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(color),
    roughness: 0.38,
    metalness: 0,
    specularIntensity: 0.5,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLayer = { value: LAYER_HEIGHT };
    shader.uniforms.uLine = { value: LINE_WIDTH };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vObjPos;
varying vec3 vObjNormal;
varying vec3 vViewUp;
varying vec3 vViewAcross;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vObjPos = position;
vObjNormal = normal;
vViewUp = normalize(normalMatrix * vec3(0.0, 0.0, 1.0));
vViewAcross = normalize(normalMatrix * vec3(0.70710678, 0.70710678, 0.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uLayer;
uniform float uLine;
varying vec3 vObjPos;
varying vec3 vObjNormal;
varying vec3 vViewUp;
varying vec3 vViewAcross;
// 丸いビードの断面: 中心で 0、境目に向かって傾きが大きくなる
float beadSlope(float t) {
  float s = fract(t) * 2.0 - 1.0;
  return s / sqrt(max(1.0 - s * s * 0.92, 0.08));
}
// 縞が画素より細かくなる距離では模様を消してモアレを防ぐ
float stripeFade(float t) {
  return 1.0 - smoothstep(0.25, 0.6, fwidth(t));
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 on = normalize(vObjNormal);
  float wall = 1.0 - smoothstep(0.35, 0.75, abs(on.z));
  float top = smoothstep(0.85, 0.98, on.z);
  float tz = vObjPos.z / uLayer;
  float tx = dot(vObjPos.xy, vec2(0.70710678)) / uLine;
  vec3 bump = vViewUp * (beadSlope(tz) * 0.22 * wall * stripeFade(tz))
            + vViewAcross * (beadSlope(tx) * 0.06 * top * stripeFade(tx));
  normal = normalize(normal + bump);
}`,
      );
  };
  return mat;
}

export interface ViewPart {
  key: string;
  color: string;
  positions: Float32Array;
  /** 分解表示のときに持ち上げる量 (mm) */
  lift: number;
}

/** 中央の 3D ビュー。座標は Z-up・mm のまま扱う */
export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private group = new THREE.Group();
  private grid: THREE.GridHelper;
  private meshes: THREE.Mesh[] = [];
  private exploded = false;
  private size = new THREE.Vector3(80, 50, 4);
  private framed = false;

  private host: HTMLElement;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.appendChild(this.renderer.domElement);

    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.screenSpacePanning = true;

    // 映り込み用の室内環境。プラスチックらしいツヤはここから出る
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.22;
    pmrem.dispose();

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cc, 1.3));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(-60, -90, 160);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.radius = 4;
    this.scene.add(key);
    this.scene.add(key.target);
    const rim = new THREE.DirectionalLight(0xffffff, 0.7);
    rim.position.set(80, 120, 60);
    this.scene.add(rim);
    this.keyLight = key;

    // 印刷ベッドに見立てた床
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.ShadowMaterial({ opacity: 0.12 }));
    floor.receiveShadow = true;
    floor.position.z = -0.01;
    this.scene.add(floor);
    this.grid = new THREE.GridHelper(400, 40, 0xc9d1d9, 0xdfe4e9);
    this.grid.rotation.x = Math.PI / 2;
    this.grid.position.z = -0.02;
    this.scene.add(this.grid);

    this.scene.add(this.group);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.resetView();
    const loop = () => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      requestAnimationFrame(loop);
    };
    loop();
  }

  private keyLight: THREE.DirectionalLight;

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setParts(parts: ViewPart[]) {
    for (const m of this.meshes) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      this.group.remove(m);
    }
    this.meshes = parts.map((p) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
      geo.computeVertexNormals();
      const mat = createFilamentMaterial(p.color);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.lift = p.lift;
      mesh.position.z = this.exploded ? p.lift : 0;
      this.group.add(mesh);
      return mesh;
    });
    const box = new THREE.Box3().setFromObject(this.group);
    if (!box.isEmpty()) {
      box.getSize(this.size);
      const ext = Math.max(this.size.x, this.size.y);
      const cam = this.keyLight.shadow.camera;
      cam.left = cam.bottom = -ext;
      cam.right = cam.top = ext;
      cam.updateProjectionMatrix();
      if (!this.framed) {
        this.framed = true;
        this.resetView();
      }
    }
  }

  setExploded(on: boolean) {
    this.exploded = on;
    for (const m of this.meshes) m.position.z = on ? (m.userData.lift as number) : 0;
  }

  /** 斜め上から全体が入るように */
  resetView() {
    const d = this.fitDistance();
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0, -d * 0.62, d * 0.78);
    this.controls.update();
  }

  /** 真上から */
  topView() {
    const d = this.fitDistance();
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0, -0.001, d);
    this.controls.update();
  }

  private fitDistance() {
    const fov = (this.camera.fov * Math.PI) / 180;
    const w = Math.max(this.size.x / Math.max(this.camera.aspect, 0.1), this.size.y, 20);
    return (w * 0.5 * 1.45) / Math.tan(fov / 2) + this.size.z;
  }

  get canvas() {
    return this.renderer.domElement;
  }
}
