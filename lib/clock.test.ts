import { describe, expect, it } from "vitest";
import { businessDateJst, formatClockTime, roundClockIn, roundClockOut } from "./clock";

// 日本時間の日時をDateにする
const jst = (s: string) => new Date(`${s}+09:00`);

describe("clock rules", () => {
  it("rounds clock-in up to the next half hour", () => {
    expect(roundClockIn(jst("2026-12-09T20:35:00")).toISOString()).toBe(jst("2026-12-09T21:00:00").toISOString());
    expect(roundClockIn(jst("2026-12-09T08:35:00")).toISOString()).toBe(jst("2026-12-09T09:00:00").toISOString());
    expect(roundClockIn(jst("2026-12-09T09:35:00")).toISOString()).toBe(jst("2026-12-09T10:00:00").toISOString());
    // ちょうどの時刻はそのまま（秒は見ない）
    expect(roundClockIn(jst("2026-12-09T20:30:40")).toISOString()).toBe(jst("2026-12-09T20:30:00").toISOString());
  });

  it("rounds clock-out down to the half hour, never before clock-in", () => {
    const inAt = jst("2026-12-09T21:00:00");
    expect(roundClockOut(jst("2026-12-10T01:20:00"), inAt).toISOString()).toBe(jst("2026-12-10T01:00:00").toISOString());
    expect(roundClockOut(jst("2026-12-09T21:10:00"), inAt).toISOString()).toBe(inAt.toISOString());
    expect(roundClockOut(jst("2026-12-09T20:50:00"), inAt).toISOString()).toBe(inAt.toISOString());
  });

  it("uses the Japan business day with the cutoff hour", () => {
    expect(businessDateJst(jst("2026-12-09T20:35:00"), 4)).toBe("2026-12-09");
    expect(businessDateJst(jst("2026-12-10T01:20:00"), 4)).toBe("2026-12-09");
    expect(businessDateJst(jst("2026-12-10T04:00:00"), 4)).toBe("2026-12-10");
  });

  it("shows late-night times past 24:00", () => {
    expect(formatClockTime(jst("2026-12-09T21:00:00"), 4)).toBe("21:00");
    expect(formatClockTime(jst("2026-12-10T01:05:00"), 4)).toBe("25:05");
  });
});
