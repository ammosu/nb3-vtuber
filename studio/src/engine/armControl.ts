/**
 * 手臂控制：抬手（ParamArmRaise*）、彎手肘（ParamElbow*）、手腕（ParamWrist*），
 * 以及揮手時連帶的身體動作（身體／頭傾斜、笑）。
 *
 * 來源優先順序：攝影機追到的手 > 按鍵觸發的揮手動畫 > 放下。
 * 每個來源只給「目標值」，這裡統一做平滑：
 * - 揮手動畫用彈簧（會稍微衝過頭再回來），追蹤用一階平滑（避免放大抖動）。
 * - 手腕跟在手肘後面：手肘擺得快時，手腕會往反方向甩，像真人揮手時手掌落後半拍。
 */

export type ArmSide = 'L' | 'R';

export interface ArmPose {
  raise: number; // 0 = 垂下，1 = 往外抬約 80°
  elbow: number; // 0 = 打直，1 = 往上彎約 140°
}

export interface ArmFrame {
  L: ArmPose & { wrist: number };
  R: ArmPose & { wrist: number };
  /** 身體左右傾（度），加到 ParamBodyAngleZ */
  bodyZ: number;
  /** 頭左右歪（度），加到 ParamAngleZ */
  headZ: number;
  /** 0..1，按鍵揮手時的笑容 */
  smile: number;
}

const WAVE_SECONDS = 2.6;
const WAVE_IN = 0.35;
const WAVE_OUT = 0.5;
const WAVE_SWING = 0.1;
const WAVE_HZ = 2.1;

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

interface SideState {
  raise: number;
  elbow: number;
  vRaise: number;
  vElbow: number;
  elbowLag: number;
  wrist: number;
}

export class ArmController {
  private waveStart: Record<ArmSide, number | null> = { L: null, R: null };
  private tracked: Record<ArmSide, ArmPose | null> = { L: null, R: null };
  private s: Record<ArmSide, SideState> = {
    L: { raise: 0, elbow: 0, vRaise: 0, vElbow: 0, elbowLag: 0, wrist: 0 },
    R: { raise: 0, elbow: 0, vRaise: 0, vElbow: 0, elbowLag: 0, wrist: 0 },
  };
  private waveRaise = 0.75;
  private waveElbow = 0.62;
  private smile = 0;
  private bodyZ = 0;
  private headZ = 0;

  /** 揮手時要停在的姿勢；模型有舉手差分時，設成差分圖本身的角度，畫面上就不會轉歪。 */
  setWavePose(raise: number, elbow: number): void {
    this.waveRaise = raise;
    this.waveElbow = elbow;
  }

  /** 播放一次揮手；正在揮的話重新計時。 */
  triggerWave(side: ArmSide, nowMs: number): void {
    this.waveStart[side] = nowMs;
  }

  isWaving(side: ArmSide, nowMs: number): boolean {
    const s = this.waveStart[side];
    return s !== null && (nowMs - s) / 1000 < WAVE_SECONDS;
  }

  /** 攝影機追到的手（null = 這一側沒追到）。 */
  setTracked(side: ArmSide, pose: ArmPose | null): void {
    this.tracked[side] = pose;
  }

  /** 手垂著時的小動作：兩手不同步地輕晃，手肘隨呼吸般微彎。 */
  private idleTarget(side: ArmSide, nowMs: number): ArmPose {
    const t = nowMs / 1000;
    const ph = side === 'R' ? 0 : 1.7;
    return {
      raise: 0.018 * Math.sin(t * 0.83 + ph) + 0.008 * Math.sin(t * 2.1 + ph * 2.3),
      elbow: 0.035 + 0.03 * Math.sin(t * 0.61 + ph * 1.3) + 0.01 * Math.sin(t * 1.7 + ph),
    };
  }

