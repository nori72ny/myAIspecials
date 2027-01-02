import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GESTURE_SAFE_ACTIONS } from './gestureSafety';

/**
 * CI guard (2026-12-22): every gesture-marked element must carry
 * a structural data-gesture-action declaration from the safe
 * allowlist, so a dangerous control can never become
 * gesture-operable by an allow/target mark alone.
 */
function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return name.endsWith('.tsx') && !name.endsWith('.test.tsx') ? [path] : [];
  });
}

const MARK_RE = /data-gesture-(?:allow|target)=("[^"]*"|\{`[^`]*`\}|\{[^}]*\})/g;

describe('gesture action coverage', () => {
  const files = tsxFiles(join(process.cwd(), 'src'));

  it('every marked element declares a safe action', () => {
    const problems: string[] = [];
    let marks = 0;
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(MARK_RE)) {
        const value = match[1] ?? '';
        if (value === '"kind:key"') continue; // documentation comment
        marks += 1;
        const tail = source.slice(match.index, match.index + 400);
        const tagTail = tail.split('>')[0] ?? '';
        const action = /data-gesture-action=(?:"([^"]*)"|\{[^}]*'([a-z-]+)'[^}]*\})/.exec(tagTail);
        const kind = action?.[1] ?? action?.[2];
        if (!kind) {
          problems.push(`${file}: mark ${value.slice(0, 60)} has no data-gesture-action`);
        } else if (!GESTURE_SAFE_ACTIONS.has(kind)) {
          problems.push(`${file}: action "${kind}" is not in the safe allowlist`);
        }
      }
    }
    expect(marks).toBeGreaterThanOrEqual(49);
    expect(problems).toEqual([]);
  });

  it('starter chips are gesture-marked only when editBeforeSend', () => {
    const app = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(app).toContain(
      "data-gesture-target={chip.editBeforeSend ? `starter:${chip.label}` : undefined}",
    );
    expect(app).not.toContain('data-gesture-target={`starter:');
  });

  it('external news links are gesture-denied', () => {
    const news = readFileSync(
      join(process.cwd(), 'src/components/OrinAiNewsPage.tsx'),
      'utf8',
    );
    expect(news.match(/data-gesture-safety="deny"/g)).toHaveLength(2);
  });
});
