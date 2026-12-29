/**
 * N586 (#1280) — on iPhone Duo's side bar, a screen with its own header hands
 * Back to the system; everywhere else it keeps drawing it.
 */
import * as fs from 'fs';
import * as path from 'path';

import { renderHook } from '@testing-library/react-native';
import { useVerticalBarEdgeIOS } from 'expo-status-bar';

import { useRailBack } from '@/lib/useRailBack';

jest.mock('expo-status-bar', () => ({ useVerticalBarEdgeIOS: jest.fn() }));
const mockCanGoBack = jest.fn(() => true);
jest.mock('expo-router', () => ({ useRouter: () => ({ canGoBack: mockCanGoBack }) }));

const edge = useVerticalBarEdgeIOS as jest.Mock;

describe('useRailBack', () => {
  it('keeps our own header and Back when there is no side bar', async () => {
    edge.mockReturnValue(null);
    const { result } = await renderHook(() => useRailBack('Phase'));
    expect(result.current.inRail).toBe(false);
    expect(result.current.screenOptions).toEqual({ title: 'Phase', headerShown: false });
  });

  it('keeps our own Back when there is nothing to go back to', async () => {
    edge.mockReturnValue('trailing');
    mockCanGoBack.mockReturnValueOnce(false);
    const { result } = await renderHook(() => useRailBack('Phase'));
    expect(result.current.inRail).toBe(false);
  });

  it('asks for an empty native header when bars sit at the side', async () => {
    edge.mockReturnValue('right');
    const { result } = await renderHook(() => useRailBack('Phase'));
    expect(result.current.inRail).toBe(true);
    expect(result.current.screenOptions).toMatchObject({
      title: 'Phase',
      headerTitle: '',
      headerShown: true,
      headerTransparent: true,
      // Opaque, it painted over the top half of the bell in our own header.
      headerStyle: { backgroundColor: 'transparent' },
    });
  });
});

/**
 * A screen that draws its own navigation Back and does not use the hook leaves
 * it at the top left on a Duo — the reported defect, and invisible on every
 * other phone.
 */
describe('every hand-drawn screen Back follows the side bar', () => {
  const app = path.join(__dirname, '../../app');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      return e.isDirectory() ? walk(full) : full.endsWith('.tsx') ? [full] : [];
    });
  const withBack = walk(app).filter((f) =>
    /accessibilityLabel="Back"/.test(fs.readFileSync(f, 'utf8'))
  );

  it('finds the screens it is meant to check', () => {
    expect(withBack.map((f) => path.relative(app, f)).sort()).toEqual([
      'curriculum/[id].tsx',
      'day.tsx',
      'goals.tsx',
      'library.tsx',
      'phase/index.tsx',
    ]);
  });

  it.each(withBack.map((f) => [path.relative(app, f), f]))('%s uses useRailBack', (_, file) => {
    const src = fs.readFileSync(file, 'utf8');
    expect(src).toContain('useRailBack(');
    expect(src).toContain('options={railBack.screenOptions}');
    expect(src).toContain('railBack.inRail ?');
    // Every drawn Back is gated, not just one of them: curriculum has three.
    const drawn = src.match(/<BackButton |accessibilityLabel="Back"/g) ?? [];
    const gated = src.match(/railBack\.inRail \?/g) ?? [];
    const definitions = src.includes('function BackButton(') ? 1 : 0;
    expect(gated).toHaveLength(drawn.length - definitions);
    // No header option left behind that hides the native bar outright.
    expect(src).not.toMatch(/<Stack\.Screen options=\{\{[^}]*headerShown: false/);
  });
});
