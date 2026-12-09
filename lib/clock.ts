// キャストが自分で押す出勤・退勤（打刻ページ）の時間ルール。
// サーバー（UTC）でも日本時間で営業日を決められるよう、端末のタイムゾーンに頼らず計算する。

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const HALF_HOUR_MS = 30 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// 日本時間での営業日（切り替え時刻より前は前日扱い）。YYYY-MM-DD
export function businessDateJst(d: Date, cutoffHour: number): string {
  const jst = new Date(d.getTime() + JST_OFFSET_MS);
  if (jst.getUTCHours() < cutoffHour) jst.setUTCDate(jst.getUTCDate() - 1);
  return jst.toISOString().slice(0, 10);
}

// 出勤：30分単位で切り上げ（20:35 → 21:00、20:30ちょうどは20:30のまま）。秒は切り捨ててから判定する
export function roundClockIn(d: Date): Date {
  const minutes = Math.floor(d.getTime() / MINUTE_MS) * MINUTE_MS;
  return new Date(Math.ceil(minutes / HALF_HOUR_MS) * HALF_HOUR_MS);
}

// 退勤：30分単位で切り捨て（25:20 → 25:00）。出勤より前にはしない（働いた時間はマイナスにならない）
export function roundClockOut(d: Date, clockIn: Date): Date {
  const out = new Date(Math.floor(d.getTime() / HALF_HOUR_MS) * HALF_HOUR_MS);
  return out < clockIn ? new Date(clockIn) : out;
}

// 日本時間の「HH:MM」。切り替え時刻をまたいだ深夜は24時以降で表す（例：翌1:00 → 25:00）
export function formatClockTime(iso: string | Date, cutoffHour: number): string {
  const jst = new Date(new Date(iso).getTime() + JST_OFFSET_MS);
  let h = jst.getUTCHours();
  if (h < cutoffHour) h += 24;
  return `${h}:${String(jst.getUTCMinutes()).padStart(2, "0")}`;
}

export const CLOCK_PIN_PATTERN = /^[0-9]{4}$/;
export const CLOCK_MAX_FAILED = 5; // この回数続けて間違えたら、しばらく押せなくする
export const CLOCK_LOCK_MINUTES = 5;
