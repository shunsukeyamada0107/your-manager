-- ============================================================
-- BAR TEVER → 複数店舗対応 データベーススキーマ (Supabase/Postgres想定)
-- 店舗ごとにデータを完全に分離するマルチテナント設計
-- ============================================================

-- 拡張機能（UUID生成用。Supabaseではデフォルトで有効なことが多い）
create extension if not exists "pgcrypto";

-- ------------------------------------------------------------
-- 0. 組織（複数店舗を運営する企業・グループ単位。任意）
-- ------------------------------------------------------------
create table organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 1. 店舗（テナントの単位。TEVERも1店舗として登録する）
-- ------------------------------------------------------------
create table stores (
  id                        uuid primary key default gen_random_uuid(),
  name                      text not null,                 -- 例: "BAR TEVER"
  plan                      text not null default 'trial' check (plan in ('trial','paid','suspended')),
  tax_rate                  numeric not null default 0.10,  -- 消費税率（0.10=10%）
  commission_rate           numeric not null default 0.20,  -- 歩合率（0.20=20%。ドリンクバック制では売上バックの率として使う）
  commission_scheme         text not null default 'simple' check (commission_scheme in ('simple','drink_back')), -- 歩合の計算方式（simple=売上の一律%、drink_back=売上バック＋ドリンクバック）
  drink_back_amount         numeric not null default 200,   -- ドリンクバック制での、ドリンク1杯あたりの固定バック額
  business_day_cutoff_hour  integer not null default 6,      -- 営業日の切り替え時刻（この時刻より前は前日扱い）
  report_template           text,                            -- LINE報告レポートの自由テンプレート（未設定ならアプリ側の既定形式を使う）
  cash_float_amount         numeric not null default 0,      -- 釣り銭元金（営業終了後に金庫に残す固定額）
  accent_color              text not null default '#DCA84E', -- 店舗ごとのブランドカラー（アプリのゴールド部分に反映）
  theme                     text not null default 'dark' check (theme in ('dark','light')), -- 店舗ごとの画面テーマ
  show_insights             boolean not null default true, -- 集計タブの「気づき」セクションを表示するか
  accepts_card              boolean not null default true,  -- 電子決済としてカードを受け付けるか
  accepts_paypay            boolean not null default false, -- 電子決済としてPayPayを受け付けるか
  accepts_other_epayment    boolean not null default false, -- 電子決済としてその他（PayPay/カード以外）を受け付けるか
  enable_name_search        boolean not null default true,  -- 伝票を作る画面で、同じ名前の過去の伝票を検索表示するか
  name_input_mode           text not null default 'keyboard' check (name_input_mode in ('keyboard','kana_keypad')), -- 伝票の名前欄の入力方法（keyboard=通常のキーボード、kana_keypad=カタカナ専用ボタン）
  store_mode                text not null default 'bar' check (store_mode in ('bar','club')), -- 店舗の運用モード（bar=通常のバー運用、club=クラブモード。伝票作成前に顧客の事前登録を必須にする等の挙動を切り替える）
  clock_token               text unique, -- キャストが自分で出勤・退勤を押す打刻ページ（/clock/<token>）のURL用の推測できない文字列。null=打刻ページなし
  snack_pay_settings        jsonb not null default '{}'::jsonb, -- クラブモードの給与計算方法と設定（method=1:通常、2:指名売上の段階バック。売上バックの段階率・酒代/同伴代の差し引き・ボトルバック率・指名料バック・名刺代・控除率）。未設定の項目はアプリ側の既定値を使う
  organization_id           uuid references organizations(id) on delete set null, -- 複数店舗を運営する組織に属する場合
  owner_pin                 text, -- 設定タブの「オーナー専用」情報を開くための暗証番号。ログインアカウントは店舗で共有するため別途用意（DB上は平文。閲覧はRLSで店舗メンバーのみに制限されるが、あくまで同じ端末を使うスタッフからオーナー情報を隠すためのUI上のロックであり、暗号強度のセキュリティではない）
  report_pin_required       boolean not null default false, -- 集計タブを開く際にオーナー専用の暗証番号(owner_pin)入力を必須にするか
  settings_pin_required     boolean not null default false, -- 設定タブを開く際にオーナー専用の暗証番号(owner_pin)入力を必須にするか
  pay_cycle                 text not null default 'monthly' check (pay_cycle in ('monthly','semimonthly','weekly','daily')), -- 給与の支払いサイクル（monthly=月払い、semimonthly=半月払い[1〜15日／16〜末日]、weekly=週払い、daily=日払い）。給与明細作成時の対象期間の選び方に反映される
  commission_tax_basis      text not null default 'with_tax' check (commission_tax_basis in ('with_tax','pre_tax')), -- 歩合の計算を消費税込みの金額でやるか(with_tax)、消費税抜きの小計でやるか(pre_tax)
  slide_scale_tiers         jsonb not null default '[]'::jsonb, -- 月間個人売上に対する非マージナル方式のスライド歩合ティア表。
                                                                  -- [{"min_amount":300000,"rate":0.22}, ...] の形で、
                                                                  -- 「その額以上ならこの率」を月間合計にそのまま1回だけ掛ける
                                                                  -- （段階的な累進ではない）。staff.commission_mode='primary_customer_slide'
                                                                  -- のスタッフの給与明細計算にのみ使う
  round_up_unit              integer not null default 100 check (round_up_unit > 0), -- 会計金額の端数処理の単位（円）。既定は100円単位で切り上げ。1000円単位にする店舗もある
  created_at                timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2. 店舗メンバー（ログインユーザーと店舗の紐付け）
--    Supabase Authのauth.usersと連携する
-- ------------------------------------------------------------
create table store_members (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'staff' check (role in ('owner','staff')),
  created_at  timestamptz not null default now(),
  unique (store_id, user_id)
);

-- ------------------------------------------------------------
-- 2b. 組織メンバー（本部アカウントと組織の紐付け。組織配下の全店舗を横断で閲覧できる）
-- ------------------------------------------------------------
create table organization_members (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  user_id          uuid not null references auth.users(id) on delete cascade,
  created_at       timestamptz not null default now(),
  unique (organization_id, user_id)
);

-- ------------------------------------------------------------
-- 3. スタッフ（勤怠・歩合の対象。ログインアカウントとは別概念）
-- ------------------------------------------------------------
create table staff (
  id                  uuid primary key default gen_random_uuid(),
  store_id            uuid not null references stores(id) on delete cascade,
  name                text not null,
  hourly_wage         numeric,           -- null = 時給未設定
  clock_pin           text check (clock_pin is null or clock_pin ~ '^[0-9]{4}$'), -- 打刻ページで使う4桁の暗証番号。null=打刻ページに出さない（owner_pinと同じく、同じ店舗の画面から見えるUI上の鍵）
  clock_pin_failed    integer not null default 0, -- 暗証番号を続けて間違えた回数（5回でしばらく押せなくする）
  clock_locked_until  timestamptz,       -- この時刻まで打刻ページで押せない（暗証番号の連続ミス）
  active              boolean not null default true,
  commission_eligible boolean not null default true, -- false = 歩合の対象外（伝票を担当してもその分は歩合計算に含めない）
  base_salary         numeric,           -- 基本給（月給制の場合）。設定タブの「オーナー専用」ページの参照情報のみで、歩合・時給の自動計算には含めない
  special_allowance   numeric,           -- 特別手当。同上、参照情報のみ
  special_wage        numeric,           -- 特別時給。対象曜日・祝日に該当する日はhourly_wageの代わりにこちらを出退勤登録時に採用する
  special_wage_days   smallint[],        -- 特別時給の対象曜日（0=日〜6=土）。null/空なら曜日条件なし
  special_wage_holiday boolean not null default false, -- 特別時給を祝日にも適用するか
  commission_tax_basis_override text check (commission_tax_basis_override in ('with_tax','pre_tax')), -- 歩合の計算に使う金額の基準を店舗設定と別に指定する場合の上書き値。null=店舗設定(stores.commission_tax_basis)に従う
  commission_basis    text not null default 'own_tabs' check (commission_basis in ('own_tabs','total_sales')), -- 歩合の対象範囲。own_tabs=自分が担当した伝票の売上（通常）、total_sales=店舗全体の売上（この場合、通常の按分歩合の代わりにtotal_sales_commission_rateだけを使う）
  total_sales_commission_rate numeric, -- commission_basis='total_sales'の場合に使う、その人専用の歩合率（0.05=5%）。nullなら歩合0扱い
  commission_rate_override numeric, -- commission_basis='own_tabs'の人の歩合率を店舗設定(stores.commission_rate)と別に指定する場合の上書き値。null=店舗設定に従う
  commission_mode     text not null default 'standard'
                        check (commission_mode in ('standard','primary_customer_flat','primary_customer_slide')),
                        -- standard=通常の按分歩合のみ。primary_customer_flat=担当客(customers.primary_staff_id)の
                        -- 伝票を、実際の接客者が誰であっても丸ごと固定率で自分の歩合にする。
                        -- primary_customer_slide=同様に丸ごと自分の歩合にするが、出勤日分は月間スライド歩合の対象、
                        -- 非出勤日分は別建ての固定率（月間集計には含めない）
  primary_customer_rate numeric, -- commission_mode='primary_customer_flat'用の固定歩合率（例: 0.42）
  primary_customer_day_off_rate numeric, -- commission_mode='primary_customer_slide'用、本人がその営業日に
                                          -- 出勤していない場合の担当客売上に適用する固定歩合率（月間個人売上の集計には含めない）
  commission_start_date date, -- 歩合のみのスタッフとしての起算日（staff.created_atとは別概念）。
                               -- primary_customer_slideの保証額アップ対象月数の判定にのみ使う
  primary_customer_guarantee_amount numeric, -- primary_customer_slide用の月間保証額の下限（例: 40000）
  primary_customer_guarantee_startup_rate numeric, -- 起算からprimary_customer_guarantee_startup_monthsヶ月だけ、
                                                     -- 保証額に「本人の担当客売上(出勤日分)×この率」を上乗せする率
  primary_customer_guarantee_startup_months integer, -- 上記の上乗せが適用される月数（例: 3）
  companion_allowance_amount numeric, -- 同伴1回あたりの手当額（クラブモード用）。nullは手当なし（0円）扱い
  created_at          timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 3b. 顧客（クラブモード用。伝票作成前に事前登録が必須になる会員情報。
--     バーモードの店舗では使わない想定。staffテーブルと同じ構造・RLS方針を踏襲）
-- ------------------------------------------------------------
create table customers (
  id                uuid primary key default gen_random_uuid(),
  store_id          uuid not null references stores(id) on delete cascade,
  name              text not null,
  name_kana         text,              -- フリガナ（カナ検索・並び替え用）
  phone             text,
  birthday          date,
  primary_staff_id  uuid references staff(id) on delete set null, -- 担当キャスト・指名
  bottle_keep       text,              -- ボトルキープの棚番号・銘柄などの自由記述（memoとは別枠で管理したい情報）
  memo              text not null default '',
  active            boolean not null default true, -- ソフトデリート（staff.activeと同じ方式）
  created_at        timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 3c. 顧客ごとの指名歩合ルール（誰の売上が、誰の歩合にいくら入るか）
--     実際に接客したスタッフとは別のスタッフに、その顧客の売上の一部を歩合として加算する。
--     既存の按分歩合（staffCommissionBreakdown）に対して完全に加算方式で、置き換えではない
--     （置き換えが必要な「担当客を丸ごと自分の歩合にする」パターンはcustomers.primary_staff_idと
--     staff.commission_modeで表現する。こちらは指名料のような上乗せのみを扱う）。
--     1顧客に対して複数スタッフの行、1スタッフに対して複数顧客の行、どちらも自然に張れる
-- ------------------------------------------------------------
create table customer_staff_commission_rules (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references stores(id) on delete cascade,
  customer_id   uuid not null references customers(id) on delete cascade,
  staff_id      uuid not null references staff(id) on delete cascade, -- 歩合を受け取るスタッフ
  rate          numeric not null, -- 通常時（そのスタッフがその伝票の営業日に出勤している場合）の歩合率
  day_off_rate  numeric not null default 0, -- 本人がその営業日に出勤していない場合の歩合率（多くは0）
  note          text, -- 人が読むための補足（例:「半分×42%」）。歩合率自体はrate/day_off_rateにフラットな数値で持つ
  created_at    timestamptz not null default now(),
  unique (customer_id, staff_id)
);

-- ------------------------------------------------------------
-- 4. メニュー
-- ------------------------------------------------------------
create table menu_items (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references stores(id) on delete cascade,
  name            text not null,
  price           numeric not null check (price >= 0),
  course_minutes  integer,           -- 飲み放題等コースの場合の時間（分）。null=通常メニュー
  active          boolean not null default true,
  sort_order      integer not null default 0,  -- メニュー管理画面での表示順（小さいほど上）
  is_cast_drink   boolean not null default false, -- ドリンクバック制の対象（お客様がキャストに奢るドリンク）
  category        text,              -- 伝票画面でのカテゴリタブ分け。null=「その他」扱い
  is_quick_pick   boolean not null default false, -- よく出る商品として伝票画面の最上部に固定表示
  cost_price      numeric,           -- 原価（給与計算方法2で、キャスト売上バックの元から酒代として引く）。null=原価なし
  snack_item_kind text check (snack_item_kind in ('bottle','nomination','companion')), -- 給与計算方法2での扱い（bottle=ボトル・抜き物、nomination=指名料、companion=同伴料。同伴料は品目の担当の同伴回数として数える）。null=通常
  created_at      timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 5. 伝票（お客様・卓ごとの単位）
--    来店時間 = created_at / 退店時間 = closed_at
-- ------------------------------------------------------------
create table tabs (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references stores(id) on delete cascade,
  business_date   date not null,      -- 朝6時基準の営業日
  name            text not null,      -- お客様名・卓番（クラブモードでは作成時点の顧客名のスナップショット。customerの名前が後で変わっても過去の伝票表示は変わらない）
  customer_id     uuid references customers(id) on delete set null, -- クラブモードで事前登録した顧客への参照（バーモードでは常にnull）
  memo            text not null default '',
  payment_method  text check (payment_method in ('cash','card','paypay','other_epayment')),
  guest_count     integer,                             -- 人数（任意）
  guest_count_male   integer,                          -- 内訳・男性人数（任意。集計タブの男女比率に反映）
  guest_count_female integer,                          -- 内訳・女性人数（任意）
  course_ends_at  timestamptz,                          -- 飲み放題等コースの終了予定時刻（任意）
  discount_percent numeric,                             -- 割引率（例: 30 = 30%OFF、任意）
  discount_amount  numeric,                             -- 自由入力の値引き額（円、任意）
  staff_id        uuid references staff(id) on delete set null, -- この伝票の担当スタッフ（歩合給の対象）
  companion_staff_id uuid references staff(id) on delete set null, -- 旧・同伴スタッフ（1人分）。companion_staff_idsの先頭と同じ値を保つ（旧版アプリとの互換用）
  companion_staff_ids uuid[] not null default '{}', -- この来店を同伴したスタッフ（複数可。歩合対象の担当staff_idとは別軸。クラブモード用。staffは論理削除のため外部キーは張らない）
  created_at      timestamptz not null default now(),  -- 来店
  closed_at       timestamptz                          -- 退店・会計
);

-- ------------------------------------------------------------
-- 6. 伝票の明細（注文品目。担当スタッフを紐付け）
-- ------------------------------------------------------------
create table tab_items (
  id          uuid primary key default gen_random_uuid(),
  tab_id      uuid not null references tabs(id) on delete cascade,
  staff_id    uuid references staff(id) on delete set null,
  name        text not null,
  price       numeric not null check (price >= 0),
  qty         integer not null default 1 check (qty > 0),
  source      text not null default 'manual' check (source in ('menu','manual')),
  is_cast_drink boolean not null default false, -- 追加時点のメニューのキャストドリンク設定を引き継ぐ（後でメニュー側が変わっても過去分は変わらない）
  created_at  timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 6b. 伝票の支払い内訳（分割払い・未収）。1つの伝票を現金＋カード、一部未収などで支払う場合に使う。
--     行が無い会計済み伝票は、従来どおり tabs.payment_method の1回払いとして扱う
-- ------------------------------------------------------------
create table tab_payments (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores(id) on delete cascade,
  tab_id      uuid not null references tabs(id) on delete cascade,
  method      text not null check (method in ('cash','card','paypay','other_epayment','receivable')), -- receivable=未収（後日回収する分）
  amount      numeric not null check (amount > 0),
  staff_id    uuid references staff(id) on delete set null, -- この支払いをしたお客様の担当（分割払いで支払った人ごとに担当が違う場合。給与計算方法2で売上を金額の割合で分ける）。null=伝票の指名の子
  created_at  timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 6c. 未収の回収記録。伝票の支払い内訳に「未収」を入れた分を、後日回収した日付・方法・金額で記録する。
--     売上・消費税とは無関係（売上は未収が発生した伝票の営業日に計上済み）。日報の現金には回収した日に加える
-- ------------------------------------------------------------
create table receivable_collections (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references stores(id) on delete cascade,
  tab_id        uuid not null references tabs(id) on delete cascade, -- 未収が発生した伝票
  amount        numeric not null check (amount > 0),
  method        text not null check (method in ('cash','card','paypay','other_epayment')),
  collected_on  date not null, -- 回収した日（営業日）
  note          text,
  created_at    timestamptz not null default now()
);

-- 伝票の作成・削除・来店退店時刻の修正ログ（設定タブで確認用。特に削除・時刻修正は
-- 不正やデータ修正の見える化が目的なので、変更内容をスナップショットとして残す）
create table tab_logs (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references stores(id) on delete cascade,
  action        text not null check (action in ('created', 'deleted', 'time_edited')),
  tab_name      text not null,
  business_date date not null,
  guest_count   integer,
  item_count    integer,   -- 削除時点の点数（作成時・時刻修正時はnull）
  total_amount  numeric,   -- 削除時点の合計金額（作成時・時刻修正時はnull）
  note          text,      -- 自由記述の補足（time_editedでは「来店 8/10 23:05 → 8/11 00:15」等の変更内容）
  created_at    timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 7. 出退勤
-- ------------------------------------------------------------
create table attendance (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores(id) on delete cascade,
  staff_id       uuid not null references staff(id) on delete cascade,
  business_date  date not null,
  clock_in       timestamptz not null,
  clock_out      timestamptz,
  wage_snapshot  numeric,  -- 出勤時点の時給を記録（後で時給を変更しても過去分は変わらない）
  daily_pay      numeric check (daily_pay >= 0), -- その日に日払いで渡した額（給料の前渡し。給与明細・集計の人件費から差し引く）。null=日払いなし
  clock_in_raw   timestamptz, -- 打刻ページで実際に出勤を押した時刻（clock_inは30分単位に切り上げた時刻）。お店で入れた分はnull
  clock_out_raw  timestamptz  -- 打刻ページで実際に退勤を押した時刻（clock_outは30分単位に切り捨てた時刻）
);

-- ------------------------------------------------------------
-- 8. 経費
-- ------------------------------------------------------------
create table expenses (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references stores(id) on delete cascade,
  business_date  date not null,
  category       text not null,
  name           text not null,
  amount         numeric not null check (amount >= 0),
  receipt_url    text,          -- 撮影したレシート画像のURL（任意）
  created_at     timestamptz not null default now()
);

-- 監査ログと伝票削除を同一トランザクションで行う。
-- security invokerのまま実行し、呼び出しユーザーのRLS権限を必ず適用する。
create or replace function delete_tab_with_log(p_tab_id uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  target_tab tabs%rowtype;
  item_count_value integer;
  subtotal_value numeric;
  pre_discount_total numeric;
  discount_value numeric;
  total_value numeric;
begin
  select * into target_tab from tabs where id = p_tab_id for update;
  if not found then
    raise exception '伝票が見つからないか、削除権限がありません。';
  end if;

  select coalesce(sum(qty), 0), coalesce(sum(price * qty), 0)
  into item_count_value, subtotal_value
  from tab_items
  where tab_id = p_tab_id;

  pre_discount_total := subtotal_value + round(subtotal_value * (select tax_rate from stores where id = target_tab.store_id));
  discount_value := least(
    pre_discount_total,
    case
      when coalesce(target_tab.discount_percent, 0) <> 0
        then round(pre_discount_total * target_tab.discount_percent / 100)
      else 0
    end + coalesce(target_tab.discount_amount, 0)
  );
  total_value := ceil((pre_discount_total - discount_value) / 100) * 100;

  insert into tab_logs (
    store_id, action, tab_name, business_date, guest_count, item_count, total_amount
  ) values (
    target_tab.store_id, 'deleted', target_tab.name, target_tab.business_date,
    target_tab.guest_count, item_count_value, total_value
  );

  delete from tabs where id = p_tab_id;
end;
$$;

revoke all on function delete_tab_with_log(uuid) from public;
grant execute on function delete_tab_with_log(uuid) to authenticated;

-- 支払い内訳の保存と会計確定を同一トランザクションで行う（分割払い・未収用）。
-- p_payments は [{"method":"cash","amount":3000},{"method":"receivable","amount":2000}] の形。
-- 内訳の合計が会計金額と一致するかはアプリ側で確認する（切り上げ単位は店舗設定のためDB側では計算しない）。
-- 会計済みの伝票に対して呼ぶと内訳だけを差し替える（closed_atは元のまま）。
-- tabs.payment_methodには、未収以外で金額が最大の支払い方法を代表として入れる（全額未収ならnull）。
create or replace function settle_tab(p_tab_id uuid, p_payments jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  target_tab tabs%rowtype;
  main_method text;
begin
  select * into target_tab from tabs where id = p_tab_id for update;
  if not found then
    raise exception '伝票が見つからないか、更新権限がありません。';
  end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) = 0 then
    raise exception '支払い内訳がありません。';
  end if;

  delete from tab_payments where tab_id = p_tab_id;
  insert into tab_payments (store_id, tab_id, method, amount, staff_id)
  select target_tab.store_id, p_tab_id, e->>'method', (e->>'amount')::numeric, nullif(e->>'staff_id', '')::uuid
  from jsonb_array_elements(p_payments) as e
  where (e->>'amount')::numeric > 0;

  select method into main_method
  from tab_payments
  where tab_id = p_tab_id and method <> 'receivable'
  order by amount desc
  limit 1;

  update tabs
  set payment_method = main_method, closed_at = coalesce(closed_at, now())
  where id = p_tab_id;
end;
$$;

revoke all on function settle_tab(uuid, jsonb) from public;
grant execute on function settle_tab(uuid, jsonb) to authenticated;

-- ============================================================
-- Row Level Security（店舗間のデータ漏洩を防ぐ最重要設定）
-- 「自分がstore_membersに登録されている店舗のデータしか見えない」ようにする
-- ============================================================

alter table organizations        enable row level security;
alter table organization_members enable row level security;
alter table stores        enable row level security;
alter table store_members enable row level security;
alter table staff         enable row level security;
alter table customers     enable row level security;
alter table customer_staff_commission_rules enable row level security;
alter table menu_items    enable row level security;
alter table tabs          enable row level security;
alter table tab_items     enable row level security;
alter table tab_payments  enable row level security;
alter table receivable_collections enable row level security;
alter table tab_logs      enable row level security;
alter table attendance    enable row level security;
alter table expenses      enable row level security;

-- 自分が所属する店舗IDの一覧を返すヘルパー関数
create or replace function my_store_ids()
returns setof uuid
language sql stable
as $$
  select store_id from store_members where user_id = auth.uid();
$$;

-- 自分が本部メンバーとして所属する組織配下の、全店舗IDを返すヘルパー関数（閲覧専用アクセスの起点）
-- security definer必須: storesを内部で参照するため、invoker権限のままだとstores自身のRLSポリシーが
-- 再びこの関数を呼び出し無限再帰になる（"stack depth limit exceeded"で必ず失敗する）
create or replace function my_org_store_ids()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  select s.id
  from stores s
  join organization_members om on om.organization_id = s.organization_id
  where om.user_id = auth.uid();
$$;

-- 各テーブル共通：自分の店舗のデータだけ read/write できる
create policy "users can see their own membership"
  on store_members for select using (user_id = auth.uid());

create policy "users can see their own org membership"
  on organization_members for select using (user_id = auth.uid());

create policy "org members can see their organization"
  on organizations for select using (
    id in (select organization_id from organization_members where user_id = auth.uid())
  );

create policy "store members can access their store"
  on stores for select using (id in (select my_store_ids()));

create policy "org members can view their organization's stores"
  on stores for select using (id in (select my_org_store_ids()));

create policy "store owners can update their store"
  on stores for update using (
    id in (select store_id from store_members where user_id = auth.uid() and role = 'owner')
  );

create policy "store members can access their staff"
  on staff for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's staff"
  on staff for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their customers"
  on customers for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's customers"
  on customers for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their customer commission rules"
  on customer_staff_commission_rules for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's customer commission rules"
  on customer_staff_commission_rules for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their menu"
  on menu_items for all using (store_id in (select my_store_ids()));

create policy "store members can access their tabs"
  on tabs for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's tabs"
  on tabs for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their tab items"
  on tab_items for all using (
    tab_id in (select id from tabs where store_id in (select my_store_ids()))
  );

create policy "org members can view their organization's tab items"
  on tab_items for select using (
    tab_id in (select id from tabs where store_id in (select my_org_store_ids()))
  );

create policy "store members can access their tab payments"
  on tab_payments for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's tab payments"
  on tab_payments for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their receivable collections"
  on receivable_collections for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's receivable collections"
  on receivable_collections for select using (store_id in (select my_org_store_ids()));

create policy "store members can view their tab logs"
  on tab_logs for select to authenticated
  using (store_id in (select my_store_ids()));

create policy "store members can create their tab logs"
  on tab_logs for insert to authenticated
  with check (store_id in (select my_store_ids()));

create policy "store members can access their attendance"
  on attendance for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's attendance"
  on attendance for select using (store_id in (select my_org_store_ids()));

create policy "store members can access their expenses"
  on expenses for all using (store_id in (select my_store_ids()));

create policy "org members can view their organization's expenses"
  on expenses for select using (store_id in (select my_org_store_ids()));

-- ============================================================
-- Storage（レシート画像の保存先）
-- receiptsバケットを作成し、ログイン済みユーザーのアップロードを許可する
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'receipts',
  'receipts',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "authenticated users can upload receipts"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select id::text from my_store_ids() as id)
  );

create policy "store members can view their receipts"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select id::text from my_store_ids() as id)
  );

create policy "authenticated users can delete their receipts"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] in (select id::text from my_store_ids() as id)
  );

-- ============================================================
-- インデックス（店舗数・データ量が増えても検索を高速に保つため）
-- ============================================================

-- my_store_ids()が全RLSポリシーの起点になるため、これが最重要
create index if not exists idx_store_members_user_id on store_members(user_id);

create index if not exists idx_staff_store_id on staff(store_id);
create index if not exists idx_customers_store_id on customers(store_id);
create index if not exists idx_customer_staff_commission_rules_store_id on customer_staff_commission_rules(store_id);
create index if not exists idx_customer_staff_commission_rules_customer_id on customer_staff_commission_rules(customer_id);
create index if not exists idx_customer_staff_commission_rules_staff_id on customer_staff_commission_rules(staff_id);
create index if not exists idx_menu_items_store_id on menu_items(store_id);

create index if not exists idx_tabs_store_business_date on tabs(store_id, business_date);
create index if not exists idx_attendance_store_business_date on attendance(store_id, business_date);
create index if not exists idx_expenses_store_business_date on expenses(store_id, business_date);

-- tab_itemsはstore_idを持たないため、tabs経由のRLS/joinを速くする
create index if not exists idx_tab_items_tab_id on tab_items(tab_id);
create index if not exists idx_tab_payments_tab_id on tab_payments(tab_id);
create index if not exists idx_tab_payments_store_id on tab_payments(store_id);
create index if not exists idx_receivable_collections_tab_id on receivable_collections(tab_id);
create index if not exists idx_receivable_collections_store_date on receivable_collections(store_id, collected_on);

-- my_org_store_ids()が組織側RLSポリシーの起点になるため重要
create index if not exists idx_organization_members_user_id on organization_members(user_id);
create index if not exists idx_stores_organization_id on stores(organization_id);

-- ============================================================
-- 自己サインアップ：新規ユーザー登録時に自動で店舗を作成
-- auth.usersにレコードが作られたタイミングで発火し、
-- サインアップ時に渡したstore_nameでstoresを作成、そのユーザーをownerとして紐付ける
-- ただし account_type='organization' で作成されたアカウント（組織の本部アカウント）は
-- 店舗を自動作成しない（/admin側で組織メンバーとして別途登録する）
-- ============================================================
create or replace function handle_new_user_signup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_store_id uuid;
begin
  if coalesce(new.raw_user_meta_data->>'account_type', 'store') = 'organization' then
    return new;
  end if;

  insert into stores (name)
  values (coalesce(new.raw_user_meta_data->>'store_name', '新しい店舗'))
  returning id into new_store_id;

  insert into store_members (store_id, user_id, role)
  values (new_store_id, new.id, 'owner');

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user_signup();

-- ============================================================
-- 初期データ：TEVERを1店舗目として登録
-- ============================================================
insert into stores (name) values ('BAR TEVER');
