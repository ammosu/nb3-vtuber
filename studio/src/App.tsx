import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Sparkles } from 'lucide-react';
import {
  createDefaultParams,
  EXPRESSION_PRESETS,
  STUDIO_CHARACTERS,
  type FaceTrackingConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type RigManifest,
  type StudioCharacter,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelPreset,
} from './types/live2d';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { AudioLipSyncAnalyzer, WebcamFaceTracker } from './engine/faceTracker';
import { ArmController, type ArmSide } from './engine/armControl';
import { GestureController, type GestureName } from './engine/gestureControl';
import { ArmTracker } from './engine/armTracker';
import { HandGestureDetector, type HandShape } from './engine/handGesture';
import { TopToolbar } from './components/TopToolbar';
import { TrackingDock } from './components/TrackingDock';
import { InspectorPanel } from './components/InspectorPanel';
import { MobileStudioChrome, type MobileSheetId } from './components/MobileStudioChrome';
import { useI18n } from './i18n/translations';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1024;
}

/**
 * 直播模式：網址加 ?obs=1
 *   bg=magenta（預設，OBS 色度去背用；薄荷綠頭髮離綠幕太近）／green／blue／transparent（OBS 瀏覽器來源用）／任意色碼如 bg=ff00ff
 *   預設自動開面捕＋追手（hands=0 只開面捕、track=0&hands=0 都不開）、zoom=0.88、y=-0.06（畫面位置）
 * 介面全部隱藏，只留角色；W／Q 揮手快捷鍵照常可用。
 */
const OBS_PARAMS = (() => {
  const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  if (q.get('obs') !== '1') return null;
  const num = (k: string) => {
    const v = parseFloat(q.get(k) ?? '');
    return Number.isFinite(v) ? v : null;
  };
  const bgName = (q.get('bg') ?? 'magenta').toLowerCase();
  const named: Record<string, string> = { magenta: '#ff00ff', green: '#00b140', blue: '#0047bb' };
  const bg =
    bgName === 'transparent'
      ? 'transparent'
      : named[bgName] ?? (/^[0-9a-f]{6}$/.test(bgName) ? `#${bgName}` : '#ff00ff');
  return {
    bg,
    track: q.get('track') !== '0',
    hands: q.get('hands') !== '0',
    zoom: num('zoom'),
    y: num('y'),
  };
})();

