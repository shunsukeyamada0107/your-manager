"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatClockTime } from "@/lib/clock";

// キャストが自分で押す出勤・退勤ページ（ログイン不要）。
// 名前を選ぶ → 4桁の暗証番号 → 出勤／退勤 → 完了（3秒で最初に戻る）
type StaffItem = { id: string; name: string; working: boolean };
type Status = { name: string; working: boolean; clockIn: string | null; forgotDate: string | null };
type Done = { done: "in" | "out"; name: string; pressedAt: string; countedAt: string; forgotDate?: string | null };

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

function jstNow() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return {
    time: `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`,
    date: `${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${WEEK[d.getUTCDay()]}）`,
  };
}

// 押した時刻から、給料計算に使う時刻の見込み（サーバーと同じルール）
function previewCounted(action: "in" | "out", clockIn: string | null): Date {
  const half = 30 * 60 * 1000;
  const nowMin = Math.floor(Date.now() / 60000) * 60000;
  if (action === "in") return new Date(Math.ceil(nowMin / half) * half);
  const out = new Date(Math.floor(Date.now() / half) * half);
  return clockIn && out < new Date(clockIn) ? new Date(clockIn) : out;
}

const fmtDate = (ymd: string) => `${Number(ymd.slice(5, 7))}月${Number(ymd.slice(8, 10))}日`;

