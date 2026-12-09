import { NextResponse } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabaseAdmin";
import { effectiveHourlyWage, type Staff } from "@/lib/types";
import {
  CLOCK_LOCK_MINUTES,
  CLOCK_MAX_FAILED,
  CLOCK_PIN_PATTERN,
  businessDateJst,
  roundClockIn,
  roundClockOut,
} from "@/lib/clock";

// キャストが自分で押す出勤・退勤。ログイン不要の打刻ページから呼ぶので、
// お店ごとの推測できないURL（stores.clock_token）と、スタッフごとの4桁の暗証番号で確認する。
// 返すのは打刻に必要な情報だけ（売上・給料・暗証番号は返さない）
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StoreRow = {
  id: string;
  name: string;
  business_day_cutoff_hour: number | null;
  accent_color: string | null;
  theme: string | null;
};
type StaffRow = Pick<
  Staff,
  "id" | "name" | "active" | "hourly_wage" | "special_wage" | "special_wage_days" | "special_wage_holiday"
> & { clock_pin: string | null; clock_pin_failed: number | null; clock_locked_until: string | null };

const err = (message: string, status: number) => NextResponse.json({ error: message }, { status });

async function findStore(token: string) {
  if (!token || token.length < 16) return null;
  const admin = createAdminSupabaseClient();
  const { data } = await admin
    .from("stores")
    .select("id, name, business_day_cutoff_hour, accent_color, theme")
    .eq("clock_token", token)
    .maybeSingle();
  return (data as StoreRow | null) ?? null;
}

// 名前の一覧（暗証番号が決まっている在籍スタッフだけ）と、今日出勤中かどうか
export async function GET(_req: Request, { params }: { params: { token: string } }) {
  const store = await findStore(params.token);
  if (!store) return err("このページは使えません。お店に新しいURLを確認してください。", 404);
  const admin = createAdminSupabaseClient();
  const cutoff = store.business_day_cutoff_hour ?? 6;
  const today = businessDateJst(new Date(), cutoff);
  const [{ data: staff }, { data: open }] = await Promise.all([
    admin
      .from("staff")
      .select("id, name")
      .eq("store_id", store.id)
      .eq("active", true)
      .not("clock_pin", "is", null)
      .order("name"),
    admin
      .from("attendance")
      .select("staff_id, clock_in")
      .eq("store_id", store.id)
      .eq("business_date", today)
      .is("clock_out", null),
  ]);
  const openIn = new Map((open ?? []).map((a) => [a.staff_id as string, a.clock_in as string]));
  return NextResponse.json({
    storeName: store.name,
    cutoffHour: cutoff,
    // 打刻ページも設定タブのブランドカラー・明暗テーマに合わせる
    accentColor: store.accent_color ?? "#DCA84E",
    theme: store.theme === "light" ? "light" : "dark",
    staff: (staff ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      working: openIn.has(s.id),
      clockIn: openIn.get(s.id) ?? null,
    })),
  });
}

// action: status=暗証番号の確認と今の状態 / in=出勤 / out=退勤
export async function POST(req: Request, { params }: { params: { token: string } }) {
  const store = await findStore(params.token);
  if (!store) return err("このページは使えません。お店に新しいURLを確認してください。", 404);
  const body = (await req.json().catch(() => ({}))) as { staffId?: string; pin?: string; action?: string };
  const action = body.action === "in" || body.action === "out" ? body.action : "status";
  if (typeof body.staffId !== "string" || typeof body.pin !== "string" || !CLOCK_PIN_PATTERN.test(body.pin)) {
    return err("暗証番号は4桁の数字で入れてください。", 400);
  }

  const admin = createAdminSupabaseClient();
  const { data: staffData } = await admin
    .from("staff")
    .select(
      "id, name, active, hourly_wage, special_wage, special_wage_days, special_wage_holiday, clock_pin, clock_pin_failed, clock_locked_until"
    )
    .eq("id", body.staffId)
    .eq("store_id", store.id)
    .maybeSingle();
  const s = staffData as StaffRow | null;
  if (!s || !s.active || !s.clock_pin) return err("このスタッフは打刻できません。お店に確認してください。", 404);

  const now = new Date();
  if (s.clock_locked_until && new Date(s.clock_locked_until) > now) {
    const mins = Math.ceil((new Date(s.clock_locked_until).getTime() - now.getTime()) / 60000);
    return err(`暗証番号を続けて間違えたため、あと${mins}分押せません。`, 429);
  }
  if (s.clock_pin !== body.pin) {
    const failed = (s.clock_pin_failed ?? 0) + 1;
    const lock = failed >= CLOCK_MAX_FAILED;
    await admin
      .from("staff")
      .update({
        clock_pin_failed: lock ? 0 : failed,
        clock_locked_until: lock ? new Date(now.getTime() + CLOCK_LOCK_MINUTES * 60000).toISOString() : null,
      })
      .eq("id", s.id);
    return err(
      lock
        ? `暗証番号を${CLOCK_MAX_FAILED}回間違えたため、${CLOCK_LOCK_MINUTES}分押せません。`
        : `暗証番号が違います（あと${CLOCK_MAX_FAILED - failed}回）。`,
      401
    );
  }
  if ((s.clock_pin_failed ?? 0) > 0 || s.clock_locked_until) {
    await admin.from("staff").update({ clock_pin_failed: 0, clock_locked_until: null }).eq("id", s.id);
  }

  const cutoff = store.business_day_cutoff_hour ?? 6;
  const today = businessDateJst(now, cutoff);
  const { data: openRows } = await admin
    .from("attendance")
    .select("id, business_date, clock_in")
    .eq("store_id", store.id)
    .eq("staff_id", s.id)
    .is("clock_out", null)
    .order("clock_in", { ascending: false });
  const openToday = (openRows ?? []).find((a) => a.business_date === today) ?? null;
  // 前の営業日に退勤を押し忘れている分（お店で直してもらう）
  const forgotDate = (openRows ?? []).find((a) => a.business_date < today)?.business_date ?? null;

  if (action === "status") {
    return NextResponse.json({
      name: s.name,
      working: !!openToday,
      clockIn: openToday?.clock_in ?? null,
      forgotDate,
      now: now.toISOString(),
    });
  }

  if (action === "in") {
    if (openToday) return err("もう出勤しています。退勤する時にもう一度押してください。", 409);
    const clockIn = roundClockIn(now);
    const { error } = await admin.from("attendance").insert({
      store_id: store.id,
      staff_id: s.id,
      business_date: today,
      clock_in: clockIn.toISOString(),
      clock_in_raw: now.toISOString(),
      clock_out: null,
      wage_snapshot: effectiveHourlyWage(s, today),
    });
    if (error) return err("出勤を記録できませんでした。もう一度押してください。", 500);
    return NextResponse.json({ done: "in", name: s.name, pressedAt: now.toISOString(), countedAt: clockIn.toISOString(), forgotDate });
  }

  if (!openToday) return err("今日の出勤が押されていません。お店に伝えてください。", 409);
  const clockOut = roundClockOut(now, new Date(openToday.clock_in));
  const { error } = await admin
    .from("attendance")
    .update({ clock_out: clockOut.toISOString(), clock_out_raw: now.toISOString() })
    .eq("id", openToday.id)
    .is("clock_out", null);
  if (error) return err("退勤を記録できませんでした。もう一度押してください。", 500);
  return NextResponse.json({ done: "out", name: s.name, pressedAt: now.toISOString(), countedAt: clockOut.toISOString() });
}
