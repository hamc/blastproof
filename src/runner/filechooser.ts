/**
 * The page's file choosers, held for the whole test (design
 * upload-a-file-the-test-declares, D1, D5).
 *
 * A file control reads as a plain button in the snapshot, and a click on it
 * opens the browser's chooser, which Chromium drops when nothing listens: the
 * click reported `ok` and nothing changed. Held here, a chooser an `upload`
 * waits for is that upload's, and any other is left with no file and noted,
 * so the action that opened it can say so.
 */

/** The part of Playwright's `FileChooser` an upload uses. */
export interface FileChooserLike {
  setFiles(files: string): Promise<void>;
}

interface ChooserPage {
  on(event: 'filechooser', listener: (chooser: FileChooserLike) => void): unknown;
  off(event: 'filechooser', listener: (chooser: FileChooserLike) => void): unknown;
}

/** A wait for the next chooser, started before the action that opens it. */
export interface ChooserWait {
  /** The chooser, or `undefined` when none opened in time. */
  chooser: Promise<FileChooserLike | undefined>;
  /** Starts the bound, once the click that may open the chooser has returned. */
  start(timeoutMs: number): void;
  cancel(): void;
}

export class FileChooserWatch {
  private waiting: ((chooser: FileChooserLike | undefined) => void) | undefined;
  private unrequested = false;
  private readonly closers: (() => void)[] = [];

  /** A chooser the page opened. */
  receive(chooser: FileChooserLike): void {
    const waiting = this.waiting;
    if (waiting === undefined) {
      // Left with no file (D5): nothing asked for it.
      this.unrequested = true;
      return;
    }
    this.waiting = undefined;
    waiting(chooser);
  }

  /**
   * Waits for the next chooser. Registered before the click, since a handler
   * that calls `input.click()` in a later task opens the chooser after
   * `click()` has returned (measured, design Context), and bounded from when
   * the click returns, by {@link ChooserWait.start}: the click's own wait for
   * its element must not spend the chooser's time (review).
   */
  expect(): ChooserWait {
    this.waiting?.(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: (value: FileChooserLike | undefined) => void = () => {};
    const chooser = new Promise<FileChooserLike | undefined>((resolve) => {
      settle = (value) => {
        clearTimeout(timer);
        if (this.waiting === settle) this.waiting = undefined;
        resolve(value);
      };
      this.waiting = settle;
    });
    return {
      chooser,
      start: (timeoutMs) => {
        if (this.waiting === settle) timer = setTimeout(() => settle(undefined), timeoutMs);
      },
      cancel: () => settle(undefined),
    };
  }

  /** Whether a chooser nobody asked for opened since the last call, and forgets it. */
  takeUnrequested(): boolean {
    const opened = this.unrequested;
    this.unrequested = false;
    return opened;
  }

  onClose(closer: () => void): void {
    this.closers.push(closer);
  }

  close(): void {
    this.waiting?.(undefined);
    for (const closer of this.closers.splice(0)) closer();
  }
}

/**
 * Starts holding the file choosers of `page`. A page double with no `on` gets
 * a watch that never sees one; a real Playwright page always has one. Holding
 * them also keeps a headed browser from showing the system's dialog (D5).
 */
export function watchFileChoosers(page: unknown): FileChooserWatch {
  const watch = new FileChooserWatch();
  const target = page as Partial<ChooserPage>;
  if (typeof target.on !== 'function' || typeof target.off !== 'function') return watch;
  const listener = (chooser: FileChooserLike): void => watch.receive(chooser);
  target.on('filechooser', listener);
  watch.onClose(() => void target.off!('filechooser', listener));
  return watch;
}
