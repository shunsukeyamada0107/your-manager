"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatClockTime } from "@/lib/clock";
import { THEME_PRESETS, type StoreTheme } from "@/lib/theme";
import { hexToRgbTriplet } from "@/lib/types";

// キャストが自分で押す出勤・退勤ページ（ログイン不要）。
// 名前を選ぶ → 4桁の暗証番号 → 出勤／退勤 → 完了（3秒で最初に戻る）
// 色は設定タブのブランドカラー・明暗テーマに合わせる
type StaffItem = { id: string; name: string; working: boolean; clockIn: string | null };
type Status = { name: string; working: boolean; clockIn: string | null; forgotDate: string | null };
type Done = { done: "in" | "out"; name: string; pressedAt: string; countedAt: string; forgotDate?: string | null };

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

function jstNow() {
  const d = new Date(Date.now() + 9 * 3600 * 1000);
  return {
    hm: `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`,
    date: `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${WEEK[d.getUTCDay()]}曜日`,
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

function ThemeStyle({ accent, theme }: { accent: string; theme: StoreTheme }) {
  const p = THEME_PRESETS[theme];
  return (
    <style>{`
      :root {
        --gold-rgb: ${hexToRgbTriplet(accent)};
        --bg2-rgb: ${p.bg2};
        --elevated-rgb: ${p.elevated};
        --line-rgb: ${p.line};
        --page-bg-rgb: ${p.pageBg};
        --page-text-rgb: ${p.pageText};
        --gray-200-rgb: ${p.gray200};
        --gray-300-rgb: ${p.gray300};
        --gray-400-rgb: ${p.gray400};
        --gray-500-rgb: ${p.gray500};
      }
      body { background: rgb(var(--page-bg-rgb)); }
    `}</style>
  );
}

export default function ClockPage({ params }: { params: { token: string } }) {
  const api = `/api/clock/${encodeURIComponent(params.token)}`;
  const [storeName, setStoreName] = useState("");
  const [cutoff, setCutoff] = useState(6);
  const [look, setLook] = useState<{ accent: string; theme: StoreTheme } | null>(null);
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
      setLook({ accent: json.accentColor, theme: json.theme === "light" ? "light" : "dark" });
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
      setStaff(
        (list) =>
          list?.map((x) =>
            x.id === selected.id ? { ...x, working: action === "in", clockIn: action === "in" ? json.countedAt : null } : x
          ) ?? list
      );
      backTimer.current = setTimeout(reset, 3000);
    } catch {
      setError("通信できませんでした。もう一度押してください。");
    } finally {
      setBusy(false);
    }
  }

  const step = done ? "done" : selected && status ? "punch" : selected ? "pin" : "list";

  return (
    <main className="min-h-screen flex justify-center">
      {look && <ThemeStyle accent={look.accent} theme={look.theme} />}
      <div className="w-full max-w-sm flex flex-col min-h-screen">
        {/* 時計（どの画面でも上に出す） */}
        <header className="px-6 pt-8 pb-6 border-b border-line">
          <div className="flex items-baseline justify-between text-xs text-gray-500">
            <span className="tracking-wide">{storeName}</span>
            <span>{now.date}</span>
          </div>
          <div className="mt-3 text-[64px] leading-none font-light tabular-nums tracking-tight text-gray-200">
            {now.hm}
          </div>
        </header>

        {loadError && <p className="px-6 py-6 text-sm text-rose">{loadError}</p>}

        {/* 1. 名前を選ぶ */}
        {step === "list" && staff && (
          <section className="flex-1">
            <h2 className="px-6 pt-5 pb-2 text-xs text-gray-500">名前を選んでください</h2>
            {staff.length === 0 ? (
              <p className="px-6 py-4 text-sm text-gray-400 leading-relaxed">
                暗証番号が決まっているスタッフがいません。お店に確認してください。
              </p>
            ) : (
              <ul className="border-t border-line">
                {staff.map((s) => (
                  <li key={s.id} className="border-b border-line">
                    <button
                      onClick={() => setSelected(s)}
                      className="w-full flex items-center justify-between px-6 py-4 text-left active:bg-elevated"
                    >
                      <span className="text-lg text-gray-200">{s.name}</span>
                      {s.working ? (
                        <span className="text-sm text-gold tabular-nums">
                          {s.clockIn ? `${formatClockTime(s.clockIn, cutoff)}〜 ` : ""}出勤中
                        </span>
                      ) : (
                        <span className="text-gray-500">›</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* 2. 暗証番号 */}
        {step === "pin" && selected && (
          <section className="flex-1 flex flex-col">
            <div className="px-6 pt-5 flex items-baseline justify-between">
              <span className="text-lg text-gray-200">{selected.name}</span>
              <button onClick={reset} className="text-sm text-gray-500">
                戻る
              </button>
            </div>
            <p className="px-6 mt-1 text-xs text-gray-500">暗証番号 4桁</p>
            <div className="flex justify-center gap-5 py-7">
              {[0, 1, 2, 3].map((i) => (
                <span
                  key={i}
                  className={`h-3 w-3 rounded-full ${i < pin.length ? "bg-gold" : "border border-gray-500"}`}
                />
              ))}
            </div>
            <p className="px-6 min-h-[1.25rem] text-sm text-rose text-center">{error}</p>
            <div className="mt-auto grid grid-cols-3 border-t border-line">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "del"].map((k, i) => (
                <button
                  key={i}
                  onClick={() => k && pressKey(k)}
                  disabled={busy || !k}
                  aria-label={k === "del" ? "1文字消す" : undefined}
                  className={`h-[72px] border-b border-line text-2xl text-gray-200 tabular-nums active:bg-elevated ${
                    i % 3 !== 2 ? "border-r" : ""
                  } ${k === "del" ? "text-base text-gray-400" : ""}`}
                >
                  {k === "del" ? "消す" : k}
                </button>
              ))}
            </div>
          </section>
        )}

        {/* 3. 出勤／退勤 */}
        {step === "punch" && status && (
          <section className="flex-1 flex flex-col px-6 pt-5 pb-8">
            <div className="flex items-baseline justify-between">
              <span className="text-lg text-gray-200">{status.name}</span>
              <span className="text-sm text-gray-500">
                {status.working && status.clockIn ? `${formatClockTime(status.clockIn, cutoff)}から出勤中` : "未出勤"}
              </span>
            </div>
            {status.forgotDate && !status.working && (
              <p className="mt-4 border-l-2 border-warn pl-3 text-sm text-warn leading-relaxed">
                {fmtDate(status.forgotDate)}の退勤が押されていません。お店に伝えてください。今日の出勤は押せます。
              </p>
            )}
            <dl className="mt-6 border-y border-line divide-y divide-line text-sm">
              <div className="flex justify-between py-3">
                <dt className="text-gray-500">今の時間</dt>
                <dd className="tabular-nums text-gray-300">{now.hm}</dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-gray-500">{status.working ? "給料の計算（終わり）" : "給料の計算（始まり）"}</dt>
                <dd className="tabular-nums text-gray-200 font-semibold">
                  {formatClockTime(previewCounted(status.working ? "out" : "in", status.clockIn), cutoff)}
                </dd>
              </div>
            </dl>
            <p className="mt-2 text-xs text-gray-500">
              {status.working ? "30分単位で切り捨てます" : "30分単位で切り上げます"}
            </p>
            {error && <p className="mt-4 text-sm text-rose">{error}</p>}
            <div className="mt-auto pt-8 space-y-3">
              <button
                onClick={() => punch(status.working ? "out" : "in")}
                disabled={busy}
                className={`w-full h-16 rounded-lg text-xl font-semibold tracking-widest disabled:opacity-50 ${
                  status.working ? "border border-gold text-gold" : "bg-gold text-bg"
                }`}
              >
                {busy ? "記録中" : status.working ? "退勤" : "出勤"}
              </button>
              <button onClick={reset} className="w-full py-2 text-sm text-gray-500">
                やめる
              </button>
            </div>
          </section>
        )}

        {/* 4. 完了 */}
        {step === "done" && done && (
          <section className="flex-1 flex flex-col px-6 pt-8 pb-8">
            <p className="text-sm text-gold">{done.done === "in" ? "出勤を記録しました" : "退勤を記録しました"}</p>
            <p className="mt-1 text-2xl text-gray-200">
              {done.name}
              <span className="text-base text-gray-400">
                さん、{done.done === "in" ? "今日もよろしくお願いします" : "おつかれさまでした"}
              </span>
            </p>
            <dl className="mt-6 border-y border-line divide-y divide-line text-sm">
              <div className="flex justify-between py-3">
                <dt className="text-gray-500">押した時間</dt>
                <dd className="tabular-nums text-gray-300">{formatClockTime(done.pressedAt, cutoff)}</dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-gray-500">{done.done === "in" ? "給料の計算（始まり）" : "給料の計算（終わり）"}</dt>
                <dd className="tabular-nums text-gray-200 font-semibold">{formatClockTime(done.countedAt, cutoff)}</dd>
              </div>
            </dl>
            {done.forgotDate && (
              <p className="mt-4 border-l-2 border-warn pl-3 text-sm text-warn leading-relaxed">
                {fmtDate(done.forgotDate)}の退勤が押されていません。お店に伝えてください。
              </p>
            )}
            <p className="mt-4 text-xs text-gray-500">間違えた時はお店に伝えてください。</p>
            <button onClick={reset} className="mt-auto w-full py-3 text-sm text-gray-400 border-t border-line">
              最初の画面に戻る
            </button>
          </section>
        )}
      </div>
    </main>
  );
}
