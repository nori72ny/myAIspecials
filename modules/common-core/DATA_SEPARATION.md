# コード同一・データ分離（2026-12-30 オーナー決定）

ORIGIN（`nori72ny/myAIspecials`）は public リポジトリ、SOLA
（`nori72ny/sola-personal`）は private リポジトリである。能力台帳の
実データには接続方法・運用状態・証跡期限・出典詳細など、公開すると
攻撃面の案内になる記載が含まれるため、次の分離を正とする。

## 分離の形

- **コードは同一**：`modules/common-core/` の `src/`・`test/`・
  `contract/`・`package.json` と `scripts/` の共通スクリプト（ランナー・pin-env・ログ／パリティ／期限／base差分検査・form判定・変異）は
  ORIGIN／SOLA でバイト同一に保つ。本ファイルも同一。モジュールの
  `package.json` 3件はパリティdigestの対象（59共有ファイル）に含む
  （D-3 v27。形別なのはリポジトリ直下の `package.json` のみで、
  パリティ走査範囲外）。
- **データは分離**：`s2-capability-ledger/data/` のみが異なる。
  - ORIGIN（public）：マスク台帳
    （`ledgerVersion` が `-masked-public` で終わる）。構造・レコード
    件数・証拠段階・分子／分母・測定値・passed は実データと同一だが、
    接続方法・運用状態・証跡期限・経路構成・出典詳細は除去／一般化
    し、`expiresAt` は持たない。期限を除去したレコードには
    `expiresAtRedacted: true` を付け鮮度 unknown とする（D-02、
    Perplexity v8。標識は期限値を含まない）。`data/ledger-pin.json` も期限値を
    持たない。
  - SOLA（private）のみ：実データ台帳（出典・期限・詳細つき）。
    実データを public 側へ置かない。
- データに束縛されるテスト期待値（digest・証跡期限）は、同一テスト
  コードが `data/ledger-pin.json`（データ側）から読む。テストコード
  自体に期限時刻などの実データ値を書かない。
- `s2-capability-ledger/README.md` はデータ側の文書として分離する
  （公開側は一般化版、private側は詳細版）。`test-output.log` は実行
  ログのため内容が異なり得る。

## 運用規則

1. 台帳を更新するときは、まず private 側の実データを更新し、次に
   マスク変換を適用して公開側を生成する。公開側を直接編集しない。
   マスク変換は `expiresAt` 除去時に `expiresAtRedacted: true` を
   必ず付け、pin digest を再生成する。
2. マスク後の台帳と公開側ツリー全体を、接続クエリ・本番URL・
   運用状態・証跡期限・経路構成の語彙で走査し、0件を確認してから
   push する（走査語彙そのものは public 側に書かない）。走査は
   private 側のマスク生成手順でのみ行う。語彙を public 側の
   コード・テスト・文書へ、文字列連結やハッシュ化など復元可能な
   形でも書かない（Claude v8 C2：公開テスト内の語彙一覧がこの規則
   違反だった）。公開側に残せるのは構造検査のみである。
3. 数値・件数・段階はマスクで変えない（水増しも目減りもしない）。
   外部合格0件・全軸9.0以上0件の表示は両形とも維持する。
4. pin はデータの隣に置くため外部アンカーではない（改ざん検出は
   外部固定が別途必要）。

## 既存公開分についての限界（重要）

- 本分離は**今後の push 分**に効く。既に public な PR ブランチ差分・
  コミット履歴に含まれた実データ記載は、次回 push でマスクしても
  履歴・PR差分・キャッシュ・フォーク・検索索引等に残り得る。
  マスク push は「既に公開されたものの回収」ではない。
- 履歴書き換え・PRの作り直し・接続クエリの変更は、それぞれ別の
  判断・承認事項であり、本分離には含めない。接続クエリは台帳以外
  の既存コードにも現れるため、台帳のマスク単独では消えない。
- したがって「公開側に実データが一切存在しない」とは主張しない。
  主張できるのは「今後 push する台帳データはマスク形であり、実
  データの正本は private 側のみ」という範囲までである。

合格ではない。外部合格は0件のままである。

## form判定とsourceRefsDigest（D-03／D-06、Perplexity v29）

- form判定は部分文字列走査でなく構造判定（`scripts/form-detect.mjs`）:
  マスク形は `-masked-public` 接尾辞＋`expiresAtRedacted: true` あり＋
  `expiresAt` なし、実データ形は接尾辞なし＋標識なし。混在・欠落・
  不整合は fail closed（exit 1）で `form=unknown` を証拠表示しない。
- パリティ出力は共有59ファイルのdigestに加え `sourceRefsDigest`
  （recordId／file／locator の正規化sha256）と件数を出す。台帳データ
  自体は共有digest対象外のまま、出典参照の変更だけは検出できる。
  実データ形の `sourceRefsDigest` は private 側で生成して要約へ載せる
  こと（本パッケージでは未取得、判断材料として明示する）。
