import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ArmPose, ArmSide } from './armControl';

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/pose_landmarker_lite.task';

// MediaPipe Pose 的點位（以被拍的人為準）：11/13/15 = 左肩/左肘/左腕，12/14/16 = 右肩/右肘/右腕
const IDX = { L: [11, 13, 15], R: [12, 14, 16] } as const;
const MIN_VIS = 0.7;
// 連續看到幾格才接管、追丟後維持幾格（避免單格誤判讓手臂突然甩出去、或手擋到臉時閃一下）
const ENGAGE_FRAMES = 3;
const HOLD_FRAMES = 5;

type Pt = { x: number; y: number; visibility?: number };

/**
 * 用攝影機追手臂：肩→肘→腕換算成角色的抬手（raise）與彎手肘（elbow）。
 * 跟臉部追蹤共用同一個 <video>；只有開啟「追手」時才載入模型。
 */
export class ArmTracker {
  private landmarker: PoseLandmarker | null = null;
  private loading: Promise<void> | null = null;
  private lastVideoTime = -1;
  private last: Record<ArmSide, ArmPose | null> = { L: null, R: null };
  private latestPoints: Pt[] = [];
  private seen: Record<ArmSide, number> = { L: 0, R: 0 };
  private missed: Record<ArmSide, number> = { L: 0, R: 0 };
  private held: Record<ArmSide, ArmPose | null> = { L: null, R: null };

  async ensureLoaded(): Promise<void> {
    if (this.landmarker) return;
    if (!this.loading) {
      this.loading = (async () => {
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        this.landmarker = await PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_LOCAL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numPoses: 1,
        });
      })();
    }
    await this.loading;
  }

  isReady(): boolean {
    return this.landmarker !== null;
  }

  getPoints(): Pt[] {
    return this.latestPoints;
  }

  /**
   * 回傳角色左右手的目標姿勢（null = 這一側沒看到手，交給按鍵動畫或放下）。
   * mirror=true 時跟鏡子一樣：你舉右手，畫面同一側（角色的左手）舉起來。
   */
  step(video: HTMLVideoElement, nowMs: number, mirror: boolean): Record<ArmSide, ArmPose | null> {
    if (!this.landmarker || video.readyState < 2) return this.last;
    if (video.currentTime === this.lastVideoTime) return this.last;
    this.lastVideoTime = video.currentTime;

    const result = this.landmarker.detectForVideo(video, nowMs);
    const lm = result.landmarks?.[0] as Pt[] | undefined;
    this.latestPoints = lm ?? [];
    const aspect = video.videoWidth / Math.max(1, video.videoHeight);
    const out: Record<ArmSide, ArmPose | null> = { L: null, R: null };
    for (const person of lm ? (['L', 'R'] as const) : []) {
      if (!lm) break;
      const [si, ei, wi] = IDX[person];
      const s = lm[si], e = lm[ei], w = lm[wi];
      if (!s || !e || !w) continue;
      if ((s.visibility ?? 0) < MIN_VIS || (w.visibility ?? 0) < MIN_VIS) continue;
      const inFrame = (q: Pt) => q.x > 0.01 && q.x < 0.99 && q.y > 0.01 && q.y < 0.99;
      if (!inFrame(w)) continue;
      const elbowSeen = (e.visibility ?? 0) >= MIN_VIS && inFrame(e);

      // 攝影機原始畫面裡，人的右手在影像左邊 → 往外 = -x；左手往外 = +x
      const outSign = person === 'R' ? -1 : 1;
      const ang = (ax: number, ay: number, bx: number, by: number) => {
        const dx = (bx - ax) * aspect * outSign;
        const dy = by - ay;
        return Math.atan2(dx, dy); // 0 = 垂直往下，π/2 = 水平往外，π = 舉過頭
      };
      let upper: number;
      let bend: number;
      if (elbowSeen) {
        upper = ang(s.x, s.y, e.x, e.y);
        const fore = ang(e.x, e.y, w.x, w.y);
        bend = fore - upper;
        if (bend > Math.PI) bend -= Math.PI * 2;
        if (bend < -Math.PI) bend += Math.PI * 2;
      } else {
        // 手肘在畫面外（視訊鏡頭常只拍到胸口）：兩節等長手臂的 IK，從肩到腕推回手肘
        const ls = lm[11], rs = lm[12];
        const shoulderW = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y);
        const seg = shoulderW * 1.25; // 上臂≈前臂；手比身體靠近鏡頭，看起來比肩寬長
        const d = Math.hypot((w.x - s.x) * aspect, w.y - s.y);
        if (seg < 1e-3) continue;
        const theta = ang(s.x, s.y, w.x, w.y);
        let beta = d >= 2 * seg ? 0 : Math.PI - 2 * Math.acos(Math.min(1, d / (2 * seg)));
        // 手腕比肩膀高（揮手）時，手肘至少彎一點，不要整隻打直平舉
        if (w.y < s.y) beta = Math.max(beta, 1.1);
        upper = theta - beta / 2;
        bend = beta;
      }

      const raise = Math.max(0, Math.min(1, upper / 1.4));
      const elbow = Math.max(-0.3, Math.min(1.2, bend / 2.45));
      // 手垂著、沒有明顯動作時不接管（避免坐在桌前時手臂一直亂抖）
      if (raise < 0.18 && elbow < 0.25) continue;

      const charSide: ArmSide = mirror ? (person === 'R' ? 'L' : 'R') : person;
      out[charSide] = { raise, elbow };
    }
    // 去抖：連續 ENGAGE_FRAMES 格才算數；追丟後維持 HOLD_FRAMES 格
    const stable: Record<ArmSide, ArmPose | null> = { L: null, R: null };
    for (const side of ['L', 'R'] as ArmSide[]) {
      if (out[side]) {
        this.seen[side]++;
        this.missed[side] = 0;
        if (this.seen[side] >= ENGAGE_FRAMES) this.held[side] = out[side];
      } else {
        this.seen[side] = 0;
        this.missed[side]++;
        if (this.missed[side] > HOLD_FRAMES) this.held[side] = null;
      }
      stable[side] = this.held[side];
    }
    this.last = stable;
    return stable;
  }
}
