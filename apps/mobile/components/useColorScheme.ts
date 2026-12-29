import { useColorScheme as useColorSchemeCore } from 'react-native';

/**
 * The colour scheme, never null — callers index `Colors` with it.
 *
 * N585 (SDK 58 / React Native 0.88): this used to read
 * `coreScheme === 'unspecified' ? 'light' : coreScheme`. RN 0.88's generated
 * types dropped `'unspecified'` from `ColorSchemeName` — it is now
 * `'light' | 'dark'`, and NULL is how "no preference" arrives — so that
 * comparison had no overlap and tsc rejected it, while the null it was
 * actually meant to catch flowed straight through to `Colors[theme]`.
 * `?? 'light'` is the same intent against the type that exists.
 */
export const useColorScheme = (): 'light' | 'dark' => {
  const coreScheme = useColorSchemeCore();
  return coreScheme ?? 'light';
};
