import { isInlineNumericTableGoal } from './agentNumericTable.js';
import type { ToolName } from './toolRegistry.js';

export type AgentToolPlanDecisionV3 =
  | { ok: true; toolName: ToolName; reasonCode: string }
  | { ok: false; code: 'AGENT_TOOL_SELECTION_AMBIGUOUS' | 'AGENT_MULTI_TOOL_PLAN_REQUIRED' };

type ScoredTool = { toolName: ToolName; score: number; reasonCode: string };

const includes = (value: string, pattern: RegExp): boolean => pattern.test(value);

function scoreGoal(goal: string): ScoredTool[] {
  // Negated clauses (unseen probe 2026-12-23 round 5): 「検索しないで」
  // and 「画像は不要」 name a tool only to exclude it; scoring the raw
  // goal planned the excluded step. Drop each clause up to its
  // negation marker before scoring. The clause is bounded by sentence
  // punctuation so a later positive request in the same goal survives.
  // Intent-frame slice (2026-12-25): the negation scope is the whole
  // clause, not a 24-character window — a long excluded clause
  // (「ウェブ検索や外部の最新情報の確認は一切しないでください」)
  // used to survive scoring and plan the excluded step. The clause
  // stays bounded by sentence punctuation, so a later positive
  // request in the same goal still survives.
  const value = goal.normalize('NFKC').toLowerCase()
    // Verb negation excludes its whole clause prefix.
    .replace(/[^、。,.!?？！]*?(?:しないで|使わないで|しなくて(?:いい|よい|結構)|入れないで)/g, ' ')
    // Noun exclusion (画像は不要 / 出典なしで) drops only the noun
    // phrase attached to the marker, so an earlier positive topic in
    // the same clause (最新のニュースを出典なしでまとめて) survives.
    .replace(/[^、。,.!?？！を]{1,16}?(?:は不要|不要です|は要らない|要りません|は省いて|を省いて|は除いて|を除いて|は省略して|を省略して|は飛ばして|を飛ばして)/g, ' ')
    .replace(/[^、。,.!?？！を はがにの]{1,6}?(?:なしで|抜きで)/g, ' ')
    // Verb-stem negation (画像は作らなくていい / 調べなくて大丈夫)
    // and contrast exclusion (画像ではなく文章で) name a tool only
    // to exclude it; drop the excluded clause prefix / noun phrase
    // so the surviving positive request is what gets planned.
    .replace(/[^、。,.!?？！]*?(?:なくて(?:いい|よい|大丈夫|結構|構わない)|なくても(?:いい|よい|大丈夫|結構|構わない))/g, ' ')
    .replace(/[^、。,.!?？！を]{1,16}?(?:ではなく|じゃなくて|でなく)/g, ' ')
    // ず-negation (画像を作らずに文章で / 検索せずに要約だけ):
    // the excluded operation and its clause prefix drop, the
    // surviving positive request after it stays.
    .replace(/[^、。,.!?？！]*?(?:せずに|作らずに|調べずに|使わずに|入れずに|含めずに|書かずに|保存せずに)/g, ' ');
  const rows: ScoredTool[] = [];
  // File-name masking (fix5, external advice 2026-12-25): nouns
  // inside a file name or path (メモ.txt / 提案書.pdf) name the
  // material, not a deliverable — scoring them added a document
  // step beside the file step. Taxonomy and frames score the
  // masked value; the named-file role frames below still see the
  // original through hasNamedFile / the namedfile placeholder.
  const maskedValue = value.replace(/[a-z0-9_@/-]+\.[a-z0-9_-]{1,12}|[\u3040-\u30ff\u4e00-\u9fffー]{1,20}\.(?:txt|md|pdf|csv|json|yaml|yml|docx|xlsx|pptx|png|jpe?g|gif|svg|html|ts|js|py)/g, ' namedfile ');

  const add = (toolName: ToolName, score: number, reasonCode: string, pattern: RegExp) => {
    if (includes(maskedValue, pattern)) rows.push({ toolName, score, reasonCode });
  };

  // Round 4 unseen probe (6/20 exact): competitor comparison is
  // research, logo is visual work, and common deliverable nouns
  // (下書き/構成案/謝罪文/台本/行程/契約書/仕様書/手順書/比較表)
  // plus data work (グラフ化/前年比/推移予測) and DB/API design
  // scored zero. Added as taxonomy, scoped where a bare word
  // (予測) would capture weather questions.
  add(
    'web_search_grounding',
    4,
    'current-research',
    /\b(search|research|look\s*up|latest|current|news|fact[- ]?check|web)\b|調べ|検索|最新|ニュース|出典|ファクトチェック|ウェブ|競合|他社.{0,12}比較|(?:料金|価格|プラン|製品|サービス).{0,12}比較/,
  );
  // Fact-question fallback (external comparison, 2026-12-10): a
  // bare question (「日本で一番大きい湖はどこですか」) or an
  // information request (「日本の人口について教えてください」)
  // is a research intent even without the explicit 調べ verb —
  // the planner used to score it zero and refuse the plan as
  // ambiguous, so the agent screen could not be asked a plain
  // question at all (production b1b93a96, reproduced on the
  // pre-PR#1733 base). Scored 1 — a last resort that only fires
  // when no other tool scores at all: any existing signal (code
  // 2, document 3, research 4, file 5) outranks it in the
  // fallback, and it is never strong, so it can neither join nor
  // displace another tool's plan. A goal with no signal at all
  // still fails closed as ambiguous.
  add(
    'web_search_grounding',
    1,
    'fact-question',
    /(?:ですか|ますか|でしょうか|でしょう|かな|[？?])(?:[。．\s]*)$|教えて|おしえて|知りたい|\b(?:what|where|when|who|whom|which|how|tell\s+me)\b/i,
  );
  add(
    'repository_explorer',
    4,
    'repository-overview',
    /\b(repository|repo|codebase|project\s+structure|file\s+tree)\b|リポジトリ|コードベース|ディレクトリ構成|フォルダ構成|ファイル一覧|プロジェクト構成/,
  );
  add(
    'file_reader',
    5,
    'read-specific-file',
    /(?:\b(read|open|inspect|show)\b.{0,32}\b(file|source)\b)|(?:(?:ファイル|ソース).{0,24}(?:読|開|確認|表示|見せ|内容|中身|見て|チェック))|(?:(?:読|開|確認|表示|見せ).{0,24}(?:ファイル|ソース))/,
  );
  add(
    'file_writer',
    5,
    'write-specific-file',
    /(?:\b(create|write|add|edit|modify|update|patch)\b.{0,32}\b(file|source)\b)|(?:(?:ファイル|ソース).{0,24}(?:作成|作って|作り|追加|追記|編集|修正|更新|変更|書き換え|置き換え|書いて|書き込|記録|保存|書き出し|出力|エクスポート))|(?:(?:作成|作って|作り|追加|編集|修正|更新|変更|書き換え|置き換え|書いて|書き込|記録).{0,24}(?:ファイル|ソース))|(?:(?:売上|一覧|(?<!比較|日程|予定|工程|スケジュール)表(?!現|示|情|面)|CSV|ファイル|ドキュメント).{0,24}(?:作成|作って|作り))|(?:(?:ファイル|ドキュメント).{0,16}(?:保存|書き出し|出力))/i,
  );
  // Verification is a step only when an operation actually runs it
  // (テストを実行して / テストして / ビルドが通るか確認して). A bare
  // noun as material or topic (テスト結果をまとめて / 検証結果の
  // レポート) must not add a verification step beside the real
  // deliverable.
  add(
    'verification_runner',
    5,
    'verification-command',
    /\b(?:run|execute)\b.{0,24}\b(?:tests?|lint|typecheck|build|verification)\b|\b(?:tests?|lint|typecheck|build|verification)\b.{0,16}\b(?:run|execute|pass|check)\b|(?:テスト|型チェック|ビルド|検証)(?:と(?:テスト|型チェック|ビルド|検証))?(?:を|も|は)?(?:実行|走らせ|回して|かけて|通るか|通して|して|ください)|(?:実行|走らせ|回して).{0,16}(?:テスト|型チェック|ビルド|検証)/,
  );
  // An image step needs an explicit visual operation, not a bare
  // topic noun: 「写真の整理方法を教えて」 is not image generation.
  // The operation may precede or follow the noun, and a bare
  // request form (〜が欲しい / 〜をお願い) counts as the operation.
  add(
    'image_prompt_compiler',
    4,
    'visual-request',
    /(?:画像|バナー|ポスター|サムネ|イラスト|写真|ビジュアル|ロゴ|アイコン|図解|表紙|壁紙|似顔絵|挿絵|絵(?!本)).{0,24}(?:作って|作り|作成|生成|描いて|描く|描き直して|デザイン|出して|編集|加工|変換|変えて|用意して|用意|考えて|欲しい|ほしい|ください|お願い)|(?:作って|作成|生成|描いて|デザイン|用意して).{0,24}(?:画像|バナー|ポスター|サムネ|イラスト|写真|ロゴ|アイコン|図解|壁紙|似顔絵|挿絵|絵(?!本))|画像プロンプト|\b(?:create|generate|draw|design)\b.{0,32}\b(?:image|visual|banner|poster|thumbnail|illustration|photo|logo|icon)\b|\b(?:image|banner|poster|thumbnail|illustration|logo|icon)\b.{0,24}\b(?:please|create|generate|draw|design)\b/i,
  );
  // Schedule tables (日程表/予定表/工程表/スケジュール表, round 3) are
  // composed document deliverables, not file artifacts: without this
  // the file-writer's generic 表…作成 pattern captured them. Explicit
  // file tables (売上表/一覧表) stay file writes via EXPLICIT_FILE_INTENT.
  add(
    'document_generator',
    3,
    'document-request',
    /\b(document|report|proposal|memo|brief|draft|write[- ]?up)\b|文書|ドキュメント|レポート|報告書|提案書|企画書|メモ|文章|資料|日程表|予定表|工程表|スケジュール表|下書き|構成案|謝罪文|台本|行程|契約書|仕様書|手順書|比較表|文字起こし|お礼状|案内文|挨拶文|faq|日報|週報|月報|マニュアル|原稿|文面/,
  );
  // Intent-verb taxonomy (unseen-task probe 2026-12-23, 4/20 exact):
  // the planner scored document *nouns* (レポート/提案書) but not the
  // common document *work* verbs, so plain requests — 翻訳, 議事録,
  // 校正, 要約, リスト作成, 一覧化 — scored zero and the plan failed
  // closed as ambiguous (入口なし, the largest failure class at 6/19
  // planner-level cases). Same for numeric work verbs (検算/集計/計算/
  // 分析), which belong to the code interpreter's deterministic
  // computation. Scored 3 (strong) like document-request: they name
  // a concrete deliverable, and they compose with research/file steps
  // in canonical order instead of displacing them. 要点 is deliberately
  // excluded — it stays an organize-intent marker so research goals
  // keep the research-synthesis reason code.
  add(
    'document_generator',
    3,
    'document-work',
    /翻訳|議事録|校正|書き直し|書き直して|要約|一覧に(?:して|まとめ)|リストを?(?:作って|作り|作成)|\b(?:translate|proofread|summarize|minutes)\b/,
  );
  // Material summarization (unseen-task probe 2026-12-23 round 3,
  // 9/20 exact): 要点 stays an organize-intent marker for research
  // goals, but when the goal names source material — 論文/記事/文献 —
  // and asks for its 要点/ポイント, the deliverable is a composed
  // document, not a web search and not an ambiguous refusal
  // (「論文の要点をまとめて」 scored zero; 「論文を読んで要点を教えて」
  // fell to the fact-question fallback). Scoped to material nouns so
  // 「調べて要点を整理」 keeps the research-synthesis path. The same
  // round: explaining a mechanism/system (仕組みを説明して) is a
  // composed explanation, also document work.
  add(
    'document_generator',
    3,
    'material-summary',
    /(?:論文|記事|文献|書籍).{0,24}(?:要点|ポイント|まとめ|整理|要約)|(?:仕組み|制度|料金体系|仕様)を(?:説明|解説)/,
  );
  add(
    'code_interpreter',
    3,
    'numeric-work',
    // chart/graph/convert need a creation or unit context: bare
    // nouns fired on "chart-value change" in an attachment-bound
    // K8s goal and inserted a code step (CI, PR #1885).
    /検算|集計|計算|分析|グラフに(?:して|し)|前年比|増減率|構成比|平均|中央値|換算|差額|割合|合計を?出|(?:割引|税込|税抜).{0,16}(?:いくら|金額|価格)|(?:売上|在庫|需要|推移|データ).{0,16}予測|\b(?:calculate|aggregate|analyze|analyse)\b|\b(?:make|create|draw|plot|generate)\b.{0,24}\b(?:chart|graph)\b|\b(?:chart|graph)\s+of\b|\bconvert\b.{0,24}\b(?:eur|jpy|usd|gbp|cny|krw|kg|km|miles?|celsius|fahrenheit)\b/,
  );
  add(
    'code_interpreter',
    2,
    'code-analysis',
    /\b(code|script|function|bug|debug|algorithm|typescript|javascript|python)\b|コード|スクリプト|関数|バグ|デバッグ|アルゴリズム|実装|正規表現|SQL|クエリ/,
  );
  // Code *work* verbs (unseen-task probe 2026-12-23 round 2, 5/20
  // exact): a bare code noun scores 2, so 「バグを修正してテストして」
  // planned verification only — the actual fix step fell out of the
  // plan whenever a strong step (verification 5, document 3) was
  // present (11/20 cases). When a code noun pairs with a work verb
  // (修正/直して/改善/見直し/レビュー/説明/方針/原因), or the goal
  // says デバッグ outright, the code step is a concrete deliverable
  // and scores 3 (strong) so it composes in canonical order before
  // verification/document steps. A code noun as mere topic
  // (「コードを調べて要点を整理」) stays score 2 and does not join.
  add(
    'code_interpreter',
    3,
    'code-work',
    /デバッグ|(?:データベース|API|システム).{0,16}設計|(?:コード|スクリプト|関数|バグ|不具合|アルゴリズム|実装|エラー).{0,20}(?:修正|直して|直す|改善|見直し|見直して|レビュー|説明|方針|原因|対応)|(?:修正|改善|見直し).{0,20}(?:コード|スクリプト|関数|バグ|不具合|アルゴリズム)|\b(?:debug|fix\s+(?:the\s+)?(?:bug|code)|code\s+review)\b/i,
  );
  // Code *generation* is a strong signal on its own: without it, a request
  // like 「CSVを読み込んで平均を計算するPythonコードを作成してください」 is
  // captured by the file-writer's generic "…を作成" pattern and never reaches
  // the coding backend. コードレビュー / コードネーム are not generation.
  add(
    'code_interpreter',
    4,
    'code-generation',
    /(?:(?:コード(?!レビュー|ネーム)|スクリプト|プログラム|関数|正規表現|SQL|クエリ).{0,30}(?:作成|作って|作り|書いて|書く|生成|実装|開発))|(?:(?:作成|作って|書いて|生成|実装).{0,30}(?:コード(?!レビュー|ネーム)|スクリプト|プログラム|正規表現|クエリ))|(?:\b(?:write|create|generate|implement)\b.{0,32}\b(?:code|script|function|program)\b)/,
  );
  // System building (unseen-task probe 2026-12-23 round 3): building a
  // mechanism/system/app/tool — 仕組みを作って, システムを構築して,
  // アプリを作って — is code work, but none of those nouns scored, so
  // the plan failed closed as ambiguous. The verb must directly take
  // the build noun as its object (を), so 「仕組み作りの資料を作って」
  // stays a document request; noun-verb compounds (アプリ作成) count
  // for system/app/tool but not 仕組み作り.
  add(
    'code_interpreter',
    3,
    'system-build',
    /(?:仕組み|システム|アプリ|ツール)を(?:作って|作り|作成|構築|開発|実装)|(?:システム|アプリ|ツール)(?:作成|構築|開発)/,
  );
  // Reading a file named explicitly in the goal (「notes.txtの内容を確認して」)
  // is a file-reader request even when the words ファイル/ソース never appear.
  add(
    'file_reader',
    5,
    'read-named-file',
    /[a-z0-9_@-]+\.[a-z0-9_-]{1,12}[^、。,.!?？！]{0,24}(?:確認|読|見せ|開|内容)/,
  );

  // Intent-frame entrance (2026-12-25, AGENT_NEXT_SLICE): the scored
  // taxonomy above only fires on known nouns/verbs, so an unknown
  // deliverable name, a material transformation, a table-format
  // output, or a file named far from its operation scored zero and
  // the plan failed closed (入口なし, 6/41). The frames below bind
  // roles inside each clause — object/material + operation +
  // output form / save destination — instead of adding vocabulary.
  // A step is created only when a frame completes; a noun that is
  // mere topic or modifier does not become a step, and a vague
  // object (何か / いい感じ) stays ambiguous.
  // Clause boundaries are sentence punctuation; a dot inside a
  // named file (config.yaml) is not a boundary.
  const clauses = maskedValue.split(/[、。!?？！\n]+|,\s+|\.\s+/).filter(clause => clause.trim().length > 0);
  const VAGUE_OBJECT = /何か|なにか|いい感じ|適当|面白い(?:こと|もの)|すごい(?:もの|こと)|何でも|なんでも|よさそうなもの|良いもの|いいもの|何かしら|何となく|なんとなく/;
  const NON_DOCUMENT_OBJECT = /コード|スクリプト|プログラム|関数|正規表現|クエリ|画像|ロゴ|イラスト|写真|バナー|ポスター|サムネ|アイコン|図解|壁紙|似顔絵|挿絵|絵(?!本)|ファイル|csv|システム|アプリ|ツール|仕組み|表(?!現|情)|一覧表|グラフ/;
  for (const clause of clauses) {
    // Unknown concrete deliverable: 「対象を作って/書いて/まとめて/
    // 用意して」 is document work unless the same clause explicitly
    // names code, image, file, system building, or table form.
    const deliverable = clause.match(/([^\s]{2,40}?)(?:を|の案を|案を)(?:作って|作り|作成して|作成|書いて|書く|まとめて|まとめ|用意して|用意|準備して|準備|仕上げて|下書きして|考えて|提案して)/);
    if (deliverable && !VAGUE_OBJECT.test(deliverable[1]) && (!NON_DOCUMENT_OBJECT.test(clause) || /(?:文案|文章|原稿|台本|説明文|紹介文|キャッチコピー)(?:を|の案を)/.test(clause))) {
      rows.push({ toolName: 'document_generator', score: 3, reasonCode: 'deliverable-frame' });
    }
    // Material transformation without a deliverable noun:
    // 「決定事項を抽出して」「文章を添削して」.
    if (/(?:抽出|添削|推敲|言い換え|抜き出し|洗い出し)(?:して|し|する)?/.test(clause)
      && !NON_DOCUMENT_OBJECT.test(clause) && !VAGUE_OBJECT.test(clause)) {
      rows.push({ toolName: 'document_generator', score: 3, reasonCode: 'material-transform' });
    }
    // Table/list output form is a composed document deliverable
    // (deterministic calculation inside the document step), unless
    // an explicit file artifact or save destination is named.
    if (/(?:表形式|表に|表として|一覧で|一覧として|リスト形式|箇条書きで).{0,16}(?:まとめ|示|見せ|出し|整理|並べ)/.test(clause)
      && !/ファイル|csv|保存|一覧表|売上表/.test(clause)) {
      rows.push({ toolName: 'document_generator', score: 3, reasonCode: 'table-format-frame' });
    }
    // Explanation deliverable: 「書き方を説明して」「違いを解説して」
    // is composed document work unless the object is code itself
    // (code-work owns that) or an image/file operation is explicit.
    if (/(?:説明|解説)(?:して|し|する)/.test(clause)
      && !/コード|スクリプト|関数|バグ|エラー/.test(clause) && !VAGUE_OBJECT.test(clause)) {
      rows.push({ toolName: 'document_generator', score: 3, reasonCode: 'explanation-frame' });
    }
    // Research frame: investigation verbs and gathering external
    // material, beyond the 調べ/検索 taxonomy.
    if (/調査(?:して|し|する)|リサーチ|(?:事例|情報|動向|トレンド|ニュース)を(?:集めて|拾って|把握して)|(?:画像|写真|事例|情報|記事|サイト|サービス|製品).{0,16}(?:探して|探す|見つけて)/.test(clause)) {
      rows.push({ toolName: 'web_search_grounding', score: 4, reasonCode: 'research-frame' });
    }
  }
  // File role relation: an explicit named file binds to a read or
  // write operation by role inside the same clause (or an anaphoric
  // そのファイル clause), not by the old 24-character proximity
  // window and not by an unrelated operation in another clause —
  // 「config.yamlを修正して、結果を確認して」 is one write step,
  // not reader + writer.
  const hasNamedFile = /[a-z0-9_@-]+\.[a-z0-9_-]{1,12}/.test(value);
  const fileClauses = clauses.filter(clause => /namedfile|そのファイル|このファイル|同ファイル/.test(clause));
  if (fileClauses.some(clause => /読|開|確認|内容|中身|見せ|見て|チェック|コピー|複製|移動|移して|変換/.test(clause))) {
    rows.push({ toolName: 'file_reader', score: 5, reasonCode: 'read-named-file-frame' });
  }
  if (fileClauses.some(clause => /保存|書き|更新|修正|編集|追加|追記|作成|上書き|出力|エクスポート|記録|コピー|複製|移動|移して|変換/.test(clause))) {
    rows.push({ toolName: 'file_writer', score: 5, reasonCode: 'write-named-file-frame' });
  }
  // Explicit save destination / export format without the word
  // ファイル: 「pdfとして出力して」「結果を保存しておいて」.
  if (/(?:pdf|csv|excel|テキスト|マークダウン|md)(?:形式)?(?:として|で)?(?:保存|出力|書き出し|エクスポート)/.test(value)
    || /(?:に|へ|として)保存(?:して|しておいて|する)/.test(value)
    // A bare explicit save/export operation is a file write even
    // without a named destination: 「結果を保存しておいて」
    // 「一覧をエクスポートして」. Negated saves were stripped above.
    || /(?:を|も)(?:保存|書き出し|エクスポート|出力)(?:して|しておいて|する)/.test(value)
    || /(?:保存|エクスポート)(?:しておいて|してください)/.test(value)
    || /(?:て|で)(?:保存|出力|エクスポート)(?:して|しておいて|する)/.test(value)
    || /(?:ファイル|namedfile)(?:に|へ)(?:追記|書き込|記録)(?:して|する)/.test(value)) {
    rows.push({ toolName: 'file_writer', score: 5, reasonCode: 'save-destination-frame' });
  }
  // File transform chain (fix4, 2026-12-25): reading file material
  // and transforming it — 「data.csvを読んで要約して保存して」
  // 「添付ファイルの内容をまとめて保存して」 — is reader +
  // document (+ writer), but the generic frames above are blocked
  // by the file noun in the clause, so the document step fell out
  // of the chain (工程欠落). The transform verb plus explicit file
  // material completes the frame; a bare read + save stays two
  // steps because no transform verb is present.
  if (/(?:ファイル|添付|namedfile)/.test(maskedValue)
    && /(?:要約|まとめて|抽出|翻訳|校正|添削|整理して|言い換え)/.test(value)
    && /読|見|確認|開|内容|中身/.test(value)) {
    rows.push({ toolName: 'document_generator', score: 3, reasonCode: 'file-transform-chain' });
  }
  // Mechanical format conversion of file material (fix5 operation
  // typing): 「data.csvをjson形式に変換して保存して」 is
  // reader + code (deterministic conversion) + writer, not a
  // document step. Semantic transforms stay document above.
  if (/(?:ファイル|添付|namedfile)/.test(maskedValue)
    && /(?:形式に変換|形式へ変換|に変換して|へ変換して|変換して保存)/.test(maskedValue)
    && !/(?:要約|翻訳|校正|添削|言い換え)/.test(maskedValue)) {
    rows.push({ toolName: 'code_interpreter', score: 3, reasonCode: 'file-format-conversion' });
  }
  // Attachment as explicit read material: 「添付の表を見て集計して」.
  if (/添付/.test(value) && /読|見|確認|開|集計|分析/.test(value)) {
    rows.push({ toolName: 'file_reader', score: 5, reasonCode: 'read-attachment-frame' });
  }

  // Topic-noun suppression (intent-frame slice): a tool noun that is
  // only the topic of an explanation — 「画像生成の仕組みを説明して」
  // 「テストの書き方を説明して」「検索エンジンの仕組みを解説して」
  // — must not become a step beside the document step. The row is
  // dropped only when no operation verb actually takes that noun as
  // its object, so real image/verification/research/file work stays.
  const explanationTopic = /(?:説明|解説|教えて|とは|仕組み|基本|歴史|違い|書き方)/.test(value);
  if (explanationTopic) {
    const imageOperated = /(?:画像|ロゴ|イラスト|写真|バナー|ポスター|サムネ|アイコン|図解|壁紙|似顔絵|挿絵|絵(?!本)).{0,16}(?:を|の案を).{0,12}(?:作って|作成|生成|描いて|デザイン|出して|用意して|考えて|ほしい|欲しい)/.test(value);
    const verificationOperated = /(?:テスト|型チェック|ビルド|検証).{0,16}(?:実行|走らせ|回して|かけて|して)/.test(value)
      && !/(?:テスト|型チェック|ビルド|検証)の(?:書き方|仕組み|基本|歴史|違い)/.test(value);
    const researchOperated = /調べ|検索して|最新|ニュース|出典|調査(?:して|し)|リサーチ/.test(value);
    const fileOperated = /ファイル.{0,16}(?:を|に)(?:保存|作成|作って|書き|読|開|確認)/.test(value);
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row.toolName === 'image_prompt_compiler' && !imageOperated) rows.splice(index, 1);
      else if (row.toolName === 'verification_runner' && !verificationOperated) rows.splice(index, 1);
      else if (row.toolName === 'web_search_grounding' && row.reasonCode === 'current-research' && !researchOperated) rows.splice(index, 1);
      else if ((row.toolName === 'file_writer' || row.toolName === 'file_reader') && !fileOperated
        && !hasNamedFile && !/添付/.test(value)) rows.splice(index, 1);
    }
  }

  // Inline numeric table (production run defect, 2026-12-24): a goal
  // carrying its own labeled series and asking for 合計/平均/前月比を
  // 表にまとめて scored only numeric-work (平均) and planned a single
  // code_interpreter step — which merely dispatches a V14 coding job,
  // so the run completed with a dispatch record and no table. The
  // deliverable is a composed table over data already in the goal,
  // computed deterministically by the document step (agentNumericTable);
  // planAgentToolsV3 drops the numeric-work code step it displaces.
  if (isInlineNumericTableGoal(goal)) {
    rows.push({ toolName: 'document_generator', score: 4, reasonCode: 'numeric-table' });
  }

  // Head-noun image rule + blocking predicates (fix5, external
  // advice 2026-12-25): the deliverable is the head noun of the
  // object phrase. 「ポスターの文案を作って」 is document work and
  // 「アイコン生成スクリプトを作って」 is code, even though a
  // visual noun appears as a modifier. Blocking predicates
  // (探す/調べる/説明する/圧縮する/作り方) never generate an
  // image. A visual head noun with a generation predicate in the
  // same clause keeps the image step.
  const VISUAL_HEAD = /(?:画像|バナー|ポスター|サムネ|イラスト|写真|ビジュアル|ロゴ|アイコン|図解|表紙|壁紙|似顔絵|挿絵|絵(?!本))(?:を|が|の案を|案を)/;
  const imageHeadOperated = /画像プロンプト/.test(maskedValue) || clauses.some(clause => VISUAL_HEAD.test(clause)
    && /(?:作って|作り|作成|生成|描いて|描く|描き直して|デザイン|出して|編集|加工|用意|考えて|欲しい|ほしい|ください|お願い)/.test(clause)
    && !/(?:探して|探す|調べ|説明|解説|圧縮|作り方|整理方法|使い方)/.test(clause));
  if (!imageHeadOperated) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index].toolName === 'image_prompt_compiler') rows.splice(index, 1);
    }
  }
  // Numeric work is not research (fix5): a clause with an explicit
  // calculation operation and given numbers must not be displaced
  // by a comparison/topic noun (比較/競合) into a research step.
  // Research stays only when external retrieval is explicit
  // (最新/ニュース/検索/調べ/調査/出典/ウェブ).
  const hasNumericWork = rows.some(row => row.toolName === 'code_interpreter' && row.reasonCode === 'numeric-work')
    && /計算|集計|検算|換算|差額|合計|平均|中央値|割合|増減率|構成比|前年比/.test(maskedValue);
  const explicitRetrieval = /最新|ニュース|検索|調べ|調査(?:して|し|する)|出典|ウェブ|リサーチ|\b(?:search|research|latest|news|web)\b/.test(maskedValue);
  if (hasNumericWork && !explicitRetrieval) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index].toolName === 'web_search_grounding' && rows[index].score >= 3) rows.splice(index, 1);
    }
  }
  // Closure check (fix5): a bare save/export with no material
  // object and no other step is a partial plan — fail closed as
  // ambiguous instead of emitting a writer step with no input.
  if (rows.length > 0 && rows.every(row => row.toolName === 'file_writer')
    && /^(?:保存|出力|エクスポート|書き出し)(?:して|してください|しておいて|する)?$/.test(maskedValue.trim())) {
    rows.length = 0;
  }

  const bestByTool = new Map<ToolName, ScoredTool>();
  for (const row of rows) {
    const current = bestByTool.get(row.toolName);
    if (!current || row.score > current.score) bestByTool.set(row.toolName, row);
  }
  return [...bestByTool.values()];
}

