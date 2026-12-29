import type { ModalProps } from 'react-native';

/**
 * The orientations a React Native `<Modal>` may present in.
 *
 * **Every `<Modal>` in this app must pass this, and the reason is a default
 * that is invisible until the app is allowed to rotate.** Read from the
 * installed RN 0.86.3 rather than assumed —
 * `React/Fabric/Mounting/ComponentViews/Modal/RCTModalHostViewComponentView.mm`,
 * end of `supportedOrientationsMask`:
 *
 * ```
 * if (supportedOrientations == 0) {
 *   if ([[UIDevice currentDevice] userInterfaceIdiom] == UIUserInterfaceIdiomPad) {
 *     return UIInterfaceOrientationMaskAll;
 *   } else {
 *     return UIInterfaceOrientationMaskPortrait;
 *   }
 * }
 * ```
 *
 * An unset `supportedOrientations` prop is mask 0, so on a *phone* UIKit is
 * told the modal supports portrait and nothing else. While `app.config.js`
 * locked the app to portrait that was unobservable; N584 removed the lock, so
 * without this every sheet, picker and menu would present portrait-only on a
 * landscape iPhone — rotated against the screen behind it. iPad was always
 * fine, which is exactly why a simulator check on a tablet would have missed
 * it.
 *
 * `supportedOrientations` is an iOS-only prop; passing it on Android is inert.
 *
 * It is a module constant rather than an inline array so that the prop is
 * reference-stable across renders. It is NOT `as const`: RN's `ModalProps`
 * declares `supportedOrientations` as a mutable array, so a readonly tuple
 * is rejected at every one of the 18 call sites. `lib/__tests__/modalOrientations.test.ts`
 * holds that every `<Modal` in the tree passes it.
 */
export const MODAL_ORIENTATIONS: NonNullable<ModalProps['supportedOrientations']> = [
  'portrait',
  'landscape',
];
