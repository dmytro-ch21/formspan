import { useVerticalBarEdgeIOS } from 'expo-status-bar';

/**
 * Where Back lives on a screen that draws its own header (N586, #1280).
 *
 * iPhone Duo's outer display (and the inner one held sideways) moves bars into
 * a vertical strip beside the camera. iOS puts a NATIVE header's Back button
 * there by itself; a button we draw ourselves stays at the top left, which is
 * not where any other app has it. So in that layout the screen asks for the
 * native header — untitled and transparent, so the only thing it contributes is
 * Back in the strip — and draws no button of its own.
 *
 * Everywhere else `edge` is null and nothing changes.
 */
export function useRailBack(title: string) {
  const inRail = useVerticalBarEdgeIOS() != null;
  return {
    inRail,
    screenOptions: inRail
      ? {
          title,
          headerTitle: '',
          headerShown: true,
          headerTransparent: true,
          // The root Stack paints every header `vola.bg`, and iOS extends that
          // paint up over the top of the screen: it covered the upper half of
          // the bell in our own header. An empty bar must paint nothing.
          headerStyle: { backgroundColor: 'transparent' },
          scrollEdgeEffects: { top: 'hidden' as const },
        }
      : { title, headerShown: false },
  };
}
