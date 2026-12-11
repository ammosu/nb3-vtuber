/**
 * 手勢與動作（按鍵或鏡頭觸發）：
 * - 比 V（peace）、比讚（thumb）、托腮（chin）：右手換成 NB3 畫的手勢差分。
 *   出手時先讓手臂抬到一半（經過 mid 差分），再換成手勢，手勢會輕輕「落定」一下；收手反過來。
 * - 哈哈笑（laugh）：瞇眼張嘴，頭和身體跟著上下抖，不用新圖。
 *
 * 這裡只輸出「目標值」：手臂要擺到哪、手勢圖要不要顯示、臉要加什麼表情；
 * 實際平滑由 ArmController 與物理處理。
 */

export type GestureName = 'peace' | 'thumb' | 'chin';

const HOLD_SECONDS = 2.6; // 按鍵觸發時維持多久
const LIFT_SECONDS = 0.4; // 先把手抬到一半的時間
const DROP_SECONDS = 0.4; // 收手：換回一般的手、放下
const LAUGH_SECONDS = 2.2;

export interface GestureFrame {
  /** 目前顯示哪個手勢圖（null = 沒有） */
  show: GestureName | null;
  /** 手勢圖的落定角度（弧度，繞手肘），出手瞬間偏一點再回正 */
  settle: number;
  /** 出手／收手過程中，右手要擺的姿勢（null = 不干涉） */
  armR: { raise: number; elbow: number } | null;
  /** 臉部要疊加的參數 */
  face: Partial<Record<string, number>>;
  /** 頭部轉動要保留多少（托腮時頭不能亂轉，不然下巴會離開手） */
  headKeep: number;
}

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export class GestureController {
  private active: { name: GestureName; start: number; until: number | null } | null = null;
  private releasing: { name: GestureName; start: number } | null = null;
  private laughStart: number | null = null;
  private midPose = { raise: 0.05, elbow: 0.55 };

  /** 「抬到一半」那組圖的角度（由 rig 算出來） */
  setMidPose(raise: number, elbow: number): void {
    this.midPose = { raise, elbow };
  }

  /** 按鍵：做一次手勢，維持 HOLD_SECONDS 後放下 */
  trigger(name: GestureName, nowMs: number): void {
    this.releasing = null;
    this.active = { name, start: nowMs, until: nowMs + HOLD_SECONDS * 1000 };
  }

  /** 鏡頭：偵測到手勢就一直維持，偵測不到就放下 */
  hold(name: GestureName | null, nowMs: number): void {
    if (name) {
      if (!this.active || this.active.name !== name) {
        this.releasing = null;
        this.active = { name, start: nowMs, until: null };
      } else if (this.active.until !== null) {
        this.active.until = null;
      }
    } else if (this.active && this.active.until === null) {
      this.release(nowMs);
    }
  }

  laugh(nowMs: number): void {
    this.laughStart = nowMs;
  }

  isBusy(): boolean {
    return this.active !== null || this.releasing !== null;
  }

  private release(nowMs: number): void {
    if (this.active) this.releasing = { name: this.active.name, start: nowMs };
    this.active = null;
  }

  update(nowMs: number): GestureFrame {
    const out: GestureFrame = { show: null, settle: 0, armR: null, face: {}, headKeep: 1 };

    if (this.active && this.active.until !== null && nowMs >= this.active.until) this.release(nowMs);

    let expr: GestureName | null = null;
    let exprAmt = 0;
    if (this.active) {
      const t = (nowMs - this.active.start) / 1000;
      if (t < LIFT_SECONDS) {
        // 先抬到一半（mid 差分），讓出手看得到過程
        const k = smoothstep(t / LIFT_SECONDS);
        out.armR = { raise: this.midPose.raise * k, elbow: this.midPose.elbow * k };
      } else {
        out.show = this.active.name;
        out.armR = { ...this.midPose };
        // 落定：一開始偏 0.16 弧度，慢慢阻尼回正（太快會像抽動）
        const u = t - LIFT_SECONDS;
        out.settle = 0.16 * Math.exp(-u * 5) * Math.cos(u * 9);
      }
      expr = this.active.name;
      exprAmt = smoothstep(t / 0.5);
    } else if (this.releasing) {
      const t = (nowMs - this.releasing.start) / 1000;
      if (t < DROP_SECONDS) {
        out.armR = { ...this.midPose };
        expr = this.releasing.name;
        exprAmt = 1 - smoothstep(t / DROP_SECONDS);
      } else {
        this.releasing = null;
      }
    }

    // 手勢搭配的表情
    if (expr === 'peace') {
      out.face.ParamMouthForm = 0.9 * exprAmt;
      out.face.ParamEyeLSmile = 0.5 * exprAmt;
      out.face.ParamEyeRSmile = 0.5 * exprAmt;
      out.face.ParamAngleZ = -6 * exprAmt;
      out.face.ParamCheek = 0.4 * exprAmt;
    } else if (expr === 'thumb') {
      out.face.ParamMouthForm = 1.0 * exprAmt;
      out.face.ParamEyeLSmile = 0.35 * exprAmt;
      out.face.ParamEyeRSmile = 0.35 * exprAmt;
      out.face.ParamAngleZ = 4 * exprAmt;
    } else if (expr === 'chin') {
      out.face.ParamEyeBallX = 0.35 * exprAmt;
      out.face.ParamEyeBallY = 0.45 * exprAmt;
      out.face.ParamBrowLY = 0.25 * exprAmt;
      out.face.ParamBrowRY = 0.25 * exprAmt;
      out.face.ParamMouthForm = -0.15 * exprAmt;
      out.face.ParamAngleZ = 5 * exprAmt;
      out.headKeep = 1 - 0.8 * exprAmt;
    }

    // 哈哈笑：瞇眼張嘴，頭跟身體上下抖（開頭最用力，慢慢收）
    if (this.laughStart !== null) {
      const t = (nowMs - this.laughStart) / 1000;
      if (t >= LAUGH_SECONDS) {
        this.laughStart = null;
      } else {
        const env = Math.min(smoothstep(t / 0.15), smoothstep((LAUGH_SECONDS - t) / 0.5));
        const shake = Math.sin(t * Math.PI * 2 * 5.2);
        const decay = 1 - 0.45 * (t / LAUGH_SECONDS);
        out.face.ParamEyeLOpen = -env; // 疊加到原本的睜眼值上，接近閉眼
        out.face.ParamEyeROpen = -env;
        out.face.ParamEyeLSmile = Math.max(out.face.ParamEyeLSmile ?? 0, env);
        out.face.ParamEyeRSmile = Math.max(out.face.ParamEyeRSmile ?? 0, env);
        out.face.ParamMouthForm = Math.max(out.face.ParamMouthForm ?? 0, env);
        out.face.ParamMouthOpenY = env * (0.55 + 0.25 * Math.abs(shake) * decay);
        out.face.ParamCheek = Math.max(out.face.ParamCheek ?? 0, 0.6 * env);
        out.face.ParamAngleY = (out.face.ParamAngleY ?? 0) + env * (3 + 4 * shake * decay);
        out.face.ParamAngleZ = (out.face.ParamAngleZ ?? 0) + env * 4;
        out.face.ParamBodyAngleY = env * 3 * shake * decay;
      }
    }
    return out;
  }
}
