import React from 'react';

/**
 * 設定の記憶項目など、保存された短文をそのまま文字として出すと
 * `**月3回**` のような装飾記号が利用者の目に触れてしまう場所の
 * ための、行内だけの軽い整形表示（週次品質検査 第2回 欠陥#1、
 * 2026-11-30）。対応するのは太字 `**...**` のみで、それ以外は
 * 従来どおり素の文字列として描く（HTML は一切解釈しない）。
 * 編集用の入力欄や aria-label には使わず、表示専用。
 */
export default function InlineMarkdownText({ text }: { text: string }) {
  // 行頭の見出し記号（## 等）は、保存文に混ざると記号のまま
  // 目に触れるため表示では落とす（原文は変えない）。
  const readable = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  const parts = readable.split(/(\*\*[^*\n]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        const bold = part.match(/^\*\*([^*\n]+)\*\*$/);
        if (bold) return <strong key={`b-${index}`}>{bold[1]}</strong>;
        return <React.Fragment key={`t-${index}`}>{part}</React.Fragment>;
      })}
    </>
  );
}