export function selectAgentToolV3(goal: string): AgentToolPlanDecisionV3 {
  const scored = scoreGoal(goal);
  const strong = scored.filter(row => row.score >= 3);

  if (strong.length > 1) return { ok: false, code: 'AGENT_MULTI_TOOL_PLAN_REQUIRED' };
  if (strong.length === 1) return { ok: true, toolName: strong[0].toolName, reasonCode: strong[0].reasonCode };

  const fallback = scored.sort((a, b) => b.score - a.score)[0];
  if (fallback) return { ok: true, toolName: fallback.toolName, reasonCode: fallback.reasonCode };

  return { ok: false, code: 'AGENT_TOOL_SELECTION_AMBIGUOUS' };
}

export type AgentToolStepV3 = { toolName: ToolName; reasonCode: string };

export type AgentMultiToolPlanV3 =
  | { ok: true; steps: AgentToolStepV3[] }
  | { ok: false; code: 'AGENT_TOOL_SELECTION_AMBIGUOUS'; candidates: ToolName[] };

/**
 * Raised 4 → 6 with the file-input foundation (design §3.6, J7): the
 * smallest attachment plan — reader + analyzer + one generative step —
 * plus the steps a goal legitimately combines no longer fits in four.
 * The record-side ceiling (20) and the 32KiB plan cap are unchanged,
 * and both the planner and the executor move together so a plan the
 * planner emits is always executable. Exported so the attachment
 * augmentation can derive its own step ceiling from this base
 * (resolveAgentAttachmentMaxPlanSteps in agentAttachmentPlanning.ts).
 */
