import type { LanguageModel } from 'ai';
import { describe, expect, it } from 'vitest';
import { BEHIND_THE_DIALOG, behindTheDialog, createBrain, type GenerateObjectFn } from '../src/llm/brain.js';
import type { FirstJudge } from '../src/llm/decision.js';
import { assertUserPrompt } from '../src/llm/prompts.js';
import { assertDialogJudgmentSchema, assertJudgmentSchema, type AssertJudgment } from '../src/llm/schemas.js';
import { RunBudget } from '../src/runner/budget.js';
import { DialogWatch, isDialogSnapshot, type DialogLike } from '../src/runner/dialog.js';

// Design judge-a-dialog-for-what-it-shows (#218): a judgment on a native
// dialog's snapshot fails a step whose outcome concerns the page behind it.

const fakeModel = { provider: 'test', modelId: 'test-model' } as unknown as LanguageModel;

const CONFIRM =
  '- alertdialog "Remove Mechanical Keyboard from the cart?" [native confirm]:\n' +
  '  - text: The page behind this dialog cannot be seen until the dialog is answered.\n' +
  '  - button "OK"\n' +
  '  - button "Cancel"';
const PAGE = 'url: http://app.test/cart\n- main:\n  - listitem: Mechanical Keyboard';

/** The snapshot `DialogWatch.lines()` writes for a dialog of this kind and message. */
async function linesOf(type: string, message: string): Promise<string> {
  const dialog: DialogLike = {
    type: () => type,
    message: () => message,
    defaultValue: () => '',
    accept: async () => undefined,
    dismiss: async () => undefined,
  } as unknown as DialogLike;
  const watch = new DialogWatch(new Set(['http://app.test']), undefined, 50);
  watch.noteSource({ url: 'http://app.test/', message, type });
  await watch.receive(dialog);
  return watch.lines()!;
}

describe('isDialogSnapshot (design D2)', () => {
  it('recognises every kind of dialog as the watch writes it, a quote in the message included', async () => {
    for (const type of ['alert', 'confirm', 'prompt', 'beforeunload']) {
      expect(isDialogSnapshot(await linesOf(type, 'Delete "Atlas"? \\ it cannot be undone')), type).toBe(true);
    }
  });

  it('still recognises a dialog whose message the mask rewrote', async () => {
    // A secret ending in a backslash leaves the closing quote escaped; one equal
    // to a kind word replaces the kind with its label (second review).
    const { SecretsMask } = await import('../src/runner/env.js');
    const lines = await linesOf('confirm', 'Send token abc\\?');
    for (const secret of ['abc\\', 'confirm']) {
      const mask = new SecretsMask();
      mask.add(secret, 'S');
      const masked = mask.mask(lines);
      expect(masked).toContain('[redacted S]');
      expect(isDialogSnapshot(masked), secret).toBe(true);
    }
  });

  it('does not take a page for a dialog, even one whose element is named like the line', () => {
    expect(isDialogSnapshot(PAGE)).toBe(false);
    expect(isDialogSnapshot('- alertdialog "Remove it?":\n  - button "OK"')).toBe(false);
    expect(isDialogSnapshot('- alertdialog "Remove it?\\" [native confirm]:"\n  - button "OK"')).toBe(false);
    expect(isDialogSnapshot('- heading "- alertdialog \\"x\\" [native confirm]:" [level=1]')).toBe(false);
    expect(isDialogSnapshot(`url: http://app.test/\n${CONFIRM}`)).toBe(false);
  });
});

/** A brain whose LLM judge answers `object`, recording each call's schema and prompt. */
function judging(object: unknown, firstJudge?: FirstJudge) {
  const calls: { schema: unknown; prompt: string }[] = [];
  const generate: GenerateObjectFn = async (options) => {
    calls.push({ schema: options.schema, prompt: (options as { prompt: string }).prompt });
    return { object, usage: { totalTokens: 1 } };
  };
  return { brain: createBrain(fakeModel, generate, new RunBudget(), firstJudge), calls };
}

