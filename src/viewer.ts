import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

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

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cc, 1.6));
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
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(p.color), roughness: 0.62, metalness: 0.02 });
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