export const MAX_PLAN_STEPS = 6;

// Sequential execution order: gather context first, produce artifacts next,
// persist to files after generation, and verify last. This mirrors the
// dependency direction of the agent task graph (each step may consume the
// previous step's artifact). The attachment steps lead the order: the
// reader profiles the user's data before anything else runs, and the
// analyzer's grounded output is what the generative steps consume.
const CANONICAL_STEP_ORDER: readonly ToolName[] = [
  'attachment_reader',
  'repository_explorer',
  'file_reader',
  'web_search_grounding',
  'code_interpreter',
  'attachment_analyzer',
  'document_generator',
  'image_prompt_compiler',
  'file_writer',
  'verification_runner',
];

const DOCUMENT_INTENT_PATTERN = /ドキュメント|文書|レポート|報告書|提案書|企画書|議事録|メモ|資料|日程表|予定表|工程表|スケジュール表|\b(document|report|proposal|memo|brief)\b/i;

/**
 * Organize / synthesize intent (external audit 2026-12-07, agent item):
 * a goal that asks to have material organized — 要点を整理, まとめて,
 * 結論を出して — wants a composed deliverable, not the raw material.
 * Until now this intent matched no tool: 「調べて要点を整理して」 planned
 * a single research step and the run's deliverable was the raw sources
 * JSON (search excerpts with no summary and no conclusion). When a
 * research step is planned and this intent is present, the planner
 * appends a document step in research-synthesis mode so the run ends
 * with a composed, source-cited summary built from the research
 * artifact (see the document tool's synthesis branch).
 */
