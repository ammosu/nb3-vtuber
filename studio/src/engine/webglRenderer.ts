import type { Live2DPartMeta, ParamValues, RenderOptions, RigManifest } from '../types/live2d';
import { evalBezierPath1D, evalCubicWarpDelta } from './bezierWarp';

interface LoadedPart {
  meta: Live2DPartMeta;
  texture: WebGLTexture;
  vertexBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;
uniform vec2 u_offsetPx;

out vec2 v_uv;

void main() {
  v_uv = a_uv;
  float modelAspect = u_canvasSize.x / u_canvasSize.y;
  float viewAspect = u_viewportSize.x / u_viewportSize.y;

  float scaleX = 1.0;
  float scaleY = 1.0;
  if (viewAspect > modelAspect) {
    scaleX = modelAspect / viewAspect;
  } else {
    scaleY = viewAspect / modelAspect;
  }

  vec2 norm = ((a_pos + u_offsetPx) / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;

  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;
  gl_Position = vec4(fitted, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform sampler2D u_tex;
uniform float u_opacity;
uniform float u_alphaCutoff;
uniform float u_ledGlow;
uniform float u_cheekBlush;
uniform float u_sparkleBoost;
uniform int u_mode; // 0 = normal, 1 = wireframe, 2 = stencil-mask, 3 = cast-shadow

out vec4 outColor;

void main() {
  if (u_mode == 1) {
    outColor = vec4(0.32, 0.78, 1.0, 0.44);
    return;
  }

  vec4 c = texture(u_tex, v_uv);
  if (u_mode == 2) {
    if (c.a < u_alphaCutoff) discard;
    outColor = vec4(1.0);
    return;
  }

  if (c.a <= 0.002) discard;

  // Dynamic anime bangs cast shadow (soft cool-violet skin tint)
  if (u_mode == 3) {
    float sa = c.a * u_opacity;
    vec3 shadowCol = vec3(0.24, 0.19, 0.42);
    outColor = vec4(shadowCol * sa, sa);
    return;
  }

  // Cybernetic cat-ear cyan/neon-lime LED emissive glow
  if (u_ledGlow > 0.001) {
    float cyanMask = smoothstep(0.34, 0.85, c.b) * smoothstep(0.24, 0.75, c.g);
    float limeMask = smoothstep(0.42, 0.85, c.g) * (1.0 - smoothstep(0.35, 0.75, c.r * 0.5));
    c.rgb += vec3(0.08, 0.30, 0.45) * cyanMask * u_ledGlow * 0.7;
    c.rgb += vec3(0.20, 0.46, 0.09) * limeMask * u_ledGlow * 0.7;
    c.rgb = min(c.rgb, vec3(1.0));
  }

  // Glossy Eye Jelly & LangCore Starry specular boost
  if (u_sparkleBoost > 0.001) {
    c.rgb = min(vec3(1.0), c.rgb * (1.0 + u_sparkleBoost * 0.32));
  }

  // Dynamic rosy cheek blush on earless face_base
  if (u_cheekBlush > 0.001) {
    vec2 leftCheek = vec2(0.23, 0.69);
    vec2 rightCheek = vec2(0.77, 0.69);
    float dL = length((v_uv - leftCheek) * vec2(1.0, 1.55));
    float dR = length((v_uv - rightCheek) * vec2(1.0, 1.55));
    float blush = (smoothstep(0.24, 0.02, dL) + smoothstep(0.24, 0.02, dR)) * u_cheekBlush * 0.38;
    c.rgb = mix(c.rgb, vec3(1.0, 0.44, 0.54), clamp(blush, 0.0, 0.48));
  }

  float finalA = c.a * u_opacity;
  outColor = vec4(c.rgb * finalA, finalA);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error(`Failed to load ${url}: ${String(e)}`));
    img.src = url;
  });
}

function rotate2D(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  const dx = x - px;
  const dy = y - py;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private manifest: RigManifest | null = null;
  private poseSel: Record<'L' | 'R', 'rest' | 'mid' | 'flat' | 'wave'> = { L: 'rest', R: 'rest' };
  private gesture: { show: string | null; settle: number } = { show: null, settle: 0 };

  /** 手勢差分（右手）：show = 'peace' | 'thumb' | 'chin' | null；settle = 落定角度（弧度） */
  public setGesture(show: string | null, settle: number): void {
    this.gesture = { show, settle };
  }
  private handShape: Record<'L' | 'R', string | null> = { L: null, R: null };
  private skinOn: Record<'L' | 'R', boolean> = { L: false, R: false };

  /** 鏡頭認到的手形（peace／thumb／null）：只換前臂＋手的圖，手臂照樣跟著追蹤 */
  public setHandShape(L: string | null, R: string | null): void {
    this.handShape = { L, R };
  }

  /**
   * 這一側目前要不要換成手形圖。手形圖是手指朝上畫的，
   * 前臂角度離原圖太遠（例如手垂下還比 V）就換回一般的手，進出角度有遲滯避免閃爍。
   */
  private handSkin(p: ParamValues, manifest: RigManifest, isLeft: boolean): string | null {
    const side = isLeft ? 'L' : 'R';
    const g = this.handShape[side];
    const ga = g ? manifest.gestArm?.[g] : undefined;
    const wa = manifest.waveArm;
    if (!g || !ga || !wa || !this.partMap.has(g + 'Fore_' + side) || (side === 'R' && this.gesture.show)) {
      this.skinOn[side] = false;
      return null;
    }
    const raise = Math.max(-0.3, Math.min(1, isLeft ? p.ParamArmRaiseL : p.ParamArmRaiseR));
    const elbow = isLeft ? p.ParamElbowL : p.ParamElbowR;
    const fore = wa.restUpper + raise * 1.4 + wa.restBend + elbow * 2.45 - this.restStraighten(raise, manifest);
    const d = Math.abs(fore - (ga.upper0 + ga.bend0));
    this.skinOn[side] = d < (this.skinOn[side] ? 1.05 : 0.95);
    return this.skinOn[side] ? g : null;
  }
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private disposed = false;

  private warpDx = new Float32Array(16);
  private warpDy = new Float32Array(16);

  private uCanvasSize: WebGLUniformLocation | null = null;
  private uViewportSize: WebGLUniformLocation | null = null;
  private uZoom: WebGLUniformLocation | null = null;
  private uPan: WebGLUniformLocation | null = null;
  private uOffsetPx: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private uOpacity: WebGLUniformLocation | null = null;
  private uAlphaCutoff: WebGLUniformLocation | null = null;
  private uLedGlow: WebGLUniformLocation | null = null;
  private uCheekBlush: WebGLUniformLocation | null = null;
  private uSparkleBoost: WebGLUniformLocation | null = null;
  private uMode: WebGLUniformLocation | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser.');
    this.gl = gl;
    this.program = createProgram(gl);

    this.uCanvasSize = gl.getUniformLocation(this.program, 'u_canvasSize');
    this.uViewportSize = gl.getUniformLocation(this.program, 'u_viewportSize');
    this.uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    this.uPan = gl.getUniformLocation(this.program, 'u_pan');
    this.uOffsetPx = gl.getUniformLocation(this.program, 'u_offsetPx');
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    this.uAlphaCutoff = gl.getUniformLocation(this.program, 'u_alphaCutoff');
    this.uLedGlow = gl.getUniformLocation(this.program, 'u_ledGlow');
    this.uCheekBlush = gl.getUniformLocation(this.program, 'u_cheekBlush');
    this.uSparkleBoost = gl.getUniformLocation(this.program, 'u_sparkleBoost');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
  }

