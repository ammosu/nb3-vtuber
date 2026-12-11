import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import type { GestureName } from './gestureControl';

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/gesture_recognizer.task';
const MIN_SCORE = 0.6;
// 同一個手勢連續看到幾格才算數、看不到幾格才放下（避免單格誤判讓角色突然比手勢）
const ENGAGE_FRAMES = 4;
const RELEASE_FRAMES = 8;

type Pt = { x: number; y: number };

/**
 * 用攝影機認手勢：比 V、比讚交給 MediaPipe 手勢模型（內建 Victory／Thumb_Up），
 * 托腮則看手是不是貼在下巴附近（下巴位置來自臉部追蹤的點）。
 * 跟臉部、手臂追蹤共用同一個 <video>；開「追手」時才載入。
 */
export class HandGestureDetector {
  private recognizer: GestureRecognizer | null = null;
  private loading: Promise<void> | null = null;
  private lastVideoTime = -1;
  private candidate: GestureName | null = null;
  private candidateFrames = 0;
  private missFrames = 0;
  private current: GestureName | null = null;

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
    this.candidate = null;
    this.candidateFrames = 0;
    this.missFrames = 0;
    this.current = null;
  }

  /** 回傳目前穩定的手勢（null = 沒有）。face 是臉部追蹤的 468 點（可為空）。 */
  step(video: HTMLVideoElement, nowMs: number, face: Pt[]): GestureName | null {
    if (!this.recognizer || video.readyState < 2) return this.current;
    if (video.currentTime === this.lastVideoTime) return this.current;
    this.lastVideoTime = video.currentTime;

    const res = this.recognizer.recognizeForVideo(video, nowMs);
    const aspect = video.videoWidth / Math.max(1, video.videoHeight);
    let seen: GestureName | null = null;

    // 比 V、比讚優先（手在臉旁邊比 V 很常見，不要被當成托腮）
    for (const cats of res.gestures ?? []) {
      const top = cats[0];
      if (!top || top.score < MIN_SCORE) continue;
      if (top.categoryName === 'Victory') seen = 'peace';
      else if (top.categoryName === 'Thumb_Up') seen = 'thumb';
      if (seen) break;
    }

    // 托腮：手（指節、指尖、手腕）有一點貼近下巴，而且手大致在下巴高度或更低
    if (!seen && face.length > 454) {
      const chin = face[152];
      const faceW = Math.hypot((face[234].x - face[454].x) * aspect, face[234].y - face[454].y);
      for (const hand of res.landmarks ?? []) {
        const near = [0, 4, 5, 8, 9, 13, 17].some((i) => {
          const p = hand[i];
          return p && Math.hypot((p.x - chin.x) * aspect, p.y - chin.y) < faceW * 0.35;
        });
        const cy = (hand[0].y + hand[9].y) / 2;
        if (near && cy > chin.y - faceW * 0.15) {
          seen = 'chin';
          break;
        }
      }
    }

    // 去抖
    if (seen && seen === this.candidate) this.candidateFrames++;
    else {
      this.candidate = seen;
      this.candidateFrames = seen ? 1 : 0;
    }
    if (seen && this.candidateFrames >= ENGAGE_FRAMES) {
      this.current = seen;
      this.missFrames = 0;
    } else if (seen !== this.current) {
      this.missFrames++;
      if (this.missFrames > RELEASE_FRAMES) this.current = null;
    } else {
      this.missFrames = 0;
    }
    return this.current;
  }
}
