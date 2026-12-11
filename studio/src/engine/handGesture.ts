import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/gesture_recognizer.task';
const MIN_SCORE = 0.6;
// 同一個手勢連續看到幾格才算數、看不到幾格才放下（避免單格誤判讓角色突然比手勢）
const ENGAGE_FRAMES = 4;
const RELEASE_FRAMES = 8;

type Pt = { x: number; y: number };

export type HandShape = 'peace' | 'thumb';
export interface CamGestures {
  /** 角色左右手各自的手形（已依鏡像設定換成角色的左右） */
  L: HandShape | null;
  R: HandShape | null;
  /** 有一隻手貼在下巴（托腮） */
  chin: boolean;
}

/** 去抖：連續 ENGAGE_FRAMES 格同一個值才換上；看不到後再撐 RELEASE_FRAMES 格（手揮太快常會追丟一下） */
class Debounce<T> {
  private candidate: T | null = null;
  private count = 0;
  private miss = 0;
  current: T | null = null;
  push(v: T | null): T | null {
    if (v !== null && v === this.candidate) this.count++;
    else {
      this.candidate = v;
      this.count = v !== null ? 1 : 0;
    }
    if (v !== null && this.count >= ENGAGE_FRAMES) {
      this.current = v;
      this.miss = 0;
    } else if (v !== this.current) {
      if (++this.miss > RELEASE_FRAMES) this.current = null;
    } else this.miss = 0;
    return this.current;
  }
  reset(): void {
    this.candidate = null;
    this.count = 0;
    this.miss = 0;
    this.current = null;
  }
}

/**
 * 用攝影機認手勢：比 V、比讚交給 MediaPipe 手勢模型（內建 Victory／Thumb_Up），左右手分開認；
 * 托腮則看手是不是貼在下巴附近（下巴位置來自臉部追蹤的點）。
 * 跟臉部、手臂追蹤共用同一個 <video>；開「追手」時才載入。
 */
export class HandGestureDetector {
  private recognizer: GestureRecognizer | null = null;
  private loading: Promise<void> | null = null;
  private lastVideoTime = -1;
  private deb = { L: new Debounce<HandShape>(), R: new Debounce<HandShape>(), chin: new Debounce<true>() };
  private last: CamGestures = { L: null, R: null, chin: false };
  /** 除錯：最近一格每隻手的原始判斷（手勢名稱、分數、手腕 x） */
  debug: { name: string; score: number; x: number }[] = [];

  async ensureLoaded(): Promise<void> {
    if (this.recognizer) return;
    if (!this.loading) {
      this.loading = (async () => {
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        this.recognizer = await GestureRecognizer.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_LOCAL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        });
      })();
    }
    await this.loading;
  }

  isReady(): boolean {
    return this.recognizer !== null;
  }

  reset(): void {
    this.deb.L.reset();
    this.deb.R.reset();
    this.deb.chin.reset();
    this.last = { L: null, R: null, chin: false };
  }

  /**
   * face：臉部追蹤的 468 點；pose：身體追蹤的點（用 15／16 手腕判斷是哪隻手）。
   * mirror 跟手臂追蹤同一套規則：mirror=true 時你的右手對到角色的左手（像照鏡子）。
   */
  step(video: HTMLVideoElement, nowMs: number, face: Pt[], pose: Pt[], mirror: boolean): CamGestures {
    if (!this.recognizer || video.readyState < 2) return this.last;
    if (video.currentTime === this.lastVideoTime) return this.last;
    this.lastVideoTime = video.currentTime;

    const res = this.recognizer.recognizeForVideo(video, nowMs);
    this.debug = (res.landmarks ?? []).map((h, i) => ({
      name: res.gestures?.[i]?.[0]?.categoryName ?? '',
      score: res.gestures?.[i]?.[0]?.score ?? 0,
      x: h[0]?.x ?? 0,
    }));
    const aspect = video.videoWidth / Math.max(1, video.videoHeight);
    const dist = (a: Pt, b: Pt) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
    const seen: { L: HandShape | null; R: HandShape | null } = { L: null, R: null };
    let chin = false;

    const hasFace = face.length > 454;
    const faceW = hasFace ? dist(face[234], face[454]) : 0;
    const faceCx = hasFace ? (face[234].x + face[454].x) / 2 : 0.5;

    (res.landmarks ?? []).forEach((hand, i) => {
      const wrist = hand[0];
      if (!wrist) return;
      const top = res.gestures?.[i]?.[0];
      const shape: HandShape | null =
        top && top.score >= MIN_SCORE ? (top.categoryName === 'Victory' ? 'peace' : top.categoryName === 'Thumb_Up' ? 'thumb' : null) : null;
      if (!shape) {
        // 托腮：手（指節、指尖、手腕）有一點貼近下巴，而且手大致在下巴高度或更低。
        // 比 V／比讚優先（在臉旁比 V 很常見，不要被當成托腮）
        // 張開的手掌（揮手）不算：揮手經過臉旁很容易被誤判成托腮
        if (hasFace && top?.categoryName !== 'Open_Palm') {
          const c = face[152];
          const near = [0, 4, 5, 8, 9, 13, 17].some((k) => hand[k] && dist(hand[k], c) < faceW * 0.35);
          if (near && (hand[0].y + hand[9].y) / 2 > c.y - faceW * 0.15) chin = true;
        }
        return;
      }
      // 哪隻手：只有一隻手時看離身體追蹤的哪個手腕近（15 = 你的左腕、16 = 右腕），沒有身體點就看在臉的哪一邊
      // 兩隻手都入鏡時直接比左右（最穩，身體點常把兩隻手腕認成同一個）
      // 原始畫面沒翻轉：你的右手在畫面左邊
      let person: 'L' | 'R';
      const hands = res.landmarks ?? [];
      const other = hands.length === 2 ? hands[1 - i]?.[0] : undefined;
      const pl = pose[15], pr = pose[16];
      if (other) person = wrist.x < other.x ? 'R' : 'L';
      else if (pl && pr) person = dist(wrist, pl) < dist(wrist, pr) ? 'L' : 'R';
      else person = wrist.x < faceCx ? 'R' : 'L';
      const charSide = mirror ? (person === 'R' ? 'L' : 'R') : person;
      seen[charSide] = shape;
    });

    this.last = {
      L: this.deb.L.push(seen.L),
      R: this.deb.R.push(seen.R),
      chin: this.deb.chin.push(chin ? true : null) === true,
    };
    return this.last;
  }
}
