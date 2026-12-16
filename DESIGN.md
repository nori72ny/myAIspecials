# ORIGIN DESIGN.md — デザイン契約（正本）

エージェントと人間が同じ物差しで画面を作るための運用契約。哲学の随筆ではなく、
「使ってよい値」と「禁止」を明示する。外部のデザイン特化サービス（v0 の
Design Systems 2.0、Google Stitch の DESIGN.md）が共通して採用する形に倣い、
ORIGIN の実測値で固定する（2026-12-14、基礎固め第1弾。2026-12-17に
現行main a73553e基準で実測値を再確認）。

## 原則

- Muse アプリは下限。それ以上に良い外部パターンがあればそちらが基準。
- 他社の人格・プロンプト・UIそのものの複製はしない。構造と判断基準だけを取り込む。
- 機能を足すより洗練・シンプルさ。子供っぽくならない品質。
- 全軸9.0以上のみ合格（使いやすさ／分かりやすさ／一貫性／状態と回復／
  アクセシビリティ）。基本的にはOKを出さない。

## トークン（src/index.css が実体）

色は意味トークンだけを使う。生の hex / oklch を新規CSSに書かない。

- 面：`--bg-primary`（メイン）/ `--bg-sidebar` / `--bg-surface` /
  `--bg-surface-muted` / `--bg-elevated`（カード・入力欄・浮遊要素）
- 文字：`--text-primary` / `--text-secondary` / `--text-placeholder` /
  `--text-on-accent`
- 境界：`--border-default` / `--border-strong`
- アクセント：`--accent-primary` / `--accent-hover` / `--accent-soft` /
  `--accent-border`
- 状態：`--danger` / `--success`、影：`--shadow-1`〜`--shadow-3`
- ブランド：`--brand-navy` / `--brand-cream` / `--brand-gold`
- 背景3層（ライト）：メイン oklch(97%.010 85) / サイドバー
  oklch(94.5%.014 85) / カード oklch(99.5%.004 85)。ダークはネイビーグレー
  3層（22% / 19% / 26%）。季節キャンバス（冬・クリスマスの冷たい白＋上部の
  冷たい光）は意図的設計で変更しない。

## タイポグラフィ

- 見出し `--font-brand`（M PLUS Rounded 1c）/ 本文 `--font-sans`
  （Noto Sans JP）/ 等幅 `--font-mono`
- サイズは名前付きスケールだけを使う：
  `--font-size-caption` 11 / `--font-size-note` 12 / `--font-size-ui` 13 /
  `--font-size-sub` 14 / `--font-size-section` 15 /
  `--font-size-reading` 16 / `--font-size-dialog-title` 18 /
  `--font-size-screen-title` 24（px）。ホーム見出しはデスクトップ32px
  ヒーロー、モバイル24pxが確定仕様。

## 間隔・角丸・動き

- 間隔：`--space-1`〜`--space-6`（4 / 8 / 12 / 16 / 20 / 24px）。
  画面端の余白は16px（モバイル12px）を基準にする。
- 角丸：`--radius-xs` / `--radius-control` / `--radius-card` /
  `--radius-panel` / `--radius-composer` / `--radius-bubble` /
  `--radius-full`。実測の主流は 999 / 16 / 12px。
- 動き：`--duration-fast` 140ms / `--duration-base` 200ms /
  `--duration-panel` 300ms、`--ease-standard` / `--ease-panel`。
  跳ね・行き過ぎは使わない（オリン等の生命感の動きは別契約）。
  `prefers-reduced-motion` で必ず止める。背景アニメーションは常時不採用
  （状態連動のみ）。
- タップ領域は44px以上（視覚寸法が小さくても領域で確保）。

## 部品の語彙（有限のメニューから選ぶ）

新規部品を発明する前に既存を使う：`origin-primary-button` /
`origin-secondary-button` / `origin-close-button` / `origin-surface` /
`origin-surface-muted` / `origin-composer` / `origin-nav-active` /
スターターチップ（高さ36px・角丸999px・文字13px・アイコン15px・枠1px・
背景透明）/ 会話ピル（紺ピル高さ36px、640px未満は36px円形）/
サイドバー（幅232px、項目 高さ40px・文字14px・500）/
オリンプレゼンス（常駐96px・パネル112px・ホーム行108px、スクロール中は
ドック帯40px）/ ジェスチャーボタン（ヘッダー直下右、44pxピル、
モバイル48px円形、ON時はPiPカード）。
アイコンは lucide-react で統一し、絵文字をUIアイコンに使わない。

## 禁止・注意（実測した罠）

- ダーク汎用規則 `button:first-child:has(svg)` は面を持つボタンを透明化する。
  新しい浮遊ボタンは除外リストへ追加するか、規則側で限定する。
- `[class*="header"]` 一括塗りのような部分文字列セレクタで面を塗らない。
- `opacity: 0.35` はCSSピンテストの禁止値（スクロール時フェード廃止の契約）。
- ドメイン照合など文字列判定は部分一致でなく完全一致（CodeQL）。
- `!important` は現行297件（2026-12-17、main a73553e実測）が上限の目安。
  新規追加は理由をコメントし、既存の上書き構造を増やさない。
- 固定日付フィクスチャ＋壁時計判定は時限破損になる（注入時計を一貫させる）。

## 検証

- `npm run lint`（tsc＋design-token-lock）を通す。
- 実画面を PC / モバイル × ライト / ダークで撮影し、computed style を実測する。
- セレクタが本番表示経路の実要素にマッチするかまで確認する。
- 公開前はプレビューで同検査、公開後も本番で同検査を繰り返す。

## SOLA への共有

この契約の構造（意味トークン／名前付きスケール／有限の部品語彙／禁止リスト／
実画面検証）は SOLA にもそのまま適用できる。色味・書体・部品寸法は各製品の
正本に従い、契約の形だけを共通化する。
