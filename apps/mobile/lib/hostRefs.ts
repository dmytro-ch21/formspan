import type { ComponentRef } from 'react';
import type { View } from 'react-native';

/**
 * The thing a `<View>` ref actually points at.
 *
 * **Why this alias exists (N585, SDK 58 / React Native 0.88).** RN 0.88 made
 * its GENERATED types authoritative (`types_generated/`, derived from Flow,
 * replacing the hand-written `types_DEPRECATED/`). Under them `View` is a
 * FUNCTION component — `(props: Omit<ViewProps,'ref'> & { ref?: Ref<...> }) =>
 * ReactNode` — so writing `View` where an instance was meant now names the
 * component itself. Seven files did exactly that (`useRef<RNView>`,
 * `Ref<RNView>`, `RNView | null`), and every one failed with a variant of
 * "Property 'measureInWindow' does not exist on type '(props: ...) => ReactNode'".
 *
 * `ComponentRef<typeof View>` resolves to RN 0.88's `ReactNativeElement`
 * (measured against the installed types, not inferred). It is deliberately
 * written as `ComponentRef` rather than importing `ReactNativeElement`
 * directly: the indirection is what makes this survive the next rename, and it
 * reads the same against a class component or a function one.
 *
 * **Only `View` gets an alias, on purpose.** It is the one needed in more than
 * one file. `ScrollView` and `TextInput` refs appear in a single file each and
 * are spelled `ComponentRef<typeof ScrollView>` / `ComponentRef<typeof
 * TextInput>` inline there — that is the same fix, not a different convention,
 * and an alias per component would cost an import for no reader benefit.
 */
export type ViewInstance = ComponentRef<typeof View>;