export function App() {
  const { t } = useI18n();
  const [activeCharacterId, setActiveCharacterId] = useState<StudioCharacter['id']>('langcore');
  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetId>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [trackingMode, setTrackingMode] = useState<TrackingMode>('cursor');
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: OBS_PARAMS ? (OBS_PARAMS.bg === 'transparent' ? 'transparent' : 'chroma') : 'studio',
    zoom: OBS_PARAMS?.zoom ?? (getIsMobileViewport() ? 1.18 : 0.88),
    panX: 0,
    panY: OBS_PARAMS?.y ?? (getIsMobileViewport() ? -0.02 : -0.06),
  }));

  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>({
    enabled: true,
    hairStiffness: 1.0,
    hairDamping: 0.72,
    eyeJellyIntensity: 1.15,
    clothIntensity: 1.15,
    earBounce: 1.1,
    breathEnabled: true,
    breathSpeed: 1.0,
    breathAmp: 1.0,
    autoBlink: true,
    blinkInterval: 3.4,
    ledPulse: true,
  });

  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>({
    mode: 'cursor',
    mirror: true,
    privacyMode: false,
    smoothing: 0.35,
    headSensitivity: 1.15,
    eyeSensitivity: 1.15,
    mouthSensitivity: 1.15,
    showLandmarks: true,
    audioLipSync: false,
  });

  const [partStates, setPartStates] = useState<Record<string, { visible: boolean; opacity: number }>>({});
  const [uiParams, setUiParams] = useState<ParamValues>(() => createDefaultParams());
  const [renderFps, setRenderFps] = useState(60);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [telemetry, setTelemetry] = useState<TrackingTelemetry>({
    active: false,
    fps: 0,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const armRef = useRef<ArmController>(new ArmController());
  const gestureRef = useRef<GestureController>(new GestureController());
  // 除錯用：直接指定手臂姿勢（__studioDemo.setArmOverride），會取代追手的結果
  const armOverrideRef = useRef<{ L: { raise: number; elbow: number } | null; R: { raise: number; elbow: number } | null }>({ L: null, R: null });
  const armTrackerRef = useRef<ArmTracker>(new ArmTracker());
  const handGestureRef = useRef<HandGestureDetector>(new HandGestureDetector());
  const camGestureOnRef = useRef(false);
  // 手形圖原本畫的手臂角度：鏡頭認到比 V 但手臂沒追到時（手在胸前），就擺這個姿勢
  const shapePoseRef = useRef<Partial<Record<HandShape, { raise: number; elbow: number }>>>({});
  // 除錯用：直接指定手形（__studioDemo.setHandShapeOverride），搭配 setArmOverride 測試
  const shapeOverrideRef = useRef<{ L: HandShape | null; R: HandShape | null }>({ L: null, R: null });
  const [handTracking, setHandTracking] = useState(false);
  const handTrackingRef = useRef(false);
  handTrackingRef.current = handTracking;

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const liveParamsRef = useRef<ParamValues>(createDefaultParams());
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cursorSmoothRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const touchGestureRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    lastTapTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    lastTapTime: 0,
  });

  const sheetAutoOffsetRef = useRef({ panY: 0, zoomAdd: 0 });
  const mockTrackingRef = useRef<{
    enabled: boolean;
    params: Partial<ParamValues>;
    telemetry: TrackingTelemetry;
    landmarks: Array<{ x: number; y: number; z: number }>;
  } | null>(null);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const mobileSheetRef = useRef(mobileSheet);
  mobileSheetRef.current = mobileSheet;
  const trackingModeRef = useRef(trackingMode);
  trackingModeRef.current = trackingMode;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const renderOptionsRef = useRef(renderOptions);
  renderOptionsRef.current = renderOptions;
  const audioActiveRef = useRef(audioActive);
  audioActiveRef.current = audioActive;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 2400);
  }, []);

  // Responsive breakpoint listener (switches cleanly between desktop >=1024px & mobile <1024px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      setRenderOptions((p) => ({
        ...p,
        zoom: e.matches ? 1.18 : 0.88,
        panX: 0,
        panY: e.matches ? -0.02 : -0.06,
      }));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Initialize persistent WebGL2 renderer once
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      trackerRef.current.stop();
      audioRef.current.stop();
    };
  }, []);

  // Keep browser document.title synced with active character & locale
  useEffect(() => {
    document.title = t.charNames[activeCharacterId].studioTitle;
  }, [activeCharacterId, t]);

  // Load or hot-swap active Live2D character rig
  useEffect(() => {
    let cancelled = false;
    const activeChar = STUDIO_CHARACTERS.find((c) => c.id === activeCharacterId) ?? STUDIO_CHARACTERS[0];

    async function loadCharacter() {
      setLoading(true);
      setLoadError(null);
      try {
        // ?model=model_nobag 可換用 public/ 底下其他模型目錄
        const modelDir = new URLSearchParams(location.search).get('model');
        const rigUrl = modelDir && /^[\w-]+$/.test(modelDir) ? `./${modelDir}/rig.json` : activeChar.rigUrl;
        const res = await fetch(rigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: RigManifest = await res.json();
        if (cancelled) return;

        setManifest(data);
        if (data.waveArm) {
          // 揮手停在差分圖本身的角度（上臂稍微再往外一點）
          const wa = data.waveArm;
          // 上臂共用垂下那隻，只稍微往外抬；前臂彎到跟差分圖一樣的絕對角度
          const r = 0.06;
          armRef.current.setWavePose(r, (wa.upper0 + wa.bend0 - wa.restUpper - wa.restBend - r * 1.4) / 2.45);
        }
        for (const g of ['peace', 'thumb'] as const) {
          const ga = data.gestArm?.[g];
          if (ga) shapePoseRef.current[g] = { raise: 0.06, elbow: (ga.upper0 + ga.bend0 - ga.restUpper - ga.restBend - 0.06 * 1.4) / 2.45 };
        }
        if (data.midArm) {
          const ma = data.midArm;
          gestureRef.current.setMidPose(0.06, (ma.upper0 + ma.bend0 - ma.restUpper - ma.restBend - 0.06 * 1.4) / 2.45);
        }
        const initialParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of data.parts) {
          initialParts[p.id] = { visible: p.visible, opacity: p.opacity };
        }
        setPartStates(initialParts);
        physicsRef.current.reset();

        if (rendererRef.current) {
          await rendererRef.current.loadRig(data);
        }
        if (!cancelled) {
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }
    void loadCharacter();
    return () => {
      cancelled = true;
    };
  }, [activeCharacterId]);

  useEffect(() => {
    rendererRef.current?.updatePartState(partStates);
  }, [partStates]);

  // Mouse pointer look-at on desktop (touch devices drive cursorTarget directly from canvas touch handlers)
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -((e.clientY / window.innerHeight) * 2 - 1);
      cursorTargetRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };
    };
    window.addEventListener('pointermove', onPointerMove);
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  // 直播模式：透明背景要讓整頁透明；模型載好後依網址自動開面捕／追手
  useEffect(() => {
    if (!OBS_PARAMS) return;
    document.documentElement.classList.add('obs-page');
    if (OBS_PARAMS.bg === 'transparent') document.documentElement.classList.add('obs-transparent');
  }, []);

  // 揮手快捷鍵：W＝角色右手（畫面左）、Q＝左手；在輸入框裡打字時不觸發
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'w') armRef.current.triggerWave('R', performance.now());
      else if (k === 'q') armRef.current.triggerWave('L', performance.now());
      else if (k === '1') gestureRef.current.trigger('peace', performance.now());
      else if (k === '2') gestureRef.current.trigger('thumb', performance.now());
      else if (k === '3') gestureRef.current.trigger('chin', performance.now());
      else if (k === '4') gestureRef.current.laugh(performance.now());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Optional showcase demo bridge (inert unless explicitly invoked)
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__studioDemo = {
      setArmOverride: (side: 'L' | 'R', pose: { raise: number; elbow: number } | null) => {
        armOverrideRef.current[side] = pose;
      },
      setHandShapeOverride: (side: 'L' | 'R', shape: HandShape | null) => {
        shapeOverrideRef.current[side] = shape;
      },
      getGestureDebug: () => handGestureRef.current.debug,
      setMockTracking: (
        payload: {
          enabled: boolean;
          params?: Partial<ParamValues>;
          telemetry?: TrackingTelemetry;
          landmarks?: Array<{ x: number; y: number; z: number }>;
        } | null
      ) => {
        if (!payload || !payload.enabled) {
          mockTrackingRef.current = null;
          setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, fps: 0 }));
          return;
        }
        mockTrackingRef.current = {
          enabled: true,
          params: payload.params ?? {},
          telemetry: payload.telemetry ?? {
            active: true,
            fps: 30,
            faceDetected: true,
            confidence: 0.98,
            headYaw: 0,
            headPitch: 0,
            headRoll: 0,
            jawOpen: 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
          landmarks: payload.landmarks ?? [],
        };
        setTrackingMode('webcam');
        setTrackingConfig((c) => ({ ...c, privacyMode: true, showLandmarks: true }));
      },
      setRenderView: (zoom: number, panX = 0, panY = -0.06) => {
        setRenderOptions((p) => ({ ...p, zoom, panX, panY }));
      },
      triggerWave: (side: ArmSide) => {
        armRef.current.triggerWave(side, performance.now());
      },
      setPartsVisible: (ids: string[], visible: boolean) => {
        setPartStates((prev) => {
          const next = { ...prev };
          for (const id of ids) if (next[id]) next[id] = { ...next[id], visible };
          return next;
        });
      },
      setPhysics: (patch: Partial<PhysicsConfig>) => {
        setPhysicsConfig((p) => ({ ...p, ...patch }));
      },
      setCursorTarget: (x: number, y: number) => {
        cursorTargetRef.current = { x, y };
      },
    };
    return () => {
      delete win.__studioDemo;
    };
  }, []);

  const drawLandmarksOverlay = useCallback(
    (landmarks: Array<{ x: number; y: number; z: number }>, privacyMode: boolean) => {
      const cv = overlayCanvasRef.current;
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (!landmarks.length) return;

      const drawContour = (indices: number[], color: string, lineWidth: number, closed = false) => {
        ctx.beginPath();
        let started = false;
        for (const idx of indices) {
          const lm = landmarks[idx];
          if (!lm) continue;
          const x = lm.x * cv.width;
          const y = lm.y * cv.height;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (closed) ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      };

      if (privacyMode) {
        const faceOval = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
        const leftEye = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
        const rightEye = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
        const leftBrow = [70, 63, 105, 66, 107];
        const rightBrow = [300, 293, 334, 296, 336];
        const outerLip = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
        const noseBridge = [168, 6, 197, 195, 5, 4, 1];

        drawContour(faceOval, 'rgba(95, 211, 243, 0.45)', 1.2, true);
        drawContour(leftBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(rightBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(leftEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(rightEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(outerLip, 'rgba(95, 211, 243, 0.9)', 1.4, true);
        drawContour(noseBridge, 'rgba(95, 211, 243, 0.55)', 1.1, false);
      }

      ctx.fillStyle = privacyMode ? 'rgba(95, 211, 243, 0.5)' : 'rgba(95, 211, 243, 0.78)';
      const step = privacyMode ? 4 : 3;
      for (let i = 0; i < landmarks.length; i += step) {
        const lm = landmarks[i];
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 1.1 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#6EF24C';
      const keyIndices = [33, 133, 159, 145, 362, 263, 386, 374, 13, 14, 61, 291, 1, 468, 473];
      for (const idx of keyIndices) {
        const lm = landmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 2.4 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    []
  );

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let uiSyncAccum = 0;
    let lastDetectedState = false;
    let fpsFrames = 0;
    let fpsTimer = performance.now();

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      fpsFrames++;
      if (now - fpsTimer >= 600) {
        setRenderFps(Math.round((fpsFrames * 1000) / (now - fpsTimer)));
        fpsFrames = 0;
        fpsTimer = now;
      }

      if (targetExprRef.current) {
        const alpha = 1 - Math.exp(-11 * dt);
        let maxDiff = 0;
        for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
          const id = k as ParamId;
          const cur = manualParamsRef.current[id];
          const next = lerp(cur, targetVal as number, alpha);
          manualParamsRef.current[id] = next;
          maxDiff = Math.max(maxDiff, Math.abs(next - (targetVal as number)));
        }
        if (maxDiff < 0.004) {
          for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
            manualParamsRef.current[k as ParamId] = targetVal as number;
          }
          targetExprRef.current = null;
        }
      }

      const mode = trackingModeRef.current;
      const working: ParamValues = { ...manualParamsRef.current };
      let allowAutoBlink = true;

      if (mode === 'cursor') {
        const cAlpha = 1 - Math.exp(-8.5 * dt);
        cursorSmoothRef.current.x = lerp(cursorSmoothRef.current.x, cursorTargetRef.current.x, cAlpha);
        cursorSmoothRef.current.y = lerp(cursorSmoothRef.current.y, cursorTargetRef.current.y, cAlpha);
        const cx = cursorSmoothRef.current.x;
        const cy = cursorSmoothRef.current.y;

        working.ParamAngleX = cx * 24;
        working.ParamAngleY = cy * 18;
        working.ParamAngleZ = cx * -7.5;
        working.ParamBodyAngleX = cx * 9.5;
        working.ParamBodyAngleY = cy * 4.5;
        working.ParamBodyAngleZ = cx * -5.5;
        working.ParamEyeBallX = cx * 0.88;
        working.ParamEyeBallY = cy * 0.75;
        working.ParamArmL = -cx * 0.14 + cy * 0.08;
        working.ParamArmR = cx * 0.14 + cy * 0.08;
      } else if (mode === 'demo') {
        const t = now / 1000;
        working.ParamAngleX = Math.sin(t * 0.92) * 16 + Math.sin(t * 0.37) * 4;
        working.ParamAngleY = Math.sin(t * 1.2) * 8;
        working.ParamAngleZ = Math.cos(t * 0.78) * 7.5;
        working.ParamBodyAngleX = Math.sin(t * 0.92 - 0.35) * 7.5;
        working.ParamBodyAngleY = Math.sin(t * 1.2 - 0.4) * 3.5;
        working.ParamBodyAngleZ = Math.cos(t * 0.78 - 0.32) * 5.2;
        working.ParamArmL = Math.sin(t * 1.15) * 0.2;
        working.ParamArmR = Math.sin(t * 1.15 + 0.6) * 0.2;
        working.ParamEyeBallX = Math.sin(t * 1.35) * 0.7;
        working.ParamEyeBallY = Math.sin(t * 0.85) * 0.32;
        const talkGate = Math.max(0, Math.sin(t * 0.85));
        const syllable = Math.max(0, Math.sin(t * 5.2) * 0.5 + 0.5) * talkGate;
        working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
        working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, Math.max(0, Math.cos(t * 2.1)) * 0.4 * talkGate);
        working.ParamMouthForm = lerp(working.ParamMouthForm, 0.35 + Math.sin(t * 1.7) * 0.5, talkGate * 0.6);
      }

      let latestTelemetry: TrackingTelemetry | null = null;
      if (mode === 'webcam' && mockTrackingRef.current?.enabled) {
        const mock = mockTrackingRef.current;
        latestTelemetry = mock.telemetry;
        allowAutoBlink = false;
        Object.assign(working, mock.params);
        drawLandmarksOverlay(mock.landmarks, trackingConfigRef.current.privacyMode);
      } else if (mode === 'webcam' && trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current
        );
        latestTelemetry = tel;
        if (tracked && tel.faceDetected) {
          allowAutoBlink = false;
          Object.assign(working, tracked);
        }
        drawLandmarksOverlay(
          trackerRef.current.getLandmarks(),
          trackingConfigRef.current.privacyMode
        );
      }

      // 手臂：追到的手 > 揮手動畫 > 放下（全 0 時保留手動滑桿的值）
      if (
        handTrackingRef.current &&
        mode === 'webcam' &&
        trackerRef.current.isRunning() &&
        armTrackerRef.current.isReady() &&
        videoRef.current
      ) {
        const hands = armTrackerRef.current.step(videoRef.current, now, trackingConfigRef.current.mirror);
        const cam = handGestureRef.current.isReady()
          ? handGestureRef.current.step(
              videoRef.current,
              now,
              trackerRef.current.getLandmarks(),
              armTrackerRef.current.getPoints(),
              trackingConfigRef.current.mirror
            )
          : { L: null, R: null, chin: false };
        camGestureOnRef.current = true;
        // 托腮：固定姿勢（右手貼下巴），手臂追蹤先放手，免得另一隻手跟著舉
        gestureRef.current.hold(cam.chin ? 'chin' : null, now);
        if (cam.chin) {
          armRef.current.setTracked('L', null);
          armRef.current.setTracked('R', null);
          rendererRef.current?.setHandShape(null, null);
        } else {
          // 比 V／比讚：左右手各自換手形，手臂照樣跟著追蹤；手臂沒追到（手在胸前）就擺手形圖原本的角度
          for (const side of ['L', 'R'] as const) {
            const shape = cam[side];
            armRef.current.setTracked(side, hands[side] ?? (shape ? shapePoseRef.current[shape] ?? null : null));
          }
          rendererRef.current?.setHandShape(cam.L, cam.R);
        }
      } else {
        if (camGestureOnRef.current) {
          // 關掉追手時，鏡頭觸發的手勢一併放下
          camGestureOnRef.current = false;
          handGestureRef.current.reset();
          gestureRef.current.hold(null, now);
        }
        armRef.current.setTracked('L', armOverrideRef.current.L);
        armRef.current.setTracked('R', armOverrideRef.current.R);
        rendererRef.current?.setHandShape(shapeOverrideRef.current.L, shapeOverrideRef.current.R);
      }
      // 手勢：出手／收手時接管右手
      const gest = gestureRef.current.update(now);
      if (gest.armR) armRef.current.setTracked('R', gest.armR);
      rendererRef.current?.setGesture(gest.show, gest.show ? gest.settle : 0);
      const arms = armRef.current.update(dt, now);
      for (const side of ['L', 'R'] as const) {
        const a = arms[side];
        if (Math.abs(a.raise) > 0.002 || Math.abs(a.elbow) > 0.002) {
          working[side === 'L' ? 'ParamArmRaiseL' : 'ParamArmRaiseR'] = a.raise;
          working[side === 'L' ? 'ParamElbowL' : 'ParamElbowR'] = a.elbow;
          working[side === 'L' ? 'ParamWristL' : 'ParamWristR'] = a.wrist;
        }
      }
      // 揮手的連帶動作：身體、頭跟著傾斜；按鍵揮手時帶笑
      working.ParamBodyAngleZ += arms.bodyZ;
      working.ParamAngleZ += arms.headZ;
      if (arms.smile > 0.01) {
        working.ParamMouthForm = Math.max(working.ParamMouthForm, 0.75 * arms.smile);
        working.ParamEyeLSmile = Math.max(working.ParamEyeLSmile, 0.35 * arms.smile);
        working.ParamEyeRSmile = Math.max(working.ParamEyeRSmile, 0.35 * arms.smile);
      }

      // 手勢與哈哈笑的表情：角度、睜眼、眼球、眉毛用加的；笑、臉紅、張嘴取較大值
      if (gest.headKeep < 1) {
        working.ParamAngleX *= gest.headKeep;
        working.ParamAngleY *= gest.headKeep;
        working.ParamAngleZ *= gest.headKeep;
      }
      for (const [key, v] of Object.entries(gest.face)) {
        if (v === undefined) continue;
        const id = key as keyof typeof working;
        if (/Smile|Cheek|MouthOpen/.test(key) || (key === 'ParamMouthForm' && v > 0)) {
          working[id] = Math.max(working[id], v);
        } else {
          working[id] += v;
        }
      }

      if (audioActiveRef.current) {
        const lip = audioRef.current.getMouthOpen();
        if (lip > 0.03) {
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip);
        }
      }

      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink
      );
      liveParamsRef.current = finalParams;

      // Smart mobile auto-framing: gently lifts character above open bottom sheet while keeping cat ears clear of top bar
      const sheetOpen = isMobileRef.current && mobileSheetRef.current !== null;
      const targetPanYOffset = sheetOpen
        ? mobileSheetRef.current === 'expr' || mobileSheetRef.current === 'params'
          ? 0.1
          : 0.08
        : 0;
      const targetZoomAdd = 0;
      const camAlpha = 1 - Math.exp(-9 * dt);
      sheetAutoOffsetRef.current.panY = lerp(sheetAutoOffsetRef.current.panY, targetPanYOffset, camAlpha);
      sheetAutoOffsetRef.current.zoomAdd = lerp(sheetAutoOffsetRef.current.zoomAdd, targetZoomAdd, camAlpha);

      const baseOpts = renderOptionsRef.current;
      const effectiveOpts: RenderOptions = sheetOpen || Math.abs(sheetAutoOffsetRef.current.panY) > 0.002
        ? {
            ...baseOpts,
            zoom: baseOpts.zoom + sheetAutoOffsetRef.current.zoomAdd,
            panY: baseOpts.panY + sheetAutoOffsetRef.current.panY,
          }
        : baseOpts;

      rendererRef.current?.render(finalParams, effectiveOpts);

      uiSyncAccum += dt;
      const detectedChanged =
        latestTelemetry !== null && latestTelemetry.faceDetected !== lastDetectedState;
      if (uiSyncAccum >= 0.066 || detectedChanged) {
        if (uiSyncAccum >= 0.066) {
          uiSyncAccum = 0;
          setUiParams({ ...finalParams });
        }
        if (latestTelemetry) {
          lastDetectedState = latestTelemetry.faceDetected;
          setTelemetry(latestTelemetry);
        }
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [drawLandmarksOverlay]);

  const startWebcam = useCallback(async () => {
    if (!videoRef.current) return;
    setCameraStarting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      await trackerRef.current.start(videoRef.current);
      setTrackingMode('webcam');
      setTelemetry((prev) => ({ ...prev, active: true, error: undefined }));
      showToast(t.toastTrackingOn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastCameraFailed;
      setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, error: msg }));
      showToast(t.toastCameraFailed);
    } finally {
      setCameraStarting(false);
    }
  }, [showToast, t.toastCameraFailed, t.toastTrackingOn]);

  const stopWebcam = useCallback(() => {
    trackerRef.current.stop();
    setTelemetry((prev) => ({
      ...prev,
      active: false,
      faceDetected: false,
      fps: 0,
      error: undefined,
    }));
    if (trackingModeRef.current === 'webcam') {
      setTrackingMode('cursor');
    }
    showToast(t.toastTrackingOff);
  }, [showToast, t.toastTrackingOff]);

  const handleToggleCamera = useCallback(() => {
    if (trackerRef.current.isRunning()) {
      stopWebcam();
    } else {
      void startWebcam();
    }
  }, [startWebcam, stopWebcam]);

  // 追手：第一次開啟時才載入身體偵測模型；沒開面捕的話順便開
  const handleToggleHandTracking = useCallback(async () => {
    if (handTrackingRef.current) {
      setHandTracking(false);
      return;
    }
    try {
      await armTrackerRef.current.ensureLoaded();
      // 手勢模型載不起來不影響追手
      handGestureRef.current.ensureLoaded().catch((e) => console.warn('gesture recognizer', e));
      setHandTracking(true);
      if (!trackerRef.current.isRunning()) await startWebcam();
    } catch (err) {
      console.error(err);
      showToast(t.toastCameraFailed);
    }
  }, [startWebcam, showToast, t.toastCameraFailed]);

  // 直播模式：模型載好後依網址自動開面捕／追手
  const obsStartedRef = useRef(false);
  useEffect(() => {
    if (!OBS_PARAMS || loading || obsStartedRef.current) return;
    obsStartedRef.current = true;
    void (async () => {
      if (OBS_PARAMS.hands) await handleToggleHandTracking();
      else if (OBS_PARAMS.track) await startWebcam();
    })();
  }, [loading, startWebcam, handleToggleHandTracking]);

  const handleChangeMode = useCallback(
    (mode: TrackingMode) => {
      setTrackingMode(mode);
      if (mode === 'webcam' && !trackerRef.current.isRunning()) {
        if (isMobileRef.current) {
          setMobileSheet('tracking');
        }
        void startWebcam();
      }
    },
    [startWebcam]
  );

  const handleSelectExpression = useCallback((id: string) => {
    setActiveExpressionId(id);
    setActiveVowelId(null);
    const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
    if (preset) {
      targetExprRef.current = { ...preset.params };
    }
  }, []);

  const handleSelectVowel = useCallback((vowel: VowelPreset) => {
    setActiveVowelId(vowel.id);
    targetExprRef.current = { ...vowel.params };
  }, []);

  const handleChangeParam = useCallback((id: ParamId, value: number) => {
    targetExprRef.current = null;
    manualParamsRef.current[id] = value;
    setUiParams((prev) => ({ ...prev, [id]: value }));
    if (
      (trackingModeRef.current === 'cursor' || trackingModeRef.current === 'demo') &&
      (id.startsWith('ParamAngle') ||
        id.startsWith('ParamBody') ||
        id.startsWith('ParamEyeBall') ||
        id.startsWith('ParamArm'))
    ) {
      setTrackingMode('manual');
    }
  }, []);

  const handleResetParams = useCallback(() => {
    const def = createDefaultParams();
    manualParamsRef.current = def;
    targetExprRef.current = null;
    physicsRef.current.reset();
    setActiveExpressionId('default');
    setActiveVowelId('REST');
    setUiParams(def);
    showToast(t.toastParamsReset);
  }, [showToast, t.toastParamsReset]);

  const handleResetView = useCallback(() => {
    setRenderOptions((p) => ({
      ...p,
      zoom: isMobileRef.current ? 1.18 : 0.88,
      panX: 0,
      panY: isMobileRef.current ? -0.02 : -0.06,
    }));
  }, []);

  const handleToggleAudioLipSync = useCallback(async () => {
    if (audioActive) {
      audioRef.current.stop();
      setAudioActive(false);
      showToast('已关闭音频口型');
    } else {
      try {
        await audioRef.current.start();
        setAudioActive(true);
        showToast('音频口型已开启');
      } catch {
        showToast('无法访问麦克风，请检查权限');
      }
    }
  }, [audioActive, showToast]);

  const handleSnapshot = useCallback(() => {
    const dataUrl = rendererRef.current?.captureSnapshot();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `nb3-live2d-${Date.now()}.png`;
    a.click();
    showToast('已保存快照');
  }, [showToast]);

  const handleExportRigJson = useCallback(() => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      currentParams: liveParamsRef.current,
      physicsConfig,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nb3-live2d-rig.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 Rig 配置');
  }, [manifest, physicsConfig, showToast]);

  // Desktop mouse wheel & drag pan
  const handleStageWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.07 : 0.93;
    setRenderOptions((prev) => ({
      ...prev,
      zoom: Math.max(0.55, Math.min(2.6, prev.zoom * factor)),
    }));
  };

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
    };
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = ((e.clientX - dragStartRef.current.x) / window.innerWidth) * 2;
    const dy = -((e.clientY - dragStartRef.current.y) / window.innerHeight) * 2;
    setRenderOptions((prev) => ({
      ...prev,
      panX: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panX + dx)),
      panY: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panY + dy)),
    }));
  };

  const handleStageMouseUp = () => {
    isDraggingRef.current = false;
  };

  // Mobile native multi-touch gestures: 1-finger follow/pan, 2-finger pinch-zoom & pan, double-tap reset
  const handleStageTouchStart = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      if (now - g.lastTapTime < 280) {
        handleResetView();
        g.lastTapTime = 0;
        g.mode = 'none';
        return;
      }
      g.lastTapTime = now;
      g.mode = 'single';
      g.startX = t.clientX;
      g.startY = t.clientY;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;

      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }
    } else if (e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      g.mode = 'pinch';
      g.startDist = Math.max(10, dist);
      g.startZoom = renderOptionsRef.current.zoom;
      g.startX = (t0.clientX + t1.clientX) * 0.5;
      g.startY = (t0.clientY + t1.clientY) * 0.5;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (g.mode === 'single' && e.touches.length === 1) {
      const t = e.touches[0];
      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      } else {
        const dx = ((t.clientX - g.startX) / window.innerWidth) * 2;
        const dy = -((t.clientY - g.startY) / window.innerHeight) * 2;
        setRenderOptions((prev) => ({
          ...prev,
          panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
          panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
        }));
      }
    } else if (g.mode === 'pinch' && e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const midX = (t0.clientX + t1.clientX) * 0.5;
      const midY = (t0.clientY + t1.clientY) * 0.5;
      const nextZoom = Math.max(0.55, Math.min(2.6, g.startZoom * (dist / g.startDist)));
      const dx = ((midX - g.startX) / window.innerWidth) * 2;
      const dy = -((midY - g.startY) / window.innerHeight) * 2;
      setRenderOptions((prev) => ({
        ...prev,
        zoom: nextZoom,
        panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
        panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
      }));
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchGestureRef.current.mode = 'none';
    }
  };

  const stageBgClass = OBS_PARAMS
    ? ''
    : renderOptions.backgroundStyle === 'transparent'
      ? 'checker-backdrop'
      : renderOptions.backgroundStyle === 'studio'
        ? 'studio-stage-grid'
        : '';

  const stageBgStyle: React.CSSProperties =
    OBS_PARAMS
      ? { background: OBS_PARAMS.bg }
      : renderOptions.backgroundStyle === 'dark'
      ? { background: 'radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)' }
      : renderOptions.backgroundStyle === 'chroma'
        ? { background: '#00b140' }
        : {};

  return (
    <div className={`relative w-screen h-[100dvh] overflow-hidden select-none${OBS_PARAMS ? ' obs-mode' : ''}`}>
      {/* Desktop Chrome (>= 1024px) */}
      {!isMobile && (
        <>
          <TopToolbar
            activeCharacterId={activeCharacterId}
            onSelectCharacter={setActiveCharacterId}
            trackingMode={trackingMode}
            onChangeMode={handleChangeMode}
            renderOptions={renderOptions}
            onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            onSnapshot={handleSnapshot}
            faceDetected={telemetry.faceDetected}
          />

          <TrackingDock
            activeExpressionId={activeExpressionId}
            onSelectExpression={handleSelectExpression}
            onWave={(side) => armRef.current.triggerWave(side, performance.now())}
            onAction={(a) => (a === 'laugh' ? gestureRef.current.laugh(performance.now()) : gestureRef.current.trigger(a, performance.now()))}
            handTracking={handTracking}
            onToggleHandTracking={handleToggleHandTracking}
            activeVowelId={activeVowelId}
            onSelectVowel={handleSelectVowel}
            trackingConfig={trackingConfig}
            onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
            telemetry={telemetry}
            cameraStarting={cameraStarting}
            onToggleCamera={handleToggleCamera}
            onCalibrate={() => {
              trackerRef.current.calibrateNeutral();
              showToast('已校准');
            }}
            onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
            audioActive={audioActive}
            videoRef={videoRef}
            overlayCanvasRef={overlayCanvasRef}
          />

          <InspectorPanel
            params={uiParams}
            onChangeParam={handleChangeParam}
            onResetParams={handleResetParams}
            manifest={manifest}
            partStates={partStates}
            onChangePartState={(id, patch) =>
              setPartStates((prev) => ({
                ...prev,
                [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
              }))
            }
            physicsConfig={physicsConfig}
            onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
            onExportRigJson={handleExportRigJson}
          />
        </>
      )}

      {/* Mobile & Compact Tablet Chrome (< 1024px) */}
      {isMobile && (
        <MobileStudioChrome
          activeCharacterId={activeCharacterId}
          onSelectCharacter={setActiveCharacterId}
          activeSheet={mobileSheet}
          onChangeSheet={setMobileSheet}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          renderOptions={renderOptions}
          onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
          onResetView={handleResetView}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onSnapshot={handleSnapshot}
          renderFps={renderFps}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          activeVowelId={activeVowelId}
          onSelectVowel={handleSelectVowel}
          trackingConfig={trackingConfig}
          onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
          telemetry={telemetry}
          cameraStarting={cameraStarting}
          onToggleCamera={handleToggleCamera}
          onCalibrate={() => {
            trackerRef.current.calibrateNeutral();
            showToast('已校准');
          }}
          onWave={(side) => armRef.current.triggerWave(side, performance.now())}
          onAction={(a) => (a === 'laugh' ? gestureRef.current.laugh(performance.now()) : gestureRef.current.trigger(a, performance.now()))}
          handTracking={handTracking}
          onToggleHandTracking={handleToggleHandTracking}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={audioActive}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          params={uiParams}
          onChangeParam={handleChangeParam}
          onResetParams={handleResetParams}
          manifest={manifest}
          partStates={partStates}
          onChangePartState={(id, patch) =>
            setPartStates((prev) => ({
              ...prev,
              [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
            }))
          }
          physicsConfig={physicsConfig}
          onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
          onExportRigJson={handleExportRigJson}
        />
      )}

      {/* Full-Bleed Live2D WebGL2 Stage (Mouse + Multi-Touch Pinch/Pan/Follow) */}
      <main
        className={`relative w-full h-full flex items-center justify-center touch-none cursor-grab active:cursor-grabbing ${stageBgClass}`}
        style={stageBgStyle}
        onWheel={handleStageWheel}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        onDoubleClick={handleResetView}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchEnd}
      >
        <canvas ref={canvasRef} className="w-full h-full block relative z-10" />

        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3">
            <div className="w-10 h-10 rounded-full border-[3px] border-[var(--md-sys-color-primary)] border-t-transparent animate-spin" />
            <p className="text-[13px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.loadingModel}
            </p>
          </div>
        )}

        {loadError && (
          <div
            className="absolute z-20 px-4 py-3 rounded-[16px] text-[13px] font-medium"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            {t.loadFailed}: {loadError}
          </div>
        )}

        {/* Desktop Floating Bottom Stage HUD Pill */}
        {!isMobile && (
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 h-10 px-2 rounded-full hig-material flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.max(0.55, p.zoom - 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomOut}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="font-mono-num text-[11px] font-semibold w-11 text-center">
              {Math.round(renderOptions.zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.min(2.6, p.zoom + 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomIn}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={handleResetView}
              className="md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.recenter}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t.recenter}</span>
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <div className="flex items-center gap-1.5 px-2 text-[11px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
              <span className="w-2 h-2 rounded-full" style={{ background: '#49C936' }} />
              <span>{renderFps} FPS</span>
            </div>
          </div>
        )}
      </main>

      {/* Adaptive Toast Notification (Top on mobile so never blocked by sheets, bottom on desktop) */}
      {toastMsg && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full hig-material-elevated flex items-center gap-2 text-[12px] font-medium whitespace-nowrap"
          style={{
            color: 'var(--md-sys-color-on-surface)',
            ...(isMobile
              ? { top: 'calc(max(8px, env(safe-area-inset-top)) + 58px)' }
              : { bottom: '64px' }),
          }}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