  public async loadRig(manifest: RigManifest): Promise<void> {
    const gl = this.gl;
    // Cleanly release GPU resources from any previous character before hot-swapping
    for (const old of this.parts) {
      gl.deleteTexture(old.texture);
      gl.deleteBuffer(old.vertexBuffer);
      gl.deleteBuffer(old.uvBuffer);
      gl.deleteBuffer(old.indexBuffer);
      gl.deleteBuffer(old.wireIndexBuffer);
    }
    this.manifest = manifest;
    this.parts = [];
    this.partMap.clear();

    const sorted = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
    const images = await Promise.all(sorted.map((p) => loadImage(p.src)));
    if (this.disposed) return;

    for (let i = 0; i < sorted.length; i++) {
      const meta = sorted[i];
      const img = images[i];

      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);

      const cols = Math.max(2, meta.meshCols);
      const rows = Math.max(2, meta.meshRows);
      const vertCount = (cols + 1) * (rows + 1);
      const basePositions = new Float32Array(vertCount * 2);
      const deformedPositions = new Float32Array(vertCount * 2);
      const uvs = new Float32Array(vertCount * 2);

      let vi = 0;
      for (let r = 0; r <= rows; r++) {
        const v = r / rows;
        const py = meta.bounds.y + v * meta.bounds.h;
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const px = meta.bounds.x + u * meta.bounds.w;
          basePositions[vi] = px;
          basePositions[vi + 1] = py;
          deformedPositions[vi] = px;
          deformedPositions[vi + 1] = py;
          uvs[vi] = u;
          uvs[vi + 1] = v;
          vi += 2;
        }
      }

