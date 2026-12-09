"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { createClient } from "@/lib/supabaseClient";
import { useStore } from "@/lib/StoreContext";
import { useBusinessDate } from "@/lib/BusinessDateContext";
import { DateBar } from "@/lib/DateBar";
import { receiptPathFromValue, signExpenseReceipts, signReceiptValue, validateReceiptFile } from "@/lib/receiptStorage";
import {
  Expense,
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_ICONS,
  EXPENSE_CATEGORY_COLORS,
  Staff,
  Attendance,
  attHours,
  effectiveHourlyWage,
} from "@/lib/types";

function SectionHeader({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 mb-3">
      <span className="w-8 h-8 rounded-full bg-gold/12 text-gold flex items-center justify-center shrink-0">
        {icon}
      </span>
      <span className="font-extrabold text-base">{children}</span>
    </div>
  );
}

function PlusSectionIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

function ReceiptSectionIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 2h12v20l-3-2-3 2-3-2-3 2Z" />
      <path d="M9 8h6M9 12h6" />
    </svg>
  );
}

function ClockSectionIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  );
}

export default function ExpensesPage() {
  const supabase = createClient();
  const { storeId, cutoffHour } = useStore();
  const { date: businessDate } = useBusinessDate();
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [category, setCategory] = useState(EXPENSE_CATEGORIES[0]);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [hourlyStaff, setHourlyStaff] = useState<Staff[]>([]);
  const [attendance, setAttendance] = useState<Attendance[]>([]);
  const [attStaffId, setAttStaffId] = useState("");
  const [attStart, setAttStart] = useState("");
  const [attEnd, setAttEnd] = useState("");
  // 日払いの入力中の出勤記録と金額
  const [dailyPayEditId, setDailyPayEditId] = useState<string | null>(null);
  const [dailyPayDraft, setDailyPayDraft] = useState("");
  const [attError, setAttError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!storeId) return;
    const { data, error } = await supabase
      .from("expenses")
      .select("*")
      .eq("store_id", storeId)
      .eq("business_date", businessDate)
      .order("created_at", { ascending: false });
    if (error) {
      setOperationError("経費データを取得できませんでした。通信状態を確認してください。");
    } else {
      setExpenses(await signExpenseReceipts(supabase, data ?? []));
    }

    const { data: staffData } = await supabase
      .from("staff")
      .select("*")
      .eq("store_id", storeId)
      .eq("active", true)
      .not("hourly_wage", "is", null)
      .order("created_at", { ascending: true });
    setHourlyStaff(staffData ?? []);

    const { data: attData } = await supabase
      .from("attendance")
      .select("*")
      .eq("store_id", storeId)
      .eq("business_date", businessDate)
      .order("clock_in", { ascending: true });
    setAttendance(attData ?? []);
  }, [storeId, businessDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // 「HH:MM」を、営業日の切り替え時刻を基準に実際のカレンダー日時へ変換する
  // （切り替え時刻より前の時刻＝日付をまたいだ後の時間として扱う。例：切り替え6時なら、深夜1時は翌カレンダー日）
  // 出退勤の選択肢（30分刻み）。営業日の切り替え時刻から始めて、深夜の時刻が営業日の後ろに並ぶようにする
  const halfHourOptions = Array.from({ length: 48 }, (_, i) => {
    const minutes = (cutoffHour * 60 + i * 30) % (24 * 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  });

  // 退勤は営業日の切り替え時刻を過ぎた後も、翌朝7時までは選べるよう、24時間を超える枠（例：「30:00」＝翌6時）を追加する
  // （例：切り替え6時の店は 翌06:00〜翌07:00、切り替え4時の店は 翌04:00〜翌07:00。切り替えが7時より後の店は追加なし）
  const END_EXTRA_UNTIL_HOUR = 7;
  const endExtraOptions = Array.from({ length: Math.max(0, (END_EXTRA_UNTIL_HOUR - cutoffHour) * 2 + 1) }, (_, i) => {
    const minutes = cutoffHour * 60 + (48 + i) * 30; // 切り替え時刻から24時間後〜翌7時
    const h = Math.floor(minutes / 60);
    const label = `翌${String(h % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    return { value: `${String(h)}:${String(minutes % 60).padStart(2, "0")}`, label };
  });

  function timeToDate(hhmm: string): Date | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
    if (!m) return null;
    let h = Number(m[1]);
    const min = Number(m[2]);
    const d = new Date(`${businessDate}T00:00:00`);
    if (h >= 24) {
      d.setDate(d.getDate() + 1);
      h -= 24;
    } else if (h < cutoffHour) {
      d.setDate(d.getDate() + 1);
    }
    d.setHours(h, min, 0, 0);
    return d;
  }

  function staffName(staffId: string | null) {
    if (!staffId) return "未設定";
    const s = hourlyStaff.find((x) => x.id === staffId);
    return s ? s.name : "(元スタッフ)";
  }

  async function addAttendance() {
    setAttError(null);
    if (!storeId || !attStaffId || !attStart.trim() || !attEnd.trim()) return;
    const s = hourlyStaff.find((x) => x.id === attStaffId);
    if (!s) return;

    const clockIn = timeToDate(attStart);
    const clockOut = timeToDate(attEnd);
    if (!clockIn || !clockOut) {
      setAttError("時刻の形式が正しくありません。");
      return;
    }
    if (clockOut <= clockIn) {
      setAttError("終了時刻は開始時刻より後にしてください。");
      return;
    }

    await supabase.from("attendance").insert({
      store_id: storeId,
      staff_id: s.id,
      business_date: businessDate,
      clock_in: clockIn.toISOString(),
      clock_out: clockOut.toISOString(),
      wage_snapshot: effectiveHourlyWage(s, businessDate),
    });
    setAttStaffId("");
    setAttStart("");
    setAttEnd("");
    loadData();
  }

  async function saveDailyPay(id: string) {
    const raw = dailyPayDraft.replace(/[^0-9]/g, "");
    const { error } = await supabase
      .from("attendance")
      .update({ daily_pay: raw === "" || Number(raw) === 0 ? null : Number(raw) })
      .eq("id", id);
    if (error) {
      setAttError("日払いを保存できませんでした。通信状態を確認して、もう一度お試しください。");
      return;
    }
    setDailyPayEditId(null);
    setDailyPayDraft("");
    loadData();
  }

  async function deleteAttendance(id: string) {
    await supabase.from("attendance").delete().eq("id", id);
    loadData();
  }

  async function handleReceiptFile(file: File) {
    if (!storeId) return;
    const validationError = validateReceiptFile(file);
    if (validationError) {
      setOperationError(validationError);
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }
    setOperationError(null);
    setUploading(true);
    try {
      const extByType: Record<string, string> = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
        "image/heic": "heic",
        "image/heif": "heif",
      };
      const ext = extByType[file.type];
      const path = `${storeId}/${businessDate}/${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from("receipts").upload(path, file, {
        contentType: file.type,
        upsert: false,
      });
      if (error) throw error;
      setReceiptUrl(path);
      setReceiptPreviewUrl(await signReceiptValue(supabase, path));
    } catch {
      setOperationError("レシート画像をアップロードできませんでした。");
    } finally {
      setUploading(false);
    }
  }

  async function addExpense() {
    if (!storeId || !name.trim() || !amount.trim()) return;
    setOperationError(null);
    const { error } = await supabase.from("expenses").insert({
      store_id: storeId,
      business_date: businessDate,
      category,
      name: name.trim(),
      amount: Number(amount),
      receipt_url: receiptUrl,
    });
    if (error) {
      setOperationError("経費を保存できませんでした。入力内容と通信状態を確認してください。");
      return;
    }
    setName("");
    setAmount("");
    setReceiptUrl(null);
    setReceiptPreviewUrl(null);
    loadData();
  }

  async function removePendingReceipt() {
    const path = receiptPathFromValue(receiptUrl);
    setReceiptUrl(null);
    setReceiptPreviewUrl(null);
    if (!path) return;
    const { error } = await supabase.storage.from("receipts").remove([path]);
    if (error) setOperationError("添付を外しましたが、アップロード済み画像の削除に失敗しました。");
  }

  async function deleteExpense(id: string) {
    const expense = expenses.find((item) => item.id === id);
    setOperationError(null);
    const { error } = await supabase.from("expenses").delete().eq("id", id);
    if (error) {
      setOperationError("経費を削除できませんでした。");
      return;
    }
    const receiptPath = receiptPathFromValue(expense?.receipt_url ?? null);
    if (receiptPath) {
      const { error: storageError } = await supabase.storage.from("receipts").remove([receiptPath]);
      if (storageError) setOperationError("経費は削除しましたが、レシート画像の削除に失敗しました。");
    }
    loadData();
  }

  const total = expenses.reduce((a, e) => a + e.amount, 0);
  const categoryBreakdown = EXPENSE_CATEGORIES.map((c) => ({
    category: c,
    amount: expenses.filter((e) => e.category === c).reduce((a, e) => a + e.amount, 0),
  })).filter((c) => c.amount > 0);

  return (
    <div className="space-y-4">
      <DateBar />
      {operationError && (
        <div role="alert" className="rounded-lg border border-rose/40 bg-rose/10 px-3 py-2 text-sm text-rose">
          {operationError}
        </div>
      )}
      <div className="rounded-xl border border-line bg-elevated p-4">
        <SectionHeader icon={<PlusSectionIcon />}>経費を追加</SectionHeader>
        <div className="space-y-2">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="w-full rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
          >
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {EXPENSE_CATEGORY_ICONS[c]} {c}
              </option>
            ))}
          </select>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="内容（例：氷 5袋）"
            className="w-full rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
          />
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="金額（円）"
            inputMode="numeric"
            className="w-full rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
          />

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleReceiptFile(file);
              e.target.value = "";
            }}
          />
          {receiptUrl ? (
            <div className="flex items-center gap-2">
              {receiptPreviewUrl && (
                <img src={receiptPreviewUrl} alt="レシート" className="w-14 h-14 object-cover rounded-md border border-line" />
              )}
              <span className="text-xs text-gray-400 flex-1">レシートを添付しました</span>
              <button onClick={removePendingReceipt} className="text-rose text-xs shrink-0">
                削除
              </button>
            </div>
          ) : (
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="w-full rounded-md border border-dashed border-gold text-gold px-3 py-2 text-sm font-bold disabled:opacity-50"
            >
              {uploading ? "アップロード中..." : "📷 レシートを撮影"}
            </button>
          )}

          <button
            onClick={addExpense}
            className="w-full rounded-md bg-gold text-bg px-3 py-2 text-sm font-bold"
          >
            追加する
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-line p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-gold/12 text-gold flex items-center justify-center shrink-0">
              <ReceiptSectionIcon />
            </span>
            <span className="font-extrabold text-base">{businessDate}の経費</span>
          </div>
          <div className="text-sm font-mono text-gray-300">計 ¥{total.toLocaleString()}</div>
        </div>
        {expenses.length === 0 ? (
          <div className="text-sm text-gray-500 text-center py-6 border border-dashed border-line rounded-xl">
            まだ記録がありません
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-line bg-elevated p-3 mb-2">
              <div className="flex w-full h-2.5 rounded-full overflow-hidden bg-bg2">
                {categoryBreakdown.map((c) => (
                  <div
                    key={c.category}
                    style={{ width: `${(c.amount / total) * 100}%`, backgroundColor: EXPENSE_CATEGORY_COLORS[c.category] }}
                  />
                ))}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-xs">
                {categoryBreakdown.map((c) => (
                  <div key={c.category} className="flex items-center gap-1 text-gray-400">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: EXPENSE_CATEGORY_COLORS[c.category] }}
                    />
                    {EXPENSE_CATEGORY_ICONS[c.category]} {c.category} ¥{c.amount.toLocaleString()}
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-line bg-elevated divide-y divide-line">
              {expenses.map((e) => (
                <div key={e.id} className="flex justify-between items-center px-3 py-2 text-sm">
                  <span className="flex items-center gap-2 min-w-0">
                    {e.receipt_url && (
                      <img
                        src={e.receipt_url}
                        alt="レシート"
                        onClick={() => setViewerUrl(e.receipt_url)}
                        className="w-8 h-8 object-cover rounded border border-line shrink-0 cursor-pointer"
                      />
                    )}
                    <span className="text-xs rounded bg-bg2 border border-line px-1.5 py-0.5 shrink-0">
                      {EXPENSE_CATEGORY_ICONS[e.category] ?? "📌"} {e.category}
                    </span>
                    <span className="text-gray-300 truncate">{e.name}</span>
                  </span>
                  <span className="font-mono text-gray-400 flex items-center gap-2 shrink-0">
                    -¥{e.amount.toLocaleString()}
                    <button onClick={() => deleteExpense(e.id)} className="text-rose">
                      ✕
                    </button>
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {hourlyStaff.length > 0 && (
        <div className="rounded-xl border border-line p-4">
          <SectionHeader icon={<ClockSectionIcon />}>出勤情報（時給スタッフ）</SectionHeader>
          <div className="rounded-xl border border-line bg-elevated p-3 space-y-2 mb-2">
            <select
              value={attStaffId}
              onChange={(e) => setAttStaffId(e.target.value)}
              className="w-full rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
            >
              <option value="">スタッフを選択</option>
              {hourlyStaff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <div className="flex gap-2 items-center">
              <select
                value={attStart}
                onChange={(e) => setAttStart(e.target.value)}
                className="flex-1 min-w-0 rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
              >
                <option value="">出勤</option>
                {halfHourOptions.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <span className="text-gray-500 text-sm">〜</span>
              <select
                value={attEnd}
                onChange={(e) => setAttEnd(e.target.value)}
                className="flex-1 min-w-0 rounded-md bg-bg2 border border-line px-2 py-1.5 text-sm"
              >
                <option value="">退勤</option>
                {halfHourOptions.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
                {endExtraOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            {attError && <p className="text-rose text-xs">{attError}</p>}
            <button
              onClick={addAttendance}
              className="w-full rounded-md bg-gold text-bg px-3 py-2 text-sm font-bold"
            >
              追加する
            </button>
          </div>

          {attendance.length === 0 ? (
            <div className="text-sm text-gray-500 text-center py-6 border border-dashed border-line rounded-xl">
              まだ記録がありません
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-elevated divide-y divide-line">
              {attendance.map((a) => {
                const hrs = attHours(a);
                const inS = new Date(a.clock_in);
                const outS = a.clock_out ? new Date(a.clock_out) : null;
                const editing = dailyPayEditId === a.id;
                return (
                  <div key={a.id} className="px-3 py-2 text-sm space-y-2">
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-gray-300">
                        {staffName(a.staff_id)}{" "}
                        {inS.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}〜
                        {outS ? outS.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : "未入力"}
                      </span>
                      <span className="font-mono text-gray-400 flex items-center gap-2 shrink-0">
                        {hrs.toFixed(1)}h
                        <button
                          onClick={() => {
                            setDailyPayEditId(editing ? null : a.id);
                            setDailyPayDraft(a.daily_pay ? String(a.daily_pay) : "");
                          }}
                          className={`text-xs rounded-md border px-2 py-1 ${
                            a.daily_pay ? "border-gold text-gold bg-gold/10" : "border-line text-gray-400"
                          }`}
                        >
                          {a.daily_pay ? `日払い ¥${a.daily_pay.toLocaleString()}` : "日払い"}
                        </button>
                        <button onClick={() => deleteAttendance(a.id)} className="text-rose">
                          ✕
                        </button>
                      </span>
                    </div>
                    {editing && (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-400 shrink-0">日払いで渡した額</span>
                        <input
                          value={dailyPayDraft}
                          onChange={(e) => setDailyPayDraft(e.target.value.replace(/[^0-9]/g, ""))}
                          inputMode="numeric"
                          placeholder="0"
                          autoFocus
                          className="flex-1 min-w-0 rounded-md bg-bg2 border border-line px-2 py-1.5 text-right font-mono"
                        />
                        <button
                          onClick={() => saveDailyPay(a.id)}
                          className="shrink-0 rounded-md bg-gold text-bg px-3 py-1.5 text-xs font-bold"
                        >
                          保存
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {viewerUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setViewerUrl(null)}
        >
          <img src={viewerUrl} alt="レシート拡大表示" className="max-w-full max-h-full rounded-lg" />
        </div>
      )}
    </div>
  );
}
