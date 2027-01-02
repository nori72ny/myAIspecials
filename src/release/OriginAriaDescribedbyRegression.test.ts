import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

describe('ORIGIN composer aria-describedby boundary', () => {
  it('describes only the textarea with the keyboard/drop guidance', () => {
    expect(app.match(/aria-describedby="origin-chat-guidance"/g)).toHaveLength(1);
    expect(app).toContain('id="origin-chat-guidance"');
  });

  it('keeps the guidance on the composer textarea, not on send/stop buttons', () => {
    const textarea = app.match(/<OriginComposer[^>]*aria-describedby="origin-chat-guidance"/);
    expect(textarea).not.toBeNull();
    expect(app).not.toMatch(/data-testid="stop-generation-button"[^>]*aria-describedby/);
    expect(app).not.toMatch(/data-testid="queue-send-button"[^>]*aria-describedby/);
  });
});