      const indices: number[] = [];
      const wireIndices: number[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const tl = r * (cols + 1) + c;
          const tr = tl + 1;
          const bl = tl + (cols + 1);
          const br = bl + 1;
          indices.push(tl, bl, tr, tr, bl, br);
          wireIndices.push(tl, tr, tr, br, br, bl, bl, tl, tl, br);
        }
      }

      const vertexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, deformedPositions, gl.DYNAMIC_DRAW);

      const uvBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

      const indexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

      const wireIndexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIndices), gl.STATIC_DRAW);

      const loaded: LoadedPart = {
        meta: { ...meta },
        texture: tex,
        vertexBuffer,
        uvBuffer,
        indexBuffer,
        wireIndexBuffer,
        indexCount: indices.length,
        wireIndexCount: wireIndices.length,
        basePositions,
        deformedPositions,
        uvs,
      };
      this.parts.push(loaded);
      this.partMap.set(meta.id, loaded);
    }
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    for (const p of this.parts) {
      const st = partStates[p.meta.id];
      if (st) {
        p.meta.visible = st.visible;
        p.meta.opacity = st.opacity;
      }
    }
  }

  /**
   * 三組手臂圖（垂下 rest／抬到一半 mid／舉手 wave）的混合權重。
   * 依前臂的絕對角度，在相鄰兩組「圖上原本角度」的中點附近換圖。
   */
  /** 抬手時把垂下那隻手原本的彎度拉直多少（弧度）；raise 0.35 以下不動，0.85 以上全拉直 */
  private restStraighten(raise: number, manifest: RigManifest): number {
    const rb = manifest.waveArm?.restBend ?? 0;
    const k = Math.max(0, Math.min(1, (raise - 0.35) / 0.5));
    return rb * k * k * (3 - 2 * k);
  }

  private poseWeights(p: ParamValues, manifest: RigManifest, isLeft: boolean): { rest: number; mid: number; flat: number; wave: number } {
    const wa = manifest.waveArm;
    const raise = Math.max(-0.3, Math.min(1, isLeft ? p.ParamArmRaiseL : p.ParamArmRaiseR));
    const elbow = isLeft ? p.ParamElbowL : p.ParamElbowR;
    const out = { rest: 1, mid: 0, flat: 0, wave: 0 };
    if (!wa) return out;
    const fore = wa.restUpper + raise * 1.4 + wa.restBend + elbow * 2.45 - this.restStraighten(raise, manifest);
    const sets: { key: 'rest' | 'mid' | 'flat' | 'wave'; F: number }[] = [{ key: 'rest', F: wa.restUpper + wa.restBend }];
    const ma = manifest.midArm;
    const fa = manifest.flatArm;
    // 前臂水平時有兩組：上臂垂著（mid，手肘彎在腰邊）／上臂抬高（flat，整隻手平舉、手掌朝下），依抬手高度二選一（有遲滯）
    const side0 = isLeft ? 'L' : 'R';
    const useFlat = !!fa && this.partMap.has(isLeft ? 'flatFore_L' : 'flatFore_R') &&
      (this.poseSel[side0] === 'flat' ? raise > 0.45 : raise > 0.55);
    if (useFlat && fa) sets.push({ key: 'flat', F: fa.upper0 + fa.bend0 });
    else if (ma && this.partMap.has(isLeft ? 'midFore_L' : 'midFore_R')) sets.push({ key: 'mid', F: ma.upper0 + ma.bend0 });
    if (this.partMap.has(isLeft ? 'waveFore_L' : 'waveFore_R')) sets.push({ key: 'wave', F: wa.upper0 + wa.bend0 });
    sets.sort((a, b) => a.F - b.F);
    // 硬切換＋遲滯：任何時候只畫一組（半透明交疊會看到殘影），角度在交界附近抖動也不會來回閃
    const hyst = 0.06;
    const side = isLeft ? 'L' : 'R';
    let idx = Math.max(0, sets.findIndex((x) => x.key === this.poseSel[side]));
    while (idx + 1 < sets.length && fore > (sets[idx].F + sets[idx + 1].F) / 2 + hyst) idx++;
    while (idx > 0 && fore < (sets[idx - 1].F + sets[idx].F) / 2 - hyst) idx--;
    this.poseSel[side] = sets[idx].key;
    out.rest = 0;
    out[sets[idx].key] = 1;
    return out;
  }

  private deformPart(
    part: LoadedPart,
    p: ParamValues,
    manifest: RigManifest,
    timeSec: number
  ): { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number } {
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;
    const id = part.meta.id;

    const ax = p.ParamAngleX / 30;
    const ay = p.ParamAngleY / 30;
    const azRad = (p.ParamAngleZ * Math.PI) / 180;
    const bx = p.ParamBodyAngleX / 15;
    const by = p.ParamBodyAngleY / 10;
    const bzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    const breath = p.ParamBreath;

    const bodyPivotX = W * 0.5;
    const bodyPivotY = H * 0.88;
    const neckBase0X = W * 0.5;
    const neckBase0Y = manifest.neckBaseY ?? 412; // anatomical collarbone / turtleneck top (rig.json 可覆寫)
    const headBase0X = manifest.headPivot[0] * W;
    const headBase0Y = manifest.headPivot[1] * H; // 368: chin / skull-base joint

    // ------------------------------------------------------------------
    // 1. UNIFIED BODY FORWARD KINEMATICS (shared identically by body_inner,
    //    jacket_torso, skirt_pleated, arms, straps, neckBase & head!)
    // ------------------------------------------------------------------
    const calcUpperW = (canvasY: number): number =>
      Math.max(0, Math.min(1.05, (bodyPivotY - canvasY) / (bodyPivotY - headBase0Y)));

    const evalBodyPoint = (
      xIn: number,
      yIn: number,
      depthParallax = 1.0,
      applyBreathLift = true
    ): [number, number] => {
      const uw = calcUpperW(yIn);
      let nx = xIn + bx * 16 * uw * depthParallax;
      let ny = yIn - by * 8.5 * uw * depthParallax - (applyBreathLift ? breath * 7.2 * uw : 0);
      const relX = nx - bodyPivotX;
      nx = bodyPivotX + relX * (1 - Math.abs(bx) * 0.05 * uw);
      const rollTheta = bzRad * 0.52 * Math.min(1, 0.32 + 0.68 * uw);
      return rotate2D(nx, ny, bodyPivotX, bodyPivotY, rollTheta);
    };

    // Exact live position & roll of the Neck Base (collarbone / turtleneck top)
    const [liveNeckBaseX, liveNeckBaseY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
    const neckBaseUW = calcUpperW(neckBase0Y);
    const liveBodyRollAtNeck = bzRad * 0.52 * Math.min(1, 0.32 + 0.68 * neckBaseUW);

    // ------------------------------------------------------------------
    // 2. TWO-TIER NECK → HEAD FORWARD KINEMATICS
    //    Neck takes 32% of Head Z Roll + smooth X follow + Y throat stretch.
    //    Head pivots strictly at the live top of the neck -> 0.00px detachment!
    // ------------------------------------------------------------------
    const neckRoll = azRad * 0.32;
    const neckFollowX = ax * 6.5;
    const neckLenScale = 1 + ay * 0.14;
    const neckVecX = headBase0X - neckBase0X + neckFollowX;
    const neckVecY = (headBase0Y - neckBase0Y) * neckLenScale;
    const [liveHeadPivotX, liveHeadPivotY] = rotate2D(
      liveNeckBaseX + neckVecX,
      liveNeckBaseY + neckVecY,
      liveNeckBaseX,
      liveNeckBaseY,
      liveBodyRollAtNeck + neckRoll
    );
    const totalHeadRoll = liveBodyRollAtNeck + azRad * 0.78;

    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const b = part.meta.bounds;

    let opacity = part.meta.opacity;
    // 手臂差分：前臂舉過水平後，從「垂下的手」換成 NB3 畫的「舉手、手掌朝前」那組
    const GEST = ['peace', 'thumb', 'chin'];
    const gName = GEST.find((g) => id.startsWith(g + 'Upper') || id.startsWith(g + 'Fore'));
    if (gName) {
      const fixed = this.gesture.show === gName && id.endsWith('_R') && this.partMap.has(gName + 'Fore_R');
      const skin = id.includes('Fore') && this.handSkin(p, manifest, id.endsWith('_L')) === gName;
      opacity *= fixed || skin ? 1 : 0;
    } else if (this.gesture.show && this.partMap.has(this.gesture.show + 'Fore_R') && id.endsWith('_R') &&
      (id.startsWith('wave') || id.startsWith('mid') || id.startsWith('flat') || id.startsWith('arm_') || id.startsWith('forearm_'))) {
      opacity = 0;
    } else if (id.startsWith('wave') || id.startsWith('mid') || id.startsWith('flat') || id.startsWith('arm_') || id.startsWith('forearm_')) {
      const w = this.poseWeights(p, manifest, id.endsWith('_L'));
      // 上臂三組共用垂下那隻（差分的上臂常被畫成貼著身體，換圖時會像突然變小）；差分只換前臂與手掌
      if (id.startsWith('arm_')) opacity *= 1;
      else if (id.includes('Upper')) opacity = 0;
      else if (this.handSkin(p, manifest, id.endsWith('_L'))) opacity = 0; // 這隻手換成手形圖了
      else opacity *= id.startsWith('wave') ? w.wave : id.startsWith('mid') ? w.mid : id.startsWith('flat') ? w.flat : w.rest;
    }
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;

    const openL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    const openR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    const smileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    const smileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    const starry = Math.max(0, Math.min(1, p.ParamEyeStarry));
    const mouthOpen = Math.max(0, Math.min(1, p.ParamMouthOpenY));
    const mouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm));
    const mouthFunnel = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    const mouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker));
    const mouthX = Math.max(-1, Math.min(1, p.ParamMouthX));
    const cheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));

    const closedFactorL = Math.max(
      openL < 0.32 ? (0.32 - openL) / 0.32 : 0,
      smileL > 0.76 && openL < 0.45 ? (smileL - 0.76) / 0.24 : 0
    );
    const closedFactorR = Math.max(
      openR < 0.32 ? (0.32 - openR) / 0.32 : 0,
      smileR > 0.76 && openR < 0.45 ? (smileR - 0.76) / 0.24 : 0
    );

    if (id === 'eye_L_closed') opacity *= Math.min(1, closedFactorL);
    if (id === 'eye_R_closed') opacity *= Math.min(1, closedFactorR);
    if (
      id === 'eye_L_sclera' ||
      id === 'eye_L_iris' ||
      id === 'eye_L_highlight_main' ||
      id === 'eye_L_highlight_sub' ||
      id === 'eye_L_lashes_upper' ||
      id === 'eye_L_lashes_lower'
    ) {
      opacity *= Math.max(0, 1 - closedFactorL * 1.15);
    }
    if (
      id === 'eye_R_sclera' ||
      id === 'eye_R_iris' ||
      id === 'eye_R_highlight_main' ||
      id === 'eye_R_highlight_sub' ||
      id === 'eye_R_lashes_upper' ||
      id === 'eye_R_lashes_lower'
    ) {
      opacity *= Math.max(0, 1 - closedFactorR * 1.15);
    }
    if (id === 'eye_L_starry') opacity *= starry * Math.max(0, 1 - closedFactorL * 1.2);
    if (id === 'eye_R_starry') opacity *= starry * Math.max(0, 1 - closedFactorR * 1.2);
    if (id === 'eye_L_crease') opacity *= Math.max(0.28, 1 - closedFactorL * 0.7);
    if (id === 'eye_R_crease') opacity *= Math.max(0.28, 1 - closedFactorR * 0.7);

    // Commercial 3-Mode Mouth Crossfade:
    // 1. mouth_closed (when mouthOpen near 0)
    // 2. mouth_pout (NB3 hand-drawn cute rounded O/U mouth when pucker or funnel dominates!)
    // 3. mouth_cavity + tongue + teeth + lip_open (5-layer Stencil A/I/E open smile!)
    // Narrow smoothstep window: the open mouth and the O mouth have different shapes,
    // so a long 50/50 crossfade reads as a double image. Switch quickly instead.
    const poutScore = Math.max((mouthPucker - 0.30) * 2.2, (mouthFunnel - 0.42) * 2.1);
    const poutT = Math.max(0, Math.min(1, (poutScore - 0.4) / 0.25));
    const poutBlend = poutT * poutT * (3 - 2 * poutT);
    // Clean deadzone at mouthOpen <= 0.06 so closed mouth NEVER leaks a phantom open-mouth smudge
    const openAlpha = Math.max(0, Math.min(1, (mouthOpen - 0.06) * 6.5));

    if (id === 'mouth_closed') opacity *= Math.max(0, Math.min(1, 1 - (mouthOpen - 0.04) * 7.0));
    if (id === 'mouth_pout') opacity *= openAlpha * poutBlend;
    if (
      id === 'mouth_cavity' ||
      id === 'mouth_tongue' ||
      id === 'mouth_teeth' ||
      id === 'mouth_lip_open'
    ) {
      opacity *= openAlpha * (1 - poutBlend);
    }
    if (id === 'mouth_teeth') {
      opacity *= Math.max(0.18, 1 - mouthPucker * 0.65 - mouthFunnel * 0.35);
    }

    if (id === 'cat_ear_L' || id === 'cat_ear_R') {
      ledGlow = Math.max(0, (p.ParamCatEarGlow - 0.45) * 0.95);
    }
    if (id === 'butterfly_L' || id === 'butterfly_R') {
      sparkleBoost = 0.25 + (smileL + smileR) * 0.2 + Math.abs(p.ParamCatEarBounce) * 0.35;
    }
    if (id === 'face_base') cheekBlush = Math.max(0, p.ParamCheek);
    if (id.includes('highlight_main') || id.includes('highlight_sub') || id.includes('starry')) {
      sparkleBoost = 0.7 + (smileL + smileR) * 0.35 + starry * 0.45;
    }
    if (id === 'neck_shadow') {
      opacity *= Math.max(0.35, Math.min(1.0, 0.72 - ay * 0.35));
    }

    // Helper: 2.5D head-space transform anchored strictly to (liveHeadPivotX, liveHeadPivotY)
    // Uses balanced commercial Cubism parallax (no artificial linear tilt-shear that slants eyes!)
    const applyHeadTransform = (
      x: number,
      y: number,
      depthParallaxX: number,
      depthParallaxY: number,
      perspScale = 0.055
    ): [number, number] => {
      // Local coordinates relative to skull/chin pivot (headBase0X, headBase0Y)
      let rx = x - headBase0X + ax * 14.5 * depthParallaxX;
      let ry = y - headBase0Y - ay * 10.5 * depthParallaxY;

      // Clean symmetric 3D horizontal foreshortening (eyes stay strictly level on pitch!)
      const shrinkX = 1 - Math.abs(ax) * perspScale;
      // Subtle symmetric cylindrical curve on pitch (both left & right curve equally, zero slant!)
      const symCurveY = -Math.pow(rx / 180, 2) * ay * 2.2 * depthParallaxX;
      rx = rx * shrinkX;
      ry = ry + symCurveY;

      // Rotate around the EXACT live skull-base joint at top of neck (0.00px disconnect!)
      const [rotX, rotY] = rotate2D(rx, ry, 0, 0, totalHeadRoll);
      return [liveHeadPivotX + rotX, liveHeadPivotY + rotY];
    };

    // Helper: 3-tier anatomical neck deformation (manifest-driven collar Y so every character aligns seamlessly!)
    const neckCollarY = neckBase0Y + 8;
    const applyNeckDeform = (xIn: number, yIn: number): [number, number] => {
      // neckT = 0 at neck/collar base, 1.0 at chin joint, up to 1.4 on hidden upper overlap tab
      const neckSpan = Math.max(24, neckCollarY - headBase0Y);
      const neckT = Math.max(0, Math.min(1.4, (neckCollarY - yIn) / neckSpan));
      if (neckT <= 0.0001) {
        return evalBodyPoint(xIn, yIn, 1.0, true);
      }
      const clampedT = Math.min(1, neckT);
      const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
      const overTab = Math.max(0, neckT - 1); // 0..0.4 hidden tab behind chin

      // Local vector from anatomical neck base (432, 412)
      let lx = xIn - neckBase0X;
      let ly = yIn - neckBase0Y;

      // Slightly taper hidden top tab width on extreme head turns so corners never poke past cheek
      const tabTaper = 1 - overTab * (0.14 + Math.abs(ax) * 0.16);
      lx *= tabTaper;

      // Vertical stretch on look-up / compression on look-down
      ly *= 1 + ay * 0.14 * clampedT;

      // Smooth cervical lateral lean following Head AngleX
      lx += neckFollowX * smoothW;

      // Two-tier cervical bend: mid-neck bends 32% of AngleZ, upper hidden tab follows smoothly toward Head Z
      const localBend = neckRoll * smoothW + (azRad * 0.36) * overTab;
      const [bxLocal, byLocal] = rotate2D(lx, ly, 0, 0, localBend);

      // Transform the bent neck point through the EXACT unified body FK
      const [rootX, rootY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
      const [finalDx, finalDy] = rotate2D(bxLocal, byLocal, 0, 0, liveBodyRollAtNeck);
      return [rootX + finalDx, rootY + finalDy];
    };

    // Precompute 4x4 Cubic Bezier Warp Grids for face_base, back_hair & skirt_pleated!
    if (id === 'face_base') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const puffX = cheekPuff * 12.0;
      const jawDrop = mouthOpen * 5.8;
      const turnCheek = ax * 6.2;
      // Row 2 (mid-cheeks)
      this.warpDx[8] = -puffX + turnCheek * 0.65;
      this.warpDx[9] = -puffX * 0.3 + turnCheek;
      this.warpDx[10] = puffX * 0.3 + turnCheek;
      this.warpDx[11] = puffX + turnCheek * 0.65;
      this.warpDy[8] = cheekPuff * 2.5;
      this.warpDy[11] = cheekPuff * 2.5;
      // Row 3 (chin tip anchored tightly near neck pivot so chin never slides off throat!)
      this.warpDx[12] = -puffX * 0.4 + turnCheek * 0.22;
      this.warpDx[13] = turnCheek * 0.18;
      this.warpDx[14] = turnCheek * 0.18;
      this.warpDx[15] = puffX * 0.4 + turnCheek * 0.22;
      this.warpDy[13] = jawDrop;
      this.warpDy[14] = jawDrop;
    } else if (id === 'back_hair') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const s1 = p.ParamHairBack1 * 19;
      const s2 = p.ParamHairBack2 * 36;
      const breathSpread = breath * 5.2;
      for (let c = 0; c < 4; c++) {
        const side = (c - 1.5) / 1.5;
        this.warpDx[4 + c] = s1 * 0.5;
        this.warpDx[8 + c] = s1 * 0.95 + side * breathSpread * 0.5;
        this.warpDx[12 + c] = s2 + side * breathSpread;
        this.warpDy[8 + c] = -Math.abs(s1) * 0.14;
        this.warpDy[12 + c] = -Math.abs(s2) * 0.19;
      }
    } else if (id === 'skirt_pleated') {
      // Independent Pleated Skirt 4x4 Cubic Bezier Cloth Deformer!
      // Row 0 = waist belt (locked to body), Row 1..3 = progressively billowing pleats!
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const sway1 = p.ParamSkirtSway * 16;
      const sway2 = p.ParamSkirtSway * 34;
      const flare = Math.abs(p.ParamSkirtSway) * 15 + breath * 4.0;
      for (let c = 0; c < 4; c++) {
        const side = (c - 1.5) / 1.5; // -1..1
        this.warpDx[4 + c] = sway1 * 0.45 + side * flare * 0.25;
        this.warpDx[8 + c] = sway1 * 0.95 + side * flare * 0.65;
        this.warpDx[12 + c] = sway2 + side * flare;
        this.warpDy[8 + c] = -Math.abs(sway1) * 0.12 - side * p.ParamSkirtSway * 3.5;
        this.warpDy[12 + c] = -Math.abs(sway2) * 0.18 - side * p.ParamSkirtSway * 6.0;
      }
    }

    const mouthScaleX =
      0.86 + mouthForm * 0.28 - mouthFunnel * 0.32 - mouthPucker * 0.38;
    const mouthScaleY =
      0.24 + mouthOpen * 0.92 + mouthFunnel * 0.24 - mouthPucker * 0.16;
    const mouthShiftX = mouthX * 7.5;

    // 外套肩膀蒙皮用：兩側肩膀支點與抬手角度（只取往外抬的部分，0.85 倍讓布料比手臂慢一點）
    const shoulderSkin: { x: number; y: number; out: number; rad: number }[] = [];
    if (id === 'jacket_torso') {
      for (const isL of [false, true]) {
        const ap = this.partMap.get(isL ? 'arm_L' : 'arm_R')?.meta.pivot;
        const raise = Math.max(0, Math.min(1, isL ? p.ParamArmRaiseL : p.ParamArmRaiseR));
        if (ap && raise > 0.01) shoulderSkin.push({ x: ap[0] * W, y: ap[1] * H, out: isL ? -1 : 1, rad: raise * 1.4 * (isL ? -1 : 1) * 0.85 });
      }
    }
    const smooth01 = (t: number) => {
      const k = Math.max(0, Math.min(1, t));
      return k * k * (3 - 2 * k);
    };

    for (let i = 0; i < base.length; i += 2) {
      const bx0 = base[i];
      const by0 = base[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      let x = bx0;
      let y = by0;

      if (id === 'body_inner') {
        if (by0 < neckCollarY) {
          // 3-tier anatomical neck deformation seamlessly bridging torso -> skull joint!
          [x, y] = applyNeckDeform(x, y);
        } else {
          const chestBell = Math.sin(Math.min(1, Math.max(0, (by0 - neckCollarY) / 240)) * Math.PI);
          x += (u - 0.5) * chestBell * breath * 4.8;
          [x, y] = evalBodyPoint(x, y, 1.0, true);
        }
      } else if (id === 'jacket_torso') {
        const lapelSpread = (u - 0.5) * (breath * 7.8 + Math.abs(bx) * 3.5) * (0.35 + v * 0.65);
        const hemFloat = p.ParamSkirtSway * 7.0 * Math.pow(v, 1.5);
        x += lapelSpread + hemFloat;
        // 抬手時外套肩膀跟著手臂轉（像骨架蒙皮）：肩線順著接到袖子上緣，不會留一塊鼓起的肩膀
        for (const sh of shoulderSkin) {
          const o = (sh.x - bx0) * sh.out; // 往外為正
          const t = by0 - sh.y;
          // 只帶肩膀支點「外側、齊高或以下」那塊（蓋在上臂上的外套側片）；支點以上的肩頂不動，否則會往脖子那邊轉、露出底下的 T 恤
          const w = smooth01((o + 15) / 55) * smooth01((t + 25) / 45) * (1 - smooth01((t - 40) / 110));
          if (w > 1e-3) [x, y] = rotate2D(x, y, sh.x, sh.y, sh.rad * w);
        }
        [x, y] = evalBodyPoint(x, y, 1.1, true);
      } else if (id === 'skirt_pleated') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        [x, y] = evalBodyPoint(x, y, 1.05, true);
      } else if (id === 'strap_R' || id === 'strap_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const isLeft = id === 'strap_L';
        const tipPow = Math.pow(v, 1.55);
        x += p.ParamRibbonSway * 22 * tipPow + (isLeft ? 1 : -1) * breath * 2.2 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 4.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.12);
        [x, y] = evalBodyPoint(x, y, 1.14, true);
      } else if (id === 'hip_pouch_ribbon_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const pouchWeight = Math.min(1, v / 0.42);
        const ribbonExtra = Math.pow(Math.max(0, (v - 0.32) / 0.68), 1.45);
        x += p.ParamSkirtSway * 14 * pouchWeight + p.ParamRibbonSway * 32 * ribbonExtra;
        y -= Math.abs(p.ParamRibbonSway) * 5.5 * ribbonExtra;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamSkirtSway * 0.08 + p.ParamRibbonSway * 0.09);
        [x, y] = evalBodyPoint(x, y, 1.12, true);
      } else if (id === 'waist_ribbon') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const midW = Math.sin(v * Math.PI * 0.85);
        const tipPow = Math.pow(Math.max(0, (v - 0.16) / 0.84), 1.45);
        x += p.ParamSkirtSway * 16 * midW + p.ParamRibbonSway * 38 * tipPow + breath * 3.0 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 7.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamSkirtSway * 0.06 + p.ParamRibbonSway * 0.13);
        [x, y] = evalBodyPoint(x, y, 1.09, true);
      } else if (id === 'ribbon_R') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.35);
        x += Math.sin(v * Math.PI) * p.ParamSkirtSway * 10 + p.ParamRibbonSway * 34 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 6.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamRibbonSway * 0.16);
        [x, y] = evalBodyPoint(x, y, 0.96, true);
      } else if (/^(peace|thumb|chin)(Upper|Fore)_R$/.test(id) && this.gesture.show === id.replace(/(Upper|Fore)_R$/, '')) {
        // 手勢差分：整隻手臂跟著身體走，前臂繞手肘做一點「落定」
        const g = id.replace(/(Upper|Fore)_R$/, '');
        const up = this.partMap.get(g + 'Upper_R');
        const shX = (up ?? part).meta.pivot[0] * W;
        const shY = (up ?? part).meta.pivot[1] * H;
        if (id.includes('Fore') && Math.abs(this.gesture.settle) > 1e-4) {
          [x, y] = rotate2D(x, y, part.meta.pivot[0] * W, part.meta.pivot[1] * H, this.gesture.settle);
        }
        [x, y] = rotate2D(x, y, shX, shY, (breath - 0.5) * 0.012);
        const [liveShX, liveShY] = evalBodyPoint(shX, shY, 1.0, true);
        const shRoll = bzRad * 0.52 * Math.min(1, 0.32 + 0.68 * calcUpperW(shY));
        const [rx, ry] = rotate2D(x - shX, y - shY, 0, 0, shRoll);
        x = liveShX + rx;
        y = liveShY + ry;
      } else if (id === 'arm_R' || id === 'arm_L' || id === 'forearm_R' || id === 'forearm_L' || id.startsWith('wave') || id.startsWith('mid') || id.startsWith('flat') || /^(peace|thumb)Fore_[LR]$/.test(id)) {
        const isLeft = id.endsWith('_L');
        // 手形圖（比 V／比讚）跟揮手差分一樣：接在垂下那隻手的手肘上，跟著追蹤的角度轉
        const gP = /^(peace|thumb)Fore/.exec(id)?.[1];
        const P = gP ?? (id.startsWith('wave') ? 'wave' : id.startsWith('mid') ? 'mid' : id.startsWith('flat') ? 'flat' : '');
        const isWave = P !== '';
        const sfx = isLeft ? '_L' : '_R';
        const isHand = isWave && id.startsWith(P + 'Hand');
        const isFore = id.startsWith('forearm') || (isWave && id.startsWith(P + 'Fore')) || isHand;
        // 前臂的 pivot 是手肘；肩膀 pivot 取同側上臂（差分用自己的上臂）
        // 肩膀一律用垂下那隻手的上臂；差分的前臂／手掌接到它的手肘上
        const upper = isFore || isWave ? this.partMap.get('arm' + sfx) : part;
        const elbowPart = isHand ? this.partMap.get(P + 'Fore' + sfx) : part;
        const restElbow = this.partMap.get('forearm' + sfx)?.meta.pivot;
        const shoulderX = (upper ?? part).meta.pivot[0] * W;
        const shoulderY = (upper ?? part).meta.pivot[1] * H;
        const armParam = isLeft ? p.ParamArmL : p.ParamArmR;
        const sideSign = isLeft ? -1 : 1; // 角色右手（畫面左）正角度＝往外抬
        // 抬手：上臂繞肩膀往外最多約 80°；彎手肘：前臂繞手肘往上最多約 140°
        const raise = Math.max(-0.3, Math.min(1, isLeft ? p.ParamArmRaiseL : p.ParamArmRaiseR));
        const elbow = isLeft ? p.ParamElbowL : p.ParamElbowR;
        const wa = gP ? manifest.gestArm?.[gP] : P === 'mid' ? manifest.midArm : P === 'flat' ? manifest.flatArm : manifest.waveArm;
        // 揮手差分本身已經是舉手的姿勢：只轉「目前角度 − 圖上的角度」
        // 差分前臂：先繞自己的手肘轉到「垂下的上臂＋目前彎曲」該有的角度，再平移到垂下那隻手的手肘
        const raiseRad = raise * 1.4 * sideSign;
        // 垂下那隻手原本就彎約 10°：手臂抬到接近水平時把它拉直，平舉才不會手肘往下垂
        const straighten = this.restStraighten(raise, manifest);
        const elbowRad = (elbow * 2.45 - straighten + (isWave && wa ? wa.restBend - wa.bend0 + wa.restUpper - wa.upper0 : 0)) * sideSign;
        const wristRad = (isLeft ? p.ParamWristL : p.ParamWristR) * 0.5 * sideSign;
        // 手抬起來後，呼吸與裙擺帶動的晃動逐漸減弱
        const swingDamp = 1 - Math.min(1, Math.max(raise, elbow * 0.6)) * 0.85;

        const breathSwing = (breath - 0.5) * 0.048 * (isLeft ? -1 : 1) * swingDamp;
        const physicsSwing = (p.ParamSkirtSway * 0.058 + bzRad * 0.25) * swingDamp;
        const manualSwing = armParam * 0.25 * (isLeft ? -1 : 1);

        const cuffWeight = Math.pow(v, 1.65);
        x += p.ParamRibbonSway * (isFore ? 9.5 : 3.0) * cuffWeight * swingDamp;

        // 平舉那組前臂被 NB3 畫短了：沿圖上的前臂方向，把手肘到袖口那段拉長（手掌只平移、不變形）
        const fa = manifest.flatArm;
        if (P === 'flat' && isFore && fa?.stretchK && fa.stretchFrom !== undefined && fa.stretchTo !== undefined) {
          const ep = part.meta.pivot;
          const F0 = fa.upper0 + fa.bend0;
          const ux = isLeft ? Math.sin(F0) : -Math.sin(F0);
          const uy = Math.cos(F0);
          const t = (x - ep[0] * W) * ux + (y - ep[1] * H) * uy;
          const a0 = fa.stretchFrom, a1 = fa.stretchTo;
          const add = (fa.stretchK - 1) * Math.max(0, Math.min(t, a1) - a0);
          x += ux * add;
          y += uy * add;
        }
        if (isHand && Math.abs(wristRad) > 1e-4) {
          [x, y] = rotate2D(x, y, part.meta.pivot[0] * W, part.meta.pivot[1] * H, wristRad);
        }
        if (isFore && Math.abs(elbowRad) > 1e-4) {
          const ep = (elbowPart ?? part).meta.pivot;
          [x, y] = rotate2D(x, y, ep[0] * W, ep[1] * H, elbowRad);
        }
        if (isWave && restElbow) {
          const ep = (elbowPart ?? part).meta.pivot;
          x += (restElbow[0] - ep[0]) * W;
          y += (restElbow[1] - ep[1]) * H;
        }
        [x, y] = rotate2D(x, y, shoulderX, shoulderY, breathSwing + physicsSwing + manualSwing + raiseRad);
        // Pin shoulder cleanly to exact unified body FK!
        const [liveShX, liveShY] = evalBodyPoint(shoulderX, shoulderY, 1.0, true);
        const shRoll = bzRad * 0.52 * Math.min(1, 0.32 + 0.68 * calcUpperW(shoulderY));
        const [rxArm, ryArm] = rotate2D(x - shoulderX, y - shoulderY, 0, 0, shRoll);
        x = liveShX + rxArm;
        y = liveShY + ryArm;
      } else if (id === 'neck_shadow') {
        // Follows exact 3-tier neck deform + subtle chin cast offset, Stencil-clipped to body_inner!
        [x, y] = applyNeckDeform(x + ax * 4.5, y - ay * 4.5);
      } else if (id === 'twintail_L' || id === 'twintail_R') {
        // Exquisite 3-step coupled S-wave long twin-tail physics anchored at crystal butterfly tie!
        const isLeft = id === 'twintail_L';
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const sideSign = isLeft ? 1 : -1;
        const midW = Math.sin(v * Math.PI * 0.9);
        const tipW = Math.pow(v, 1.65);
        const asym = isLeft ? 1.06 : 0.94;
        // Gravity counter-drape so long twin-tails hang naturally downward when tilting head
        const gravSwing = -azRad * 0.36;
        const sway1 = (p.ParamHairBack1 * 22 + p.ParamHairSide1 * 10) * asym;
        const sway2 = (p.ParamHairBack2 * 48 + p.ParamHairSide2 * 18) * asym;
        const outwardBreath = sideSign * (breath * 5.5 + Math.abs(p.ParamHairBack2) * 8.0) * tipW;
        x += sway1 * midW + sway2 * tipW + outwardBreath;
        y -= Math.abs(sway2) * 0.14 * tipW;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamHairBack1 * 0.11 + gravSwing * Math.min(1, v * 1.4));
        const parallaxX = -0.34 + ax * sideSign * 0.08;
        [x, y] = applyHeadTransform(x, y, parallaxX, -0.22, 0.045);
      } else if (id === 'butterfly_L' || id === 'butterfly_R') {
        const isLeft = id === 'butterfly_L';
        const bPivotX = part.meta.pivot[0] * W;
        const bPivotY = part.meta.pivot[1] * H;
        const sideSign = isLeft ? 1 : -1;
        const flutter = ((smileL + smileR) * 0.5 * 0.1 + p.ParamCatEarBounce * 0.19) * sideSign;
        const wingStretch = 1 + p.ParamCatEarBounce * 0.06;
        x = bPivotX + (x - bPivotX) * wingStretch;
        y = bPivotY + (y - bPivotY) * (1 + Math.abs(p.ParamCatEarBounce) * 0.04);
        [x, y] = rotate2D(x, y, bPivotX, bPivotY, flutter);
        [x, y] = applyHeadTransform(x, y, -0.22, 0.06, 0.05);
      } else if (id === 'back_hair') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        [x, y] = applyHeadTransform(x, y, -0.45, -0.32, 0.04);
      } else if (id === 'cat_ear_L' || id === 'cat_ear_R') {
        const isLeft = id === 'cat_ear_L';
        const earPivotX = part.meta.pivot[0] * W;
        const earPivotY = part.meta.pivot[1] * H;
        const perk = ((smileL + smileR) * 0.5 * 0.12 + p.ParamCatEarBounce * 0.17) * (isLeft ? 1 : -1);
        const squash = 1 + p.ParamCatEarBounce * 0.055;
        y = earPivotY + (y - earPivotY) * squash;
        [x, y] = rotate2D(x, y, earPivotX, earPivotY, perk);

        const sideFactor = isLeft ? 1 : -1;
        x = earPivotX + (x - earPivotX) * (1 + ax * sideFactor * 0.09);
        [x, y] = applyHeadTransform(x, y, -0.14, 0.1, 0.05);
      } else if (id === 'ear_L' || id === 'ear_R') {
        const isLeft = id === 'ear_L';
        const sideSign = isLeft ? 1 : -1;
        const epX = part.meta.pivot[0] * W;
        x = epX + (x - epX) * Math.max(0.62, 1 + ax * sideSign * 0.2);
        [x, y] = applyHeadTransform(x, y, -0.32, -0.18, 0.04);
      } else if (id === 'face_base') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        // Converge parallax near chin (v -> 1.0) so jaw stays seated on neck while mid-face turns smoothly
        const chinLock = 1 - Math.pow(Math.max(0, (v - 0.58) / 0.42), 1.5) * 0.68;
        [x, y] = applyHeadTransform(x, y, 0.42 * chinLock, 0.36 * chinLock, 0.055);
      } else if (id === 'nose') {
        [x, y] = applyHeadTransform(x, y, 0.88, 0.78, 0.04);
      } else if (id === 'eye_L_sclera' || id === 'eye_R_sclera') {
        const isLeft = id === 'eye_L_sclera';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.58;

        const lidScaleY = 0.05 + Math.max(0.04, open) * 0.95;
        y = eyeCy + (y - eyeCy) * lidScaleY;
        if (smile > 0.01 && v > 0.50) {
          const arch = evalBezierPath1D(u, 0, 1.0, 1.0, 0);
          y -= smile * 4.2 * arch * ((v - 0.50) / 0.50);
        }

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.68, 0.05);
      } else if (id === 'eye_L_iris' || id === 'eye_R_iris') {
        const isLeft = id === 'eye_L_iris';
        const open = isLeft ? openL : openR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;

        const gazeX = p.ParamEyeBallX * 9.5 + p.ParamEyeJellyX * 1.2;
        const gazeY = -p.ParamEyeBallY * 6.5 + p.ParamEyeJellyY * 1.0;
        const pupilScale = open > 1.02 ? 1 - (open - 1.02) * 0.20 : 1.0;
        const jellySquashX = 1 + p.ParamEyeJellyX * 0.038 - p.ParamEyeJellyY * 0.028;
        const jellySquashY = 1 - p.ParamEyeJellyX * 0.028 + p.ParamEyeJellyY * 0.042;

        x = eyeCx + (x - eyeCx) * pupilScale * jellySquashX + gazeX;
        y = eyeCy + (y - eyeCy) * pupilScale * jellySquashY + gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.74, 0.69, 0.05);
      } else if (id === 'eye_L_highlight_main' || id === 'eye_R_highlight_main') {
        const isLeft = id === 'eye_L_highlight_main';
        const open = isLeft ? openL : openR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;

        const gazeX = p.ParamEyeBallX * 10.0 + p.ParamEyeJellyX * 3.6;
        const gazeY = -p.ParamEyeBallY * 6.8 + p.ParamEyeJellyY * 3.0;
        const blinkSquishY = 0.68 + Math.min(1, open) * 0.32;
        const blinkSpreadX = 1 + (1 - Math.min(1, open)) * 0.18;

        x = eyeCx + (x - eyeCx) * blinkSpreadX + gazeX;
        y = eyeCy + (y - eyeCy) * blinkSquishY + gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'eye_L_highlight_sub' || id === 'eye_R_highlight_sub') {
        const isLeft = id === 'eye_L_highlight_sub';
        const eyeCx = b.x + b.w * 0.5;
        x += p.ParamEyeBallX * 9.0 - p.ParamEyeJellyX * 1.8;
        y += -p.ParamEyeBallY * 6.0 + p.ParamEyeJellyY * 2.2;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.75, 0.70, 0.05);
      } else if (id === 'eye_L_starry' || id === 'eye_R_starry') {
        const isLeft = id === 'eye_L_starry';
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;
        const twinkle = 0.62 + 0.08 * Math.sin(timeSec * 5.2 + (isLeft ? 0.8 : 0));
        const starRot = Math.sin(timeSec * 2.4 + (isLeft ? 0.5 : 0)) * 0.07;
        const gazeX = p.ParamEyeBallX * 9.6 + p.ParamEyeJellyX * 3.0;
        const gazeY = -p.ParamEyeBallY * 6.5 + p.ParamEyeJellyY * 2.6;

        x = eyeCx + (x - eyeCx) * twinkle;
        y = eyeCy + (y - eyeCy) * twinkle;
        [x, y] = rotate2D(x, y, eyeCx, eyeCy, starRot);
        x += gazeX;
        y += gazeY;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'eye_L_lashes_upper' || id === 'eye_R_lashes_upper') {
        const isLeft = id === 'eye_L_lashes_upper';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;

        const closeAmt = Math.max(0, 1 - open);
        const wideAmt = Math.max(0, open - 1);
        const dropCurve = evalBezierPath1D(u, 0.55, 1.12, 1.12, 0.55);
        y += closeAmt * 18.0 * dropCurve - wideAmt * 4.5 * dropCurve;

        if (smile > 0.01) {
          const smileArc = evalBezierPath1D(u, 0.15, -0.45, -0.45, 0.15);
          y += smile * 3.2 * smileArc;
        }

        const wingWeight = isLeft ? Math.pow(u, 2.2) : Math.pow(1 - u, 2.2);
        y += p.ParamLashWiggle * 3.0 * wingWeight;
        x += p.ParamLashWiggle * 1.1 * wingWeight * (isLeft ? 1 : -1);

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.73, 0.69, 0.05);
      } else if (id === 'eye_L_lashes_lower' || id === 'eye_R_lashes_lower') {
        const isLeft = id === 'eye_L_lashes_lower';
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        // Locked 1:1 to sclera lower arch (-4.2px) so zero iris chop or gap!
        const arch = evalBezierPath1D(u, 0.1, 1.0, 1.0, 0.1);
        y -= smile * 4.2 * arch;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.68, 0.05);
      } else if (id === 'eye_L_crease' || id === 'eye_R_crease') {
        const isLeft = id === 'eye_L_crease';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const closeAmt = Math.max(0, 1 - open);
        const wideAmt = Math.max(0, open - 1);
        const curve = evalBezierPath1D(u, 0.5, 1.08, 1.08, 0.5);
        y += closeAmt * 11.0 * curve - wideAmt * 5.0 * curve - smile * 1.8 * curve;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.74, 0.70, 0.05);
      } else if (id === 'eye_L_closed' || id === 'eye_R_closed') {
        const isLeft = id === 'eye_L_closed';
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const arch = evalBezierPath1D(u, 0.1, 1.1, 1.1, 0.1);
        y += (0.55 - smile) * 6.0 * arch;

        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.73, 0.69, 0.05);
      } else if (id === 'brow_L' || id === 'brow_R') {
        const isLeft = id === 'brow_L';
        const browY = isLeft ? p.ParamBrowLY : p.ParamBrowRY;
        const browAngle = isLeft ? p.ParamBrowLAngle : p.ParamBrowRAngle;
        const browForm = isLeft ? p.ParamBrowLForm : p.ParamBrowRForm;
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;

        const archCurve = evalBezierPath1D(u, -0.3, 1.0, 1.0, -0.3);
        y -= browForm * 3.8 * archCurve;

        const angleRad = browAngle * 0.22 * (isLeft ? -1 : 1);
        [x, y] = rotate2D(x, y, cx, cy, angleRad);
        y -= browY * 10.5;

        [x, y] = applyHeadTransform(x, y, 0.76, 0.74, 0.05);
      } else if (id === 'mouth_closed') {
        const cx = b.x + b.w * 0.5;
        const cornerCurve = evalBezierPath1D(u, 1.0, -0.15, -0.15, 1.0);
        const widthFactor = Math.max(0.45, 0.92 + mouthForm * 0.22 - mouthPucker * 0.36);

        x = cx + (x - cx) * widthFactor + mouthShiftX;
        // 嘴角上揚／下垂幅度依嘴寬放大（原本固定 5 px，短嘴幾乎看不出來）
        y -= mouthForm * Math.max(5.0, b.w * 0.22) * cornerCurve;
        y -= mouthX * (u - 0.5) * 6.0;

        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_pout') {
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;
        const poutScaleX = 0.72 + mouthFunnel * 0.40 - mouthPucker * 0.20;
        const poutScaleY = 0.52 + mouthOpen * 0.68 + mouthFunnel * 0.16 - mouthPucker * 0.14;
        x = cx + (x - cx) * poutScaleX + mouthShiftX * 0.85;
        y = cy + (y - cy) * poutScaleY;
        [x, y] = applyHeadTransform(x, y, 0.77, 0.71, 0.05);
      } else if (id === 'mouth_cavity' || id === 'mouth_lip_open') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.24;
        const cornerLift = evalBezierPath1D(u, 1.0, 0.0, 0.0, 1.0) * (1 - v * 0.65);
        x = cx + (x - cx) * Math.max(0.42, mouthScaleX) + mouthShiftX;
        y = topY + (y - topY) * mouthScaleY - mouthForm * 4.2 * cornerLift;
        y -= mouthX * (u - 0.5) * 4.8;

        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_teeth') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.22;
        x = cx + (x - cx) * Math.max(0.55, mouthScaleX * 0.92) + mouthShiftX * 0.85;
        y = topY + (y - topY) * (0.55 + mouthOpen * 0.45) - mouthForm * 1.5;

        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_tongue') {
        const cx = b.x + b.w * 0.5;
        const topY = b.y + b.h * 0.15;
        x = cx + (x - cx) * Math.max(0.5, mouthScaleX * 0.95) + mouthShiftX * 0.8;
        y = topY + (y - topY) * (0.38 + mouthOpen * 0.8) + mouthOpen * 3.2 + mouthPucker * 2.2;

        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'hair_side_R' || id === 'hair_side_L') {
        const isLeft = id === 'hair_side_L';
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const midW = Math.sin(v * Math.PI * 0.85);
        const tipW = Math.pow(v, 1.75);
        const asym = isLeft ? 1.05 : 0.95;
        const swayX = (p.ParamHairSide1 * 15 * midW + p.ParamHairSide2 * 30 * tipW) * asym;
        const liftY = -Math.abs(p.ParamHairSide2) * 6.0 * tipW;
        x += swayX;
        y += liftY;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamHairSide1 * 0.07);

        const sideSign = isLeft ? 1 : -1;
        const parallaxX = 0.76 + ax * sideSign * 0.12;
        [x, y] = applyHeadTransform(x, y, parallaxX, 0.76, 0.05);
      } else if (id === 'hair_bangs') {
        const tipW = Math.pow(Math.max(0, (v - 0.18) / 0.82), 1.65);
        x += p.ParamHairFront * 15 * tipW;
        y -= Math.abs(p.ParamHairFront) * 2.8 * tipW;
        [x, y] = applyHeadTransform(x, y, 0.88, 0.82, 0.05);
      } else if (id === 'ahoge') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipFlex = 1 - v;
        y = rootY + (y - rootY) * (1 + p.ParamCatEarBounce * 0.085);
        x += p.ParamAhoge * 11 * tipFlex * tipFlex;
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamAhoge * 0.36);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.88, 0.04);
      }

      dst[i] = x;
      dst[i + 1] = y;
    }

    return { opacity, ledGlow, cheekBlush, sparkleBoost };
  }

  private drawPartMesh(
    part: LoadedPart,
    opacity: number,
    ledGlow: number,
    cheekBlush: number,
    sparkleBoost: number,
    mode: 0 | 1 | 2 | 3,
    offsetX = 0,
    offsetY = 0
  ): void {
    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, part.uvBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, part.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
    gl.uniform1f(this.uOpacity, opacity);
    gl.uniform1f(this.uAlphaCutoff, 0.32);
    gl.uniform1f(this.uLedGlow, ledGlow);
    gl.uniform1f(this.uCheekBlush, cheekBlush);
    gl.uniform1f(this.uSparkleBoost, sparkleBoost);
    gl.uniform1i(this.uMode, mode);

    if (mode === 1) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.wireIndexBuffer);
      gl.drawElements(gl.LINES, part.wireIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indexBuffer);
      gl.drawElements(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  private foreFront: Record<'L' | 'R', boolean> = { L: false, R: false };

  /**
   * 手臂的保護：
   * - 前臂最多轉到「朝上再多一點」，不會繞過頭頂、手蓋到臉上（手動滑桿拉到底時會發生）。
   * - 前臂往身體內側彎時，改畫在身體前面，否則整段被外套、裙子擋住，看起來像手斷了。
   */
  private guardArms(params: ParamValues, manifest: RigManifest): ParamValues {
    const wa = manifest.waveArm;
    if (!wa) return params;
    const out = { ...params };
    for (const side of ['L', 'R'] as const) {
      const rk = side === 'L' ? 'ParamArmRaiseL' : 'ParamArmRaiseR';
      const ek = side === 'L' ? 'ParamElbowL' : 'ParamElbowR';
      const raise = Math.max(-0.3, Math.min(1, out[rk]));
      const base = wa.restUpper + raise * 1.4 + wa.restBend - this.restStraighten(raise, manifest);
      const MAX_FORE = 3.35; // 約 190°：前臂朝上、稍微往頭的方向
      out[ek] = Math.min(out[ek], (MAX_FORE - base) / 2.45);
      const fore = base + out[ek] * 2.45;
      // 遲滯：0.05 以下換到前面，0.15 以上換回後面
      this.foreFront[side] = this.foreFront[side] ? fore < 0.15 : fore < 0.05;
    }
    return out;
  }

  public render(rawParams: ParamValues, options: RenderOptions): void {
    const gl = this.gl;
    const manifest = this.manifest;
    if (!manifest || this.parts.length === 0) return;
    const params = this.guardArms(rawParams, manifest);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const displayW = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayW || this.canvas.height !== displayH) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
    }

    gl.viewport(0, 0, displayW, displayH);
    gl.clearStencil(0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
    gl.uniform2f(this.uViewportSize, displayW, displayH);
    gl.uniform1f(this.uZoom, options.zoom);
    gl.uniform2f(this.uPan, options.panX, options.panY);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const timeSec = performance.now() / 1000;
    const states = new Map<
      string,
      { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number }
    >();
    for (const part of this.parts) {
      states.set(part.meta.id, this.deformPart(part, params, manifest, timeSec));
    }

    const axNorm = params.ParamAngleX / 30;
    const bangsPart = this.partMap.get('hair_bangs');

    // 繪製順序：前臂往內彎時，把垂下那組前臂移到外套後面一層（在外套之上、頭髮之下）
    let drawList = this.parts;
    if (this.foreFront.L || this.foreFront.R) {
      const moving = this.parts.filter(
        (q) => (q.meta.id === 'forearm_R' && this.foreFront.R) || (q.meta.id === 'forearm_L' && this.foreFront.L)
      );
      const rest = this.parts.filter((q) => !moving.includes(q));
      const at = rest.findIndex((q) => q.meta.id === 'jacket_torso');
      drawList = at >= 0 ? [...rest.slice(0, at + 1), ...moving, ...rest.slice(at + 1)] : this.parts;
    }

    for (const part of drawList) {
      if (!part.meta.visible) continue;
      const st = states.get(part.meta.id)!;
      if (st.opacity <= 0.004) continue;

      if (part.meta.clipBy) {
        const maskPart = this.partMap.get(part.meta.clipBy);
        const maskState = maskPart ? states.get(maskPart.meta.id) : null;
        if (maskPart && maskPart.meta.visible && maskState && maskState.opacity > 0.01) {
          gl.enable(gl.STENCIL_TEST);
          gl.clear(gl.STENCIL_BUFFER_BIT);
          gl.colorMask(false, false, false, false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          this.drawPartMesh(maskPart, 1, 0, 0, 0, 2);

          gl.colorMask(true, true, true, true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, 0);
          gl.disable(gl.STENCIL_TEST);
        }
      } else {
        this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, 0);
      }

      // Anime Pass 1: Dynamic Forehead Cast Shadow from Bangs (clipped strictly inside face_base!)
      if (part.meta.id === 'face_base' && bangsPart && bangsPart.meta.visible) {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        this.drawPartMesh(bangsPart, (this.manifest?.bangsShadowOpacity ?? 0.2) * bangsPart.meta.opacity, 0, 0, 0, 3, -axNorm * 4.5, this.manifest?.bangsShadowDy ?? 11);
        gl.disable(gl.STENCIL_TEST);
      }

      // Anime Pass 2: Translucent "透眉 & 透眼" Over-Bangs Pass (clipped strictly inside hair_bangs!)
      // Gives authentic Japanese anime expressiveness: eyebrows & upper lash silhouettes softly peek through bangs!
      if (part.meta.id === 'hair_bangs') {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        // Subtle upper eyelashes & eyelid crease peeking through lower bang tips (26% translucency)
        const lashThroughIds = [
          'eye_R_lashes_upper',
          'eye_L_lashes_upper',
          'eye_R_crease',
          'eye_L_crease',
          'eye_R_closed',
          'eye_L_closed',
        ];
        for (const tid of lashThroughIds) {
          const tp = this.partMap.get(tid);
          const tst = tp ? states.get(tid) : null;
          if (tp && tp.meta.visible && tst && tst.opacity > 0.02) {
            this.drawPartMesh(tp, tst.opacity * 0.28, 0, 0, 0, 0);
          }
        }

        // Anime "透眉" eyebrows visibly peeking through bangs (68% crisp translucency)
        for (const bid of ['brow_R', 'brow_L']) {
          const bp = this.partMap.get(bid);
          const bst = bp ? states.get(bid) : null;
          if (bp && bp.meta.visible && bst && bst.opacity > 0.02) {
            this.drawPartMesh(bp, bst.opacity * 0.68, 0, 0, 0, 0);
          }
        }

        gl.disable(gl.STENCIL_TEST);
      }
    }

    if (options.showMeshWireframe) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const part of this.parts) {
        if (!part.meta.visible) continue;
        const st = states.get(part.meta.id)!;
        if (st.opacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 1);
      }
    }
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const p of this.parts) {
      gl.deleteTexture(p.texture);
      gl.deleteBuffer(p.vertexBuffer);
      gl.deleteBuffer(p.uvBuffer);
      gl.deleteBuffer(p.indexBuffer);
      gl.deleteBuffer(p.wireIndexBuffer);
    }
    gl.deleteProgram(this.program);
  }
}
