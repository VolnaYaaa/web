import * as THREE from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import GUI from 'lil-gui';

// ---------- settings (tweak here or in the panel) ----------
const S = {
  pointSize: 1.7,       // base dot size
  sparkle: 1.0,         // strength of bright "sparks" on the face
  saturation: 0.55,     // colour mode: 0 = grey, 1 = full texture colour
  contrast: 1.0,        // darkens clothing, lifts face
  dustAmount: 1.0,      // stray particles around the silhouette
  bloomStrength: 0.75, bloomRadius: 0.5, bloomThreshold: 0.12,
  mouseYaw: 30,         // degrees, head follows the mouse
  mousePitch: 10,
  popupTurn: 45,        // degrees, turn when popup opens
  popupShift: 0.85,     // how far right the avatar moves (scene units)
};

const isMobile = matchMedia('(max-width: 768px), (pointer: coarse)').matches;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const plyUrl = isMobile ? 'assets/avatar_points_mobile.ply' : 'assets/avatar_points_desktop.ply';

// ---------- renderer / scene ----------
const hero = document.getElementById('hero');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
const pr = Math.min(devicePixelRatio, isMobile ? 1.3 : 1.5);
renderer.setPixelRatio(pr);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
hero.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.1, 50);
camera.position.set(0, 0.05, 4.6);

const pivot = new THREE.Group();   // moves right + turns for popup
const head = new THREE.Group();    // follows the mouse
pivot.add(head); scene.add(pivot);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight).multiplyScalar(isMobile ? 0.5 : 1),
  S.bloomStrength, S.bloomRadius, S.bloomThreshold);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------- shaders ----------
const vert = /* glsl */`
uniform float uTime, uSize, uPixelRatio, uMode, uSat, uContrast, uSparkle, uDust, uMotion;
attribute vec3 color;
attribute float aRand, aDust;
attribute vec3 aDir;
varying vec3 vColor;
varying float vAlpha;

vec3 toLinear(vec3 c){ return pow(c, vec3(2.2)); }

void main(){
  vec3 p = position;
  float t = uTime * uMotion;

  // gentle breathing of every point
  p += 0.006 * vec3(sin(t*0.6 + aRand*40.0), cos(t*0.5 + aRand*33.0), sin(t*0.4 + aRand*21.0));

  // dust drifts outward and fades in a loop
  float phase = fract(t*0.045 + aRand);
  float dustFade = 1.0;
  if (aDust > 0.5) {
    p += aDir * (0.02 + phase * 0.32);
    p.y += phase * 0.08;
    dustFade = sin(phase * 3.14159) * uDust;
  }

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  // colour grading
  vec3 c = color;                                   // sRGB 0..1 from PLY
  float L = dot(c, vec3(0.21, 0.72, 0.07));
  float lift = mix(0.22, 1.25, smoothstep(0.05, 0.55, L));
  lift = mix(1.0, lift, uContrast);

  vec3 colourMode = mix(vec3(L), c, uSat) * lift;
  colourMode += vec3(0.0, 0.01, 0.035) * (1.0 - smoothstep(0.1, 0.4, L)); // cool shadows
  vec3 bwMode = vec3(pow(L, 0.85) * lift * 1.05);
  vec3 g = mix(colourMode, bwMode, uMode);

  // sparks: a few bright dots on the light parts
  float spark = step(0.93, aRand) * smoothstep(0.35, 0.6, L);
  float tw = 0.6 + 0.4 * sin(t*2.0 + aRand*80.0);
  g *= 1.0 + spark * tw * 0.9 * uSparkle;

  vColor = toLinear(clamp(g, 0.0, 1.5));
  vAlpha = mix(0.22, 0.9, smoothstep(0.03, 0.6, L)) * dustFade;
  if (aDust > 0.5) vAlpha *= 0.6;

  float s = uSize * mix(0.6, 1.9, L) * (0.7 + 0.6*aRand);
  s *= 1.0 + spark * 1.2 * uSparkle;
  if (aDust > 0.5) s *= 0.8;
  gl_PointSize = s * uPixelRatio * (4.6 / -mv.z);
}`;

const frag = /* glsl */`
varying vec3 vColor;
varying float vAlpha;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.05, d);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
}`;

const uniforms = {
  uTime: { value: 0 }, uSize: { value: S.pointSize }, uPixelRatio: { value: pr },
  uMode: { value: 0 }, uSat: { value: S.saturation }, uContrast: { value: S.contrast },
  uSparkle: { value: S.sparkle }, uDust: { value: S.dustAmount }, uMotion: { value: reduceMotion ? 0.25 : 1 },
};
const material = new THREE.ShaderMaterial({
  uniforms, vertexShader: vert, fragmentShader: frag,
  transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
});

