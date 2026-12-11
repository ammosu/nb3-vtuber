/**
 * 手臂控制：抬手（ParamArmRaise*）與彎手肘（ParamElbow*）。
 *
 * 來源優先順序：攝影機追到的手 > 按鍵觸發的揮手動畫 > 放下。
 * 每個來源只給「目標值」，這裡統一做平滑，換來源時不會跳。
 */

export type ArmSide = 'L' | 'R';

export interface ArmPose {
  raise: number; // 0 = 垂下，1 = 往外抬約 80°
  elbow: number; // 0 = 打直，1 = 往上彎約 140°
}

const WAVE_SECONDS = 2.6;
const WAVE_IN = 0.35;
const WAVE_OUT = 0.45;
const WAVE_RAISE = 0.75;
const WAVE_ELBOW = 0.62;
const WAVE_SWING = 0.2;
const WAVE_HZ = 2.1;

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

export class ArmController {
  private waveStart: Record<ArmSide, number | null> = { L: null, R: null };
  private tracked: Record<ArmSide, ArmPose | null> = { L: null, R: null };
  private current: Record<ArmSide, ArmPose> = {
    L: { raise: 0, elbow: 0 },
    R: { raise: 0, elbow: 0 },
  };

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

  private waveTarget(side: ArmSide, nowMs: number): ArmPose | null {
    const s = this.waveStart[side];
    if (s === null) return null;
    const t = (nowMs - s) / 1000;
    if (t >= WAVE_SECONDS) {
      this.waveStart[side] = null;
      return null;
    }
    const env = Math.min(smoothstep(t / WAVE_IN), smoothstep((WAVE_SECONDS - t) / WAVE_OUT));
    const swingGate = smoothstep((t - WAVE_IN * 0.6) / 0.25);
    const swing = Math.sin((t - WAVE_IN * 0.6) * Math.PI * 2 * WAVE_HZ) * WAVE_SWING * swingGate;
    return { raise: WAVE_RAISE * env, elbow: (WAVE_ELBOW + swing) * env };
  }

  /** 回傳這一格要用的姿勢（已平滑）。 */
  update(dt: number, nowMs: number): Record<ArmSide, ArmPose> {
    for (const side of ['L', 'R'] as ArmSide[]) {
      const wave = this.waveTarget(side, nowMs);
      const target = this.tracked[side] ?? wave ?? { raise: 0, elbow: 0 };
      // 追蹤來的值較抖，平滑多一點；動畫本身已經平順，跟緊一點才看得出揮動
      const rate = this.tracked[side] ? 14 : wave ? 30 : 9;
      const a = 1 - Math.exp(-rate * dt);
      const c = this.current[side];
      c.raise += (target.raise - c.raise) * a;
      c.elbow += (target.elbow - c.elbow) * a;
    }
    return this.current;
  }
}