describe('judge() on a native dialog (design D1)', () => {
  it('fails a pass whose outcome concerns the page, with the fixed reason', async () => {
    const t = judging({ outcome: 'the keyboard is in the cart', seen: 'page', reason: 'the dialog names it', pass: true });
    const judgment = await t.brain.judge('verify the Mechanical Keyboard is still in the cart', 'it is', CONFIRM);
    expect(judgment.pass).toBe(false);
    expect(judgment.reason.startsWith(BEHIND_THE_DIALOG)).toBe(true);
    expect(judgment.reason).toContain('the dialog names it');
    expect(t.calls[0]!.schema).toBe(assertDialogJudgmentSchema);
    expect(t.calls[0]!.prompt).toContain('This snapshot is a native browser dialog');
  });

  it("keeps the model's verdict when the outcome is the dialog's own", async () => {
    const yes = judging({ outcome: 'the app asks', seen: 'dialog', reason: 'it asks', pass: true });
    expect(await yes.brain.judge('verify the app asks before removing it', 'it asks', CONFIRM)).toMatchObject({ pass: true, reason: 'it asks' });
    const no = judging({ outcome: 'the app asks', seen: 'dialog', reason: 'a different question', pass: false });
    expect(await no.brain.judge('verify the app asks before removing it', 'it asks', CONFIRM)).toMatchObject({ pass: false, reason: 'a different question' });
  });

  it('still applies the label check after it', async () => {
    const dialog = CONFIRM.replace('Remove Mechanical Keyboard from the cart?', 'Send [redacted OTHER_CODE]?');
    const t = judging({ outcome: 'the app asks for the code', seen: 'dialog', reason: 'it asks', pass: true });
    const judgment = await t.brain.judge('verify the app asks to send {{env.PROMO_CODE}}', 'it asks', dialog);
    expect(judgment.pass).toBe(false);
  });

  it('rejects an answer without `seen` as malformed, as any judgment missing a field', async () => {
    const t = judging({ outcome: 'o', reason: 'r', pass: true });
    await expect(t.brain.judge('s', 'c', CONFIRM)).rejects.toThrow(/invalid assert judgment/);
  });

  it('never asks the first judge about a dialog', async () => {
    let asked = 0;
    const firstJudge: FirstJudge = {
      model: 'liquid/d1-ultra',
      threshold: 0.7,
      decide: async () => {
        asked++;
        return { p: 0.99 };
      },
      record: () => undefined,
    };
    const t = judging({ outcome: 'o', seen: 'page', reason: 'r', pass: true }, firstJudge);
    expect((await t.brain.judge('verify the keyboard is in the cart', 'it is', CONFIRM)).pass).toBe(false);
    expect(asked).toBe(0);
    expect(t.calls).toHaveLength(1);
  });
});

describe('judge() on an ordinary page (design D1)', () => {
  it('asks exactly what it asked before: the same schema and the same prompt', async () => {
    const t = judging({ outcome: 'o', reason: 'r', pass: true });
    const history = [{ action: 'click button "Save"', result: 'ok' }];
    await t.brain.judge('verify the note is listed', 'it is', PAGE, history);
    expect(t.calls[0]!.schema).toBe(assertJudgmentSchema);
    expect(t.calls[0]!.prompt).toBe(assertUserPrompt('verify the note is listed', 'it is', PAGE, history));
    expect(t.calls[0]!.prompt).not.toContain('native browser dialog');
  });
});

describe('behindTheDialog', () => {
  it('can turn a pass into a failure and never a failure into a pass', () => {
    const cases: AssertJudgment[] = [
      { seen: 'page', pass: true, reason: 'r' },
      { seen: 'page', pass: false, reason: 'r' },
      { seen: 'dialog', pass: true, reason: 'r' },
      { seen: 'dialog', pass: false, reason: 'r' },
      { pass: true, reason: 'r' },
    ];
    for (const judgment of cases) {
      const after = behindTheDialog(judgment);
      if (!judgment.pass) expect(after.pass).toBe(false);
      expect(after.pass).toBe(judgment.pass && judgment.seen !== 'page');
    }
  });
});