// ---------- load PLY + build dust ----------
new PLYLoader().load(plyUrl, (geo) => {
  const pos = geo.getAttribute('position'), col = geo.getAttribute('color');
  const n = pos.count;
  const dustN = Math.round(n * 0.06);
  const total = n + dustN;

  const P = new Float32Array(total * 3), C = new Float32Array(total * 3);
  const R = new Float32Array(total), D = new Float32Array(total), Dir = new Float32Array(total * 3);
  P.set(pos.array); C.set(col.array);
  for (let i = 0; i < n; i++) R[i] = Math.random();

  // dust: copies of outer points, pushed outward from the bust axis
  let made = 0, guard = 0;
  while (made < dustN && guard++ < dustN * 40) {
    const j = (Math.random() * n) | 0;
    const x = pos.getX(j), y = pos.getY(j), z = pos.getZ(j);
    const r = Math.hypot(x, z * 1.4);
    if (r < 0.32 + Math.random() * 0.25 && y < 0.55) continue;   // keep mostly silhouette points
    const k = n + made;
    let dx = x + (Math.random() - .5) * .3, dy = (Math.random() - .3) * .6, dz = z + (Math.random() - .5) * .3;
    const l = Math.hypot(dx, dy, dz) || 1;
    P[k*3] = x; P[k*3+1] = y; P[k*3+2] = z;
    C[k*3] = col.getX(j); C[k*3+1] = col.getY(j); C[k*3+2] = col.getZ(j);
    Dir[k*3] = dx / l; Dir[k*3+1] = dy / l; Dir[k*3+2] = dz / l;
    R[k] = Math.random(); D[k] = 1; made++;
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.BufferAttribute(C, 3));
  g.setAttribute('aRand', new THREE.BufferAttribute(R, 1));
  g.setAttribute('aDust', new THREE.BufferAttribute(D, 1));
  g.setAttribute('aDir', new THREE.BufferAttribute(Dir, 3));
  g.setDrawRange(0, n + made);
  const points = new THREE.Points(g, material);
  points.frustumCulled = false;
  head.add(points);
  document.getElementById('loading').style.opacity = 0;
});

// ---------- interaction ----------
const mouse = new THREE.Vector2(0, 0);
addEventListener('pointermove', (e) => {
  mouse.x = (e.clientX / innerWidth) * 2 - 1;
  mouse.y = (e.clientY / innerHeight) * 2 - 1;
});
// phones: tilt the device
addEventListener('deviceorientation', (e) => {
  if (e.gamma == null) return;
  mouse.x = THREE.MathUtils.clamp(e.gamma / 30, -1, 1);
  mouse.y = THREE.MathUtils.clamp((e.beta - 45) / 30, -1, 1);
});

let popupOpen = false;
const popup = document.getElementById('popup');
function setPopup(v) {
  popupOpen = v;
  popup.classList.toggle('open', v);
  popup.setAttribute('aria-hidden', String(!v));
  document.getElementById('bPopup').classList.toggle('on', v);
}
document.getElementById('bPopup').onclick = () => setPopup(!popupOpen);
document.getElementById('close').onclick = () => setPopup(false);
addEventListener('keydown', (e) => { if (e.key === 'Escape') setPopup(false); });

let modeTarget = 0;
const bC = document.getElementById('bColor'), bB = document.getElementById('bBW');
bC.onclick = () => { modeTarget = 0; bC.classList.add('on'); bB.classList.remove('on'); };
bB.onclick = () => { modeTarget = 1; bB.classList.add('on'); bC.classList.remove('on'); };

// ---------- tuning panel ----------
const gui = new GUI({ title: 'Настройки' }); gui.close();
gui.add(S, 'pointSize', 0.5, 4, 0.05).name('размер точки').onChange(v => uniforms.uSize.value = v);
gui.add(S, 'sparkle', 0, 2, 0.05).name('искры').onChange(v => uniforms.uSparkle.value = v);
gui.add(S, 'saturation', 0, 1, 0.01).name('насыщенность').onChange(v => uniforms.uSat.value = v);
gui.add(S, 'contrast', 0, 1.5, 0.01).name('контраст').onChange(v => uniforms.uContrast.value = v);
gui.add(S, 'dustAmount', 0, 2, 0.05).name('пыль').onChange(v => uniforms.uDust.value = v);
gui.add(S, 'bloomStrength', 0, 2, 0.01).name('свечение').onChange(v => bloom.strength = v);
gui.add(S, 'bloomRadius', 0, 1, 0.01).name('радиус свечения').onChange(v => bloom.radius = v);
gui.add(S, 'bloomThreshold', 0, 1, 0.01).name('порог свечения').onChange(v => bloom.threshold = v);
gui.add(S, 'mouseYaw', 0, 60, 1).name('поворот за мышью °');
gui.add(S, 'popupTurn', 0, 90, 1).name('поворот с попапом °');
gui.add(S, 'popupShift', 0, 2, 0.01).name('сдвиг с попапом');

// ---------- loop ----------
const clock = new THREE.Clock();
let visible = true;
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(hero);
const rad = THREE.MathUtils.degToRad;
let shift = 0, turn = 0;

function frame() {
  requestAnimationFrame(frame);
  if (!visible) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  uniforms.uTime.value = t;
  uniforms.uMode.value += (modeTarget - uniforms.uMode.value) * Math.min(1, dt * 4);

  // popup: move right and turn toward the panel (on the left)
  const wide = innerWidth / innerHeight;
  const shiftTarget = popupOpen ? S.popupShift * Math.min(1, wide) : 0;
  const turnTarget = popupOpen ? -rad(S.popupTurn) : 0;
  const k = 1 - Math.pow(0.02, dt);        // smooth ease
  shift += (shiftTarget - shift) * k;
  turn += (turnTarget - turn) * k;
  pivot.position.x = shift;
  pivot.rotation.y = turn;

  // head follows the mouse (weaker while popup is open) + slow drift
  const follow = popupOpen ? 0.35 : 1;
  const drift = reduceMotion ? 0 : Math.sin(t * 0.35) * 0.03;
  const yaw = mouse.x * rad(S.mouseYaw) * follow + drift;
  const pitch = mouse.y * rad(S.mousePitch) * follow;
  const kk = 1 - Math.pow(0.04, dt);
  head.rotation.y += (yaw - head.rotation.y) * kk;
  head.rotation.x += (pitch - head.rotation.x) * kk;

  composer.render();
}
frame();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  camera.position.z = innerWidth < innerHeight ? 6.2 : 4.6;
});
if (innerWidth < innerHeight) camera.position.z = 6.2;