const ORGANIZE_INTENT_PATTERN = /整理|まとめ|要点|結論|要約|比較|解説|ポイント|\b(summarize|summary|organize|conclusions?|key\s+points?)\b/i;
const EXPLICIT_FILE_INTENT_PATTERN = /ファイル|CSV|売上|一覧表|\b(csv|file)\b/i;

/**
 * Plans one or more tools for a goal. Unlike the legacy single-tool selector,
 * a goal that genuinely needs several tools yields an ordered step list
 * instead of AGENT_MULTI_TOOL_PLAN_REQUIRED. Known intent overlaps are
 * resolved deterministically: a "document" request that also matches the
 * file-writer creation pattern (e.g. 「ドキュメントを作成」) is a single
 * document-generation intent, not two steps, unless the goal also names an
 * explicit file/table artifact or an explicit path.
 */
export function planAgentToolsV3(goal: string): AgentMultiToolPlanV3 {
  const scored = scoreGoal(goal);
  let strong = scored.filter(row => row.score >= 3);

  const hasDocument = strong.some(row => row.toolName === 'document_generator');
  const hasWriter = strong.some(row => row.toolName === 'file_writer');
  if (hasDocument && hasWriter) {
    const normalized = goal.normalize('NFKC');
    const hasExplicitPath = /`[^`\r\n]{1,240}`/.test(normalized)
      || /(?:^|\s)((?:\.{0,2}\/)?[A-Za-z0-9_@./-]+\.[A-Za-z0-9_-]{1,12})(?![A-Za-z0-9_.-])/.test(normalized);
    if (!hasExplicitPath && DOCUMENT_INTENT_PATTERN.test(normalized) && !EXPLICIT_FILE_INTENT_PATTERN.test(normalized)
      && !/(?:保存|出力|エクスポート|書き出し)/.test(normalized)) {
      strong = strong.filter(row => row.toolName !== 'file_writer');
    }
  }

  // A code-generation step owns its file output inside the coding workspace:
  // the V3 file writer cannot consume a dispatched coding job's result, so a
  // writer step chained after code generation could only persist goal prose.
  // When both are strong (e.g. 「Pythonコードを作成してください」 also matches
  // the writer's generic creation pattern), the writer step is dropped.
  const hasCodeGeneration = strong.some(row => row.toolName === 'code_interpreter'
    && row.reasonCode !== 'file-format-conversion');
  if (hasCodeGeneration && hasWriter) {
    strong = strong.filter(row => row.toolName !== 'file_writer');
  }

  // File-write priority (fix3, 2026-12-25): an explicit file save /
  // write operation owns its clause. A generic document frame
  // (deliverable / table-format / explanation / material transform)
  // beside it is the content being written, not a second step —
  // 「結果を表形式でまとめてファイルに保存して」 is one writer step.
  // A concrete document work step in its own right (校正して
  // ファイルに保存 / 提案書を作成して保存) stays two steps.
  const GENERIC_DOCUMENT_REASONS = new Set([
    'deliverable-frame', 'table-format-frame', 'explanation-frame', 'material-transform',
  ]);
  const hasReader = strong.some(row => row.toolName === 'file_reader');
  if (hasWriter && !hasReader
    && strong.some(row => row.toolName === 'document_generator' && GENERIC_DOCUMENT_REASONS.has(row.reasonCode))) {
    strong = strong.filter(row => !(row.toolName === 'document_generator' && GENERIC_DOCUMENT_REASONS.has(row.reasonCode)));
  }
  // Saving an existing document object without creating or
  // transforming it (議事録をファイルに保存して / メモをPDFで
  // 出力して) is a file write only; the document noun names the
  // material, not a generation step. Creation/transformation
  // verbs before the save keep the document step.
  if (hasWriter
    && strong.some(row => row.toolName === 'document_generator')
    && /(?:を|の内容を)(?:ファイル|[^、。,.!?？！\s]{0,24}\.[a-z0-9_-]{1,12}|pdf|csv|excel|テキスト|マークダウン)(?:に|へ|として|で)(?:保存|出力|書き出し|エクスポート|書いて|書き込|記録)/.test(goal.normalize('NFKC').toLowerCase())
    && (!/(?:作って|作り|作成|書いて|校正|翻訳|要約|まとめて|書き直し|添削|抽出)/.test(goal.normalize('NFKC'))
      || /ファイル(?:に|へ)(?:書いて|書き込|記録)/.test(goal.normalize('NFKC')))) {
    strong = strong.filter(row => row.toolName !== 'document_generator');
  }

  // Same existing-document rule without a named destination:
  // 「議事録を保存して」「資料を出力して」 names existing material
  // plus a save operation only, so the document noun must not add
  // a generation step beside the writer (document余分追加).
  if (hasWriter
    && strong.some(row => row.toolName === 'document_generator')
    && /(?:議事録|メモ|資料|レポート|報告書|提案書|企画書|文書|ドキュメント|文章)(?:を|の内容を)[^、。,.!?？！]{0,24}(?:保存|出力|エクスポート|書き出し)/.test(goal.normalize('NFKC').toLowerCase())
    && !/(?:作って|作り|作成|書いて|校正|翻訳|要約|まとめて|添削|抽出|書き直し|整理)/.test(goal.normalize('NFKC'))) {
    strong = strong.filter(row => row.toolName !== 'document_generator');
  }

  // Inline numeric table (see scoreGoal): the document step computes
  // 合計/平均/前月比 deterministically from the series in the goal, so
  // a numeric-work code step beside it would only dispatch a coding
  // job whose result nobody reads. Code steps with a real code reason
  // (code-generation / code-work) stay.
  if (strong.some(row => row.toolName === 'document_generator' && row.reasonCode === 'numeric-table')) {
    strong = strong.filter(row => !(row.toolName === 'code_interpreter' && row.reasonCode === 'numeric-work'));
  }

  // Same-object step consolidation (fix2, 2026-12-25): one clause,
  // one deliverable. A table-format document step already includes
  // the deterministic calculation, so 「売上を集計して表形式で
  // まとめて」 is one document step, not code + document. An
  // explanation beside another strong step (「コードを修正して
  // 変更内容を説明して」) is the final report of that work, not a
  // separate document deliverable; a standalone explanation stays
  // document work, and research + explanation still gains the
  // synthesis document step below via the organize intent.
  if (strong.some(row => row.toolName === 'document_generator' && row.reasonCode === 'table-format-frame')) {
    strong = strong.filter(row => !(row.toolName === 'code_interpreter' && row.reasonCode === 'numeric-work'));
  }
  if (strong.length > 1
    && strong.some(row => row.toolName === 'document_generator' && row.reasonCode === 'explanation-frame')) {
    strong = strong.filter(row => !(row.toolName === 'document_generator' && row.reasonCode === 'explanation-frame'));
  }
  // 分析 as a modifier of a document noun (分析レポートを作って /
  // 分析結果をまとめて) is the document's topic, not a separate
  // computation step, unless a calculation verb is also present.
  if (strong.some(row => row.toolName === 'document_generator')
    && strong.some(row => row.toolName === 'code_interpreter' && row.reasonCode === 'numeric-work')
    && /分析(?:レポート|報告書|結果|資料|文書)/.test(goal.normalize('NFKC'))
    && !/計算|集計|検算|換算/.test(goal.normalize('NFKC'))) {
    strong = strong.filter(row => !(row.toolName === 'code_interpreter' && row.reasonCode === 'numeric-work'));
  }

  if (strong.length >= 1) {
    const ordered = [...strong].sort(
      (a, b) => CANONICAL_STEP_ORDER.indexOf(a.toolName) - CANONICAL_STEP_ORDER.indexOf(b.toolName),
    );
    const steps = ordered.slice(0, MAX_PLAN_STEPS).map(row => ({ toolName: row.toolName, reasonCode: row.reasonCode }));
    // Research + organize intent: append the synthesis document step
    // (audit fix above). Canonical order already places the document
    // step after the research step; the appended step is last either
    // way, and the step ceiling is respected.
    const hasResearch = steps.some(row => row.toolName === 'web_search_grounding');
    const hasDocumentStep = steps.some(row => row.toolName === 'document_generator');
    if (hasResearch && !hasDocumentStep && steps.length < MAX_PLAN_STEPS && ORGANIZE_INTENT_PATTERN.test(goal.normalize('NFKC'))) {
      steps.push({ toolName: 'document_generator', reasonCode: 'research-synthesis' });
    }
    return { ok: true, steps };
  }

  const fallback = [...scored].sort((a, b) => b.score - a.score)[0];
  if (fallback) return { ok: true, steps: [{ toolName: fallback.toolName, reasonCode: fallback.reasonCode }] };

  return {
    ok: false,
    code: 'AGENT_TOOL_SELECTION_AMBIGUOUS',
    candidates: scored.length > 0 ? scored.map(row => row.toolName) : [...CANONICAL_STEP_ORDER],
  };
}
