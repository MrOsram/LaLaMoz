/**
 * Platform pulse — civilization rule of LaLaMoz Crusader:
 *   «هر تصمیمی که کاربر در پلتفرم می‌گیرد، مستقیم یا غیرمستقیم روی مردم قلمرو اثر می‌گذارد.»
 *
 * Same-origin, zero-network bridge: reads the platform state
 * (`localStorage['aop.state.v1']`) that app.js already persists — quests,
 * health days (water/sleep/meals/workouts), streak and XP — and turns it
 * into a single daily morale pulse for the realm. No API calls, no server,
 * a few hundred bytes at most.
 *
 * Semantics inside Sim: `team.penalty > 0` hurts popularity
 * (see popParts.penalty in calcStats), negative penalty lifts it — the
 * same lever the royal festival uses.
 */
const PLATFORM_KEY = 'aop.state.v1';
const PULSE_MARKER = 'lc-platform-pulse.v1';
const CACHE_MS = 10_000;

export interface PlatformPulse {
  /** 0–100 activity score of the platform user's real life today. */
  score: number;
  /** Completed quests ever. */
  done: number;
  /** Consecutive days with any health activity. */
  streak: number;
  /** Whether today already has water/sleep/meal/workout entries. */
  healthToday: boolean;
  literacy: number;
  diabetes: number;
  studyTasks: number;
  highSugarDays: number;
}

let cache: { at: number; value: PlatformPulse | null } | null = null;

function dayKey(d: Date): string {
  const t = new Date(d.getTime() - d.getTimezoneOffset() * 6e4);
  return t.toISOString().slice(0, 10);
}

function isDayActive(h: unknown): boolean {
  if (!h || typeof h !== 'object') return false;
  const x = h as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const meals = Array.isArray(x.meals) ? x.meals.length : 0;
  const workouts = Array.isArray(x.workouts) ? x.workouts.length : 0;
  return n(x.water) > 0 || n(x.sleep) > 0 || meals > 0 || workouts > 0;
}

/** Fictional indicators based on recorded activities, never a medical inference. */
export function lifeIndicators(st: any, now = new Date()) {
  const norm = (s: unknown) => String(s || '').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').toLowerCase();
  const quests = Array.isArray(st?.quests) ? st.quests : [];
  const studyTasks = quests.filter((q: any) => q && (q.status === 'done' || q.done === true || q.completed === true) &&
    /درس|مطالع|یادگیر|آموزش|کتاب|تحصیل|study|reading|learn/.test(norm(q.title)) &&
    !/نخوان|نخون|بدون درس|ترک مطالعه/.test(norm(q.title))).length;
  let highSugarDays = 0;
  const health = st?.health && typeof st.health === 'object' ? st.health : {};
  for (let i = 0; i < 30; i++) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    const meals = health[dayKey(d)]?.meals;
    if (!Array.isArray(meals)) continue;
    const sweets = meals.filter((m: any) => {
      const name = norm(m?.name);
      return !/بدون قند|بی قند|بدون شکر|sugar.free/.test(name) &&
        /قند|شکر|شیرینی|آبنبات|نوشابه|کیک|شکلات|candy|sugar|soda/.test(name);
    }).length;
    if (sweets >= 3) highSugarDays++;
  }
  return { studyTasks, highSugarDays, literacy: Math.min(100, 20 + studyTasks * 4),
    diabetes: Math.min(60, highSugarDays * 4) };
}

/** Read + score the platform state. Cached for 10s (snapshots rebuild often). */
export function readPlatformScore(): PlatformPulse | null {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  let value: PlatformPulse | null = null;
  try {
    const raw = localStorage.getItem(PLATFORM_KEY);
    if (raw) {
      const st = JSON.parse(raw);
      const quests: unknown[] = Array.isArray(st?.quests) ? st.quests : [];
      const done = quests.filter(
        (q) => !!q && typeof q === 'object' &&
          ((q as Record<string, unknown>).done === true ||
            (q as Record<string, unknown>).completed === true ||
            (q as Record<string, unknown>).status === 'done')
      ).length;
      const health: Record<string, unknown> =
        st?.health && typeof st.health === 'object' ? st.health : {};
      const today = dayKey(new Date());
      const healthToday = isDayActive(health[today]);
      let streak = 0;
      for (let i = 0; i < 60; i++) {
        const key = dayKey(new Date(Date.now() - i * 864e5));
        if (isDayActive(health[key])) streak++;
        else if (i > 0) break;
      }
      const xp = typeof st?.economy?.xp === 'number' ? st.economy.xp : 0;
      const score = Math.max(0, Math.min(100,
        Math.min(40, done * 4) +
        (healthToday ? 30 : 0) +
        Math.min(20, streak * 4) +
        Math.min(10, Math.floor(xp / 400))));
      value = { score, done, streak, healthToday, ...lifeIndicators(st) };
    }
  } catch { /* corrupt or unavailable state → no pulse */ }
  cache = { at: now, value };
  return value;
}

/**
 * Apply the once-per-calendar-day pulse to the player's realm.
 * Returns true when a pulse was applied this call.
 */
export function applyPlatformPulse(sim: {
  teams?: Array<{ alive: boolean; penalty: number; penaltyT: number }>;
  say?: (msg: string, kind: 'info' | 'warn' | 'good' | 'bad', team?: number) => void;
}): string | null {
  try {
    const p = readPlatformScore();
    if (!p) return null;
    const today = dayKey(new Date());
    let mark: { day?: string } | null = null;
    try { mark = JSON.parse(localStorage.getItem(PULSE_MARKER) || 'null'); } catch { mark = null; }
    if (mark && mark.day === today) return null;
    const t = sim?.teams?.[0];
    if (!t || !t.alive) return null;

    // High activity lifts morale (penalty↓), neglect drags it down — capped
    // exactly like the festival lever (-16 floor stays safe for saves).
    const lift = p.score >= 55 ? -(4 + Math.round(p.score / 20))
      : p.score <= 25 ? 5 : 0;
    t.penalty = Math.max(-16, Math.min(40, t.penalty + lift));
    t.penaltyT = Math.max(t.penaltyT, 90);

    const msg = lift < 0
      ? `پالس پلتفرم: ${p.done} ماموریت تمام‌شده و ${p.streak} روز پیوستهٔ سلامت — شهروندان از زندگیِ تو انرژی گرفتند.`
      : lift > 0
        ? 'پالس پلتفرم: امروز در پلتفرم کم‌کار بودی — شهروندان دلگیرند و پادشاه بی‌شکیباست.'
        : `پالس پلتفرم: فعالیت پلتفرم معمولی است (سطح ${p.score} از ۱۰۰).`;
    sim.say?.(msg, lift < 0 ? 'good' : lift > 0 ? 'warn' : 'info', 0);

    try { localStorage.setItem(PULSE_MARKER, JSON.stringify({ day: today, score: p.score })); } catch { /* ignore */ }
    return msg;
  } catch { return null; }
}