  private waveTarget(side: ArmSide, nowMs: number): ArmPose | null {
    const s = this.waveStart[side];
    if (s === null) return null;
    const t = (nowMs - s) / 1000;
    if (t >= WAVE_SECONDS) {
      this.waveStart[side] = null;
      return null;
    }
    const env = Math.min(smoothstep((t - 0.08) / WAVE_IN), smoothstep((WAVE_SECONDS - t) / WAVE_OUT));
    // 起手前先往下沉一點點（預備動作），再抬起來
    const dip = t < 0.2 ? -0.05 * Math.sin((t / 0.2) * Math.PI) : 0;
    const swingGate = smoothstep((t - WAVE_IN * 0.8) / 0.3);
    const swing = Math.sin((t - WAVE_IN * 0.8) * Math.PI * 2 * WAVE_HZ) * WAVE_SWING * swingGate;
    return { raise: this.waveRaise * env + dip, elbow: (this.waveElbow + swing) * env };
  }

  /** 回傳這一格要用的姿勢（已平滑）。 */
  update(dt: number, nowMs: number): ArmFrame {
    dt = Math.min(dt, 0.05);
    let waving = 0;
    for (const side of ['L', 'R'] as ArmSide[]) {
      const wave = this.waveTarget(side, nowMs);
      if (wave) waving = 1;
      const target = this.tracked[side] ?? wave ?? this.idleTarget(side, nowMs);
      const c = this.s[side];
      if (this.tracked[side]) {
        // 追蹤值較抖：一階平滑，速度歸零
        const a = 1 - Math.exp(-14 * dt);
        c.raise += (target.raise - c.raise) * a;
        c.elbow += (target.elbow - c.elbow) * a;
        c.vRaise = 0;
        c.vElbow = 0;
      } else {
        // 彈簧：阻尼比 < 1，抬手時會稍微衝過頭再回來；放下時比較慢、不回彈
        // 放下時慢一點，但到底還是會輕輕晃一下，像手臂有重量
        const lowering = !wave && target.elbow < c.elbow - 0.05;
        const w = lowering ? 8 : wave ? 22 : 12;
        const zeta = lowering ? 0.62 : 0.55;
        const step = (x: number, v: number, goal: number): [number, number] => {
          const acc = w * w * (goal - x) - 2 * zeta * w * v;
          v += acc * dt;
          return [x + v * dt, v];
        };
        [c.raise, c.vRaise] = step(c.raise, c.vRaise, target.raise);
        [c.elbow, c.vElbow] = step(c.elbow, c.vElbow, target.elbow);
        c.raise = Math.max(-0.3, Math.min(1.05, c.raise));
      }
      // 手腕：落後手肘半拍，往反方向甩
      c.elbowLag += (c.elbow - c.elbowLag) * (1 - Math.exp(-7 * dt));
      const wristTarget = Math.max(-1, Math.min(1, (c.elbowLag - c.elbow) * 4.5));
      c.wrist += (wristTarget - c.wrist) * (1 - Math.exp(-20 * dt));
    }

    // 連帶動作：身體往反側微傾、頭往舉手那側歪，揮動時身體跟著一點點晃
    // 抬手程度：上臂抬起或前臂彎上來都算（舉手差分的上臂幾乎是垂著的）
    const lift = (side: ArmSide) => smoothstep(Math.max(this.s[side].raise / 0.7, (this.s[side].elbow - 0.15) / 0.6));
    const liftR = lift('R');
    const liftL = lift('L');
    const sway = (this.s.R.elbow - this.waveElbow) * liftR - (this.s.L.elbow - this.waveElbow) * liftL;
    const bodyTarget = (liftL - liftR) * 2.2 + sway * 2.0;
    const headTarget = (liftR - liftL) * 5.0 + sway * 3.0;
    const k = 1 - Math.exp(-8 * dt);
    this.bodyZ += (bodyTarget - this.bodyZ) * k;
    this.headZ += (headTarget - this.headZ) * k;
    this.smile += (waving - this.smile) * (1 - Math.exp(-(waving ? 10 : 4) * dt));

    return {
      L: { raise: this.s.L.raise, elbow: this.s.L.elbow, wrist: this.s.L.wrist },
      R: { raise: this.s.R.raise, elbow: this.s.R.elbow, wrist: this.s.R.wrist },
      bodyZ: this.bodyZ,
      headZ: this.headZ,
      smile: this.smile,
    };
  }
}
