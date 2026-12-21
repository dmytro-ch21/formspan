/**
 * The grep-backed guard N584's fourth acceptance criterion asks for by name:
 * nothing anchors to a horizontal screen edge without reading the safe-area
 * inset on that side, and a new file cannot regress it silently.
 *
 * **Why this is a FILE-level check and says so out loud.** It cannot prove a
 * particular element applies the inset — only that the file which would need to
 * is either inset-aware or has been looked at and recorded. Scanning every
 * `position: 'absolute'` was considered and rejected as too noisy to stay
 * honest: a guard that cries wolf is one somebody deletes.
 *
 * What it does hold is the three places the inset actually comes from, plus a
 * default-deny list for the one container type that escapes all of them.
 */
import fs from 'node:fs';
import path from 'node:path';

const MOBILE = path.resolve(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(MOBILE, p), 'utf8');

/** Every file under `app/` and `components/`, which is the whole surface. */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(MOBILE, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== '__tests__') walk(rel);
      } else if (/\.tsx?$/.test(e.name)) {
        out.push(rel);
      }
    }
  };
  walk('app');
  walk('components');
  return out.sort();
}

/**
 * A `<Modal>` is presented at WINDOW level, so it inherits neither the root
 * Stack's `contentStyle` padding nor the tab content's — it is the one
 * container type that escapes every container-level answer.
 *
 * Each entry is a file that renders one and does not read a horizontal inset.
 * **These are recorded as OWED, not as fine** — N586 (#1280) is the ticket that
 * works through them with a foldable in hand. A file not on this list must read
 * an inset, so a NEW sheet fails this test by default rather than shipping
 * unexamined.
 */
const MODAL_FILES_WITHOUT_HORIZONTAL_INSETS: Record<string, string> = {
  'app/(tabs)/food.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'app/(tabs)/workouts.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'app/bjj/session/[id].tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'app/library.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'app/workout/[id].tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/EndTimeCorrection.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/SessionCelebration.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/SessionShare.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/ShareToFriend.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/TrainingCalendar.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/WeekPlanner.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/food/AmountSheet.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/food/EntryMenuSheet.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/ui/InfoSheet.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/ui/PickSessionSheet.tsx': 'N586 — unreviewed on a reserved-edge canvas',
  'components/ui/PlanTimeSheet.tsx': 'N586 — unreviewed on a reserved-edge canvas',
};

/**
 * Screens whose own `contentStyle` replaces the root navigator's, and so opt
 * out of its horizontal padding. react-navigation merges `screenOptions` with a
 * screen's `options` by KEY (`useDescriptors`' shallow `Object.assign`), so an
 * override drops the padding entirely rather than extending it.
 */
const CONTENT_STYLE_OVERRIDES: Record<string, string> = {
  '(tabs)': 'the tab BAR insets itself (UITabBarController); the tab CONTENT is padded in app/(tabs)/_layout.tsx instead',
};

/** A file is inset-aware if it reads either side, or the canvas hook. */
const readsHorizontalInset = (src: string) =>
  /insets\.(left|right)/.test(src) || /useLayoutCanvas/.test(src) || /canvas\.gutter/.test(src);

/** `<Modal` as JSX, not the several prose mentions of the tag in doc comments. */
function modalJsxLines(src: string): string[] {
  return src.split('\n').filter((line) => {
    if (!line.includes('<Modal')) return false;
    const t = line.trimStart();
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) return false;
    // A mention inside a code span is prose too — `…` quoting on the same line.
    return !/`[^`]*<Modal/.test(line);
  });
}

describe('horizontal safe-area insets', () => {
  it('the root Stack pads every pushed screen by BOTH horizontal insets', () => {
    const src = read('app/_layout.tsx');
    expect(src).toMatch(/paddingLeft:\s*canvas\.insets\.left/);
    expect(src).toMatch(/paddingRight:\s*canvas\.insets\.right/);
  });

  it("each tab's CONTENT is padded by both insets, since NativeTabs supplies neither", () => {
    const src = read('app/(tabs)/_layout.tsx');
    expect(src).toMatch(/contentStyle=\{\{\s*paddingLeft:\s*canvas\.insets\.left/);
    expect(src).toMatch(/paddingRight:\s*canvas\.insets\.right\s*\}\}/);
  });

  it('every per-screen contentStyle override is recorded with a reason', () => {
    const src = read('app/_layout.tsx');
    // Each `<Stack.Screen name="X" …>` whose options object sets contentStyle.
    const overrides = [...src.matchAll(/name="([^"]+)"[\s\S]{0,600}?contentStyle:/g)].map((m) => m[1]);
    for (const name of new Set(overrides)) {
      expect(CONTENT_STYLE_OVERRIDES[name]).toBeDefined();
    }
  });

  it('every <Modal> declares supportedOrientations', () => {
    const offenders: string[] = [];
    for (const f of sourceFiles()) {
      for (const line of modalJsxLines(read(f))) {
        if (!line.includes('supportedOrientations')) offenders.push(`${f}: ${line.trim()}`);
      }
    }
    // An unset prop is mask 0, which RN 0.86.3 resolves to portrait-ONLY on a
    // phone — so without this a sheet presents rotated against a landscape
    // screen. See lib/modalOrientations.ts for the quoted native source.
    expect(offenders).toEqual([]);
  });

  it('every file rendering a <Modal> is inset-aware or recorded as owed', () => {
    const unlisted: string[] = [];
    for (const f of sourceFiles()) {
      const src = read(f);
      if (modalJsxLines(src).length === 0) continue;
      if (readsHorizontalInset(src)) continue;
      if (MODAL_FILES_WITHOUT_HORIZONTAL_INSETS[f]) continue;
      unlisted.push(f);
    }
    expect(unlisted).toEqual([]);
  });

  it('the owed list carries no file that has since been fixed or deleted', () => {
    const stale: string[] = [];
    for (const f of Object.keys(MODAL_FILES_WITHOUT_HORIZONTAL_INSETS)) {
      if (!fs.existsSync(path.join(MOBILE, f))) {
        stale.push(`${f} (gone)`);
        continue;
      }
      const src = read(f);
      if (modalJsxLines(src).length === 0) stale.push(`${f} (no longer renders a Modal)`);
      else if (readsHorizontalInset(src)) stale.push(`${f} (now reads an inset — remove it from the list)`);
    }
    // Without this the list rots into a permanent exemption nobody revisits,
    // which is the failure mode of every allowlist.
    expect(stale).toEqual([]);
  });
});