export default function ClockPage({ params }: { params: { token: string } }) {
  const api = `/api/clock/${encodeURIComponent(params.token)}`;
  const [storeName, setStoreName] = useState("");
  const [cutoff, setCutoff] = useState(6);
  const [staff, setStaff] = useState<StaffItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(jstNow());
  const [selected, setSelected] = useState<StaffItem | null>(null);
  const [pin, setPin] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const backTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadStaff = useCallback(async () => {
    try {
      const res = await fetch(api, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        setLoadError(json.error ?? "読み込めませんでした。");
        return;
      }
      setStoreName(json.storeName);
      setCutoff(json.cutoffHour);
      setStaff(json.staff);
      setLoadError(null);
    } catch {
      setLoadError("通信できませんでした。電波を確認して、ページを開き直してください。");
    }
  }, [api]);

  useEffect(() => {
    loadStaff();
    const t = setInterval(() => setNow(jstNow()), 10000);
    return () => clearInterval(t);
  }, [loadStaff]);

  function reset() {
    if (backTimer.current) clearTimeout(backTimer.current);
    setSelected(null);
    setPin("");
    setStatus(null);
    setDone(null);
    setError(null);
    loadStaff();
  }

  async function post(body: Record<string, string>) {
    const res = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, json };
  }

  async function checkPin(full: string) {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, json } = await post({ staffId: selected.id, pin: full, action: "status" });
      if (!ok) {
        setError(json.error ?? "確認できませんでした。");
        setPin("");
        return;
      }
      setStatus(json);
    } catch {
      setError("通信できませんでした。もう一度入れてください。");
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  function pressKey(k: string) {
    if (busy) return;
    setError(null);
    if (k === "del") {
      setPin((p) => p.slice(0, -1));
      return;
    }
    if (pin.length >= 4) return;
    const next = pin + k;
    setPin(next);
    if (next.length === 4) checkPin(next);
  }

  async function punch(action: "in" | "out") {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, json } = await post({ staffId: selected.id, pin, action });
      if (!ok) {
        setError(json.error ?? "記録できませんでした。");
        return;
      }
      setDone(json);
      // 一覧の「出勤中」をすぐ反映（再読み込みの結果を待たない）
      setStaff((list) => list?.map((x) => (x.id === selected.id ? { ...x, working: action === "in" } : x)) ?? list);
      backTimer.current = setTimeout(reset, 3000);
    } catch {
      setError("通信できませんでした。もう一度押してください。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="min-h-screen flex justify-center px-4 py-6">
      <div className="w-full max-w-sm space-y-4">
        <div className="text-center">
          <div className="text-sm text-gray-400">{storeName || "出勤・退勤"}</div>
          <div className="text-4xl font-bold text-gold tabular-nums">{now.time}</div>
          <div className="text-xs text-gray-500">{now.date}</div>
        </div>

        {loadError && (
          <div className="rounded-xl border border-rose/50 bg-rose/10 p-4 text-sm text-rose text-center">{loadError}</div>
        )}

        {/* 4. 完了 */}
        {done && (
          <div className="rounded-xl border border-line bg-bg2 p-6 text-center space-y-3">
            <div className="text-4xl text-good">✓</div>
            <div className="text-lg font-bold">
              {done.name}さん、{done.done === "in" ? "出勤しました" : "おつかれさまでした"}
            </div>
            <div className="text-sm text-gray-400 leading-relaxed">
              押した時間 {formatClockTime(done.pressedAt, cutoff)}
              <br />
              給料は{" "}
              <span className="text-gray-200 font-bold">{formatClockTime(done.countedAt, cutoff)}</span>{" "}
              {done.done === "in" ? "から計算" : "まで計算"}
            </div>
            {done.forgotDate && (
              <div className="text-xs text-warn">
                {fmtDate(done.forgotDate)}の退勤が押されていません。お店に伝えてください。
              </div>
            )}
            <div className="text-xs text-gray-500">間違えた時はお店に伝えてください</div>
            <button onClick={reset} className="w-full rounded-md border border-line py-2 text-sm text-gray-300">
              最初に戻る
            </button>
          </div>
        )}

        {/* 3. 出勤／退勤 */}
        {!done && selected && status && (
          <div className="rounded-xl border border-line bg-bg2 p-5 space-y-4">
            <div className="text-center">
              <div className="text-lg font-bold">{status.name}さん</div>
              <div className="text-xs text-gray-400">
                {status.working && status.clockIn
                  ? `${formatClockTime(status.clockIn, cutoff)}から出勤中`
                  : "まだ出勤していません"}
              </div>
            </div>
            {status.forgotDate && !status.working && (
              <div className="rounded-md bg-warn/10 border border-warn/40 p-2 text-xs text-warn">
                {fmtDate(status.forgotDate)}の退勤が押されていません。お店に伝えてください（今日の出勤は押せます）。
              </div>
            )}
            <button
              onClick={() => punch(status.working ? "out" : "in")}
              disabled={busy}
              className={`w-full rounded-xl py-5 text-xl font-bold disabled:opacity-50 ${
                status.working ? "border-2 border-gold text-gold" : "bg-gold text-bg"
              }`}
            >
              {busy ? "記録中…" : status.working ? "退勤する" : "出勤する"}
            </button>
            <div className="rounded-md bg-elevated p-3 text-sm text-gray-400 leading-relaxed">
              今 {now.time}
              <br />
              給料は{" "}
              <span className="text-gray-200 font-bold">
                {formatClockTime(previewCounted(status.working ? "out" : "in", status.clockIn), cutoff)}
              </span>{" "}
              {status.working ? "まで計算（30分単位で切り捨て）" : "から計算（30分単位で切り上げ）"}
            </div>
            {error && <p className="text-rose text-sm text-center">{error}</p>}
            <button onClick={reset} className="w-full text-sm text-gray-500 py-1">
              やめる
            </button>
          </div>
        )}

        {/* 2. 暗証番号 */}
        {!done && selected && !status && (
          <div className="rounded-xl border border-line bg-bg2 p-5 space-y-4">
            <div className="text-center">
              <div className="text-lg font-bold">{selected.name}さん</div>
              <div className="text-xs text-gray-400">暗証番号（4桁）を入れてください</div>
            </div>
            <div className="flex justify-center gap-4">
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  className={`h-4 w-4 rounded-full border-2 ${i < pin.length ? "bg-gold border-gold" : "border-gray-500"}`}
                />
              ))}
            </div>
            {error && <p className="text-rose text-sm text-center">{error}</p>}
            <div className="grid grid-cols-3 gap-2">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
                <button
                  key={k}
                  onClick={() => pressKey(k)}
                  disabled={busy}
                  className="rounded-xl border border-line bg-elevated py-4 text-2xl font-bold active:bg-gold/20"
                >
                  {k}
                </button>
              ))}
              <button onClick={reset} className="rounded-xl border border-line py-4 text-sm text-gray-400">
                戻る
              </button>
              <button
                onClick={() => pressKey("0")}
                disabled={busy}
                className="rounded-xl border border-line bg-elevated py-4 text-2xl font-bold active:bg-gold/20"
              >
                0
              </button>
              <button
                onClick={() => pressKey("del")}
                aria-label="1文字消す"
                className="rounded-xl border border-line py-4 text-lg text-gray-400"
              >
                ⌫
              </button>
            </div>
          </div>
        )}

        {/* 1. 名前を選ぶ */}
        {!done && !selected && staff && (
          <div className="space-y-2">
            <div className="text-xs text-gray-400 text-center">自分の名前を押してください</div>
            {staff.length === 0 ? (
              <div className="rounded-xl border border-line p-4 text-sm text-gray-400 text-center">
                暗証番号が決まっているスタッフがいません。お店に確認してください。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {staff.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setSelected(s)}
                    className={`rounded-xl border py-4 px-2 text-base font-bold ${
                      s.working ? "border-good/60 bg-good/10 text-good" : "border-line bg-bg2"
                    }`}
                  >
                    {s.name}
                    {s.working && <span className="block text-xs font-normal">出勤中</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
