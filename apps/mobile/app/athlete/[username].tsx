import { useAuth } from '@clerk/clerk-expo';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/Avatar';
import { Belt, describeBelt, type Belt as BeltColor } from '@/components/Belt';
import { Text } from '@/components/Themed';
import { Button } from '@/components/ui/Button';
import { vola } from '@/constants/Colors';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import {
  ACCOMPLISHMENT_KINDS,
  labelForAccomplishment,
  type AccomplishmentKind,
} from '@/lib/accomplishments';
import { ApiError, isNotFound } from '@/lib/apiError';
import { sendFriendRequest } from '@/lib/friends';
import { PressableScale } from '@/components/ui/PressableScale';
import {
  fetchProfilePage,
  pageDate,
  type PageRecord,
  type ItemKind,
  type ProfilePage,
} from '@/lib/profilePage';
import { assistedNote, formatRecord, RECORD_LABEL, type PersonalRecord } from '@/lib/records';
import { formatVolume, formatWeight, type UnitSystem } from '@/lib/units';
import { useAuthToken } from '@/lib/useAuthToken';
import { useUnits } from '@/lib/useUnits';

const BELTS: readonly string[] = ['white', 'blue', 'purple', 'brown', 'black'];
const SPORTS: Record<string, string> = {
  strength: 'Strength',
  bjj: 'BJJ',
  running: 'Run',
};

/** One athlete's page: what their switches and friendship let you see. */
export default function AthleteScreen() {
  const { userId } = useAuth();
  // Remounted on an account switch, so nothing one viewer saw survives it.
  return <Athlete key={userId ?? ''} />;
}

function Athlete() {
  const { username } = useLocalSearchParams<{ username: string }>();
  const getToken = useAuthToken();
  const router = useRouter();
  const { units, unitsReady } = useUnits();
  // Kept with the handle it answers for, so another athlete's page is never
  // shown under this one's name.
  const [state, setState] = useState<{
    for: string;
    page?: ProfilePage;
    error?: string;
  } | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const page = await fetchProfilePage(getToken, username, signal);
        setState({ for: username, page });
      } catch (err) {
        if (signal?.aborted) return;
        const gone = isNotFound(err);
        setState((was) =>
          // A failed refresh keeps the page already on screen; a page that no
          // longer exists does not stay.
          !gone && was?.for === username && was.page
            ? was
            : {
                for: username,
                error: gone
                  ? 'There is no athlete with that name.'
                  : 'Couldn’t load this page. Check your connection.',
              },
        );
      }
    },
    [getToken, username],
  );

  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      void load(controller.signal);
      return () => controller.abort();
    }, [load]),
  );

  const current = state?.for === username ? state : null;
  const page = current?.page;

  const addFriend = async (to: string) => {
    setSending(true);
    setAskError(null);
    try {
      await sendFriendRequest(getToken, to);
      setAsked(to);
    } catch (err) {
      // 409: already asked, already friends, or no username of your own yet.
      if (err instanceof ApiError && err.status === 409) router.push('/friends');
      else setAskError('Couldn’t send the request. Check your connection.');
    } finally {
      setSending(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} testID="athlete-screen">
      <Stack.Screen options={{ title: `@${username}` }} />
      {!current && <ActivityIndicator />}
      {current?.error && (
        <>
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            {current.error}
          </Text>
          <Button
            label="Try again"
            variant="secondary"
            onPress={() => {
              setState(null);
              void load();
            }}
          />
        </>
      )}
      {page && unitsReady && (
        <>
          <View style={styles.head}>
            <Avatar url={page.avatar_url} handle={page.username} size={72} />
            <Text style={styles.name} accessibilityRole="header">
              {page.display_name || `@${page.username}`}
            </Text>
            {page.belt && BELTS.includes(page.belt.belt) && (
              <View style={styles.belt}>
                <Belt
                  belt={page.belt.belt as BeltColor}
                  stripes={page.belt.stripes}
                  degree={page.belt.degree}
                  width={160}
                />
                <Text style={styles.muted}>
                  {describeBelt(page.belt.belt as BeltColor, page.belt.stripes, page.belt.degree)}
                </Text>
              </View>
            )}
          </View>

          {page.relation === 'self' && (
            <View style={styles.card}>
              <Text style={styles.muted}>
                A preview. Friends see this once your switches are saved.
              </Text>
              <Button
                label="Choose what to show"
                variant="secondary"
                onPress={() => router.push('/profile/sharing')}
                testID="athlete-choose"
              />
            </View>
          )}
          {page.relation === 'none' && (
            <View style={styles.card}>
              <Text style={styles.muted}>
                {asked === page.username
                  ? 'Request sent.'
                  : 'Only friends see more than a name here.'}
              </Text>
              {askError && <Text style={styles.muted}>{askError}</Text>}
              {asked !== page.username && (
                <Button
                  label={sending ? 'Sending…' : 'Add friend'}
                  disabled={sending}
                  onPress={() => void addFriend(page.username)}
                  testID="athlete-add"
                />
              )}
            </View>
          )}
          {page.relation === 'friend' && !hasSections(page) && (
            <Text style={styles.muted}>Nothing shared yet.</Text>
          )}

          <Sections page={page} units={units} />
        </>
      )}
    </ScrollView>
  );
}

function hasSections(p: ProfilePage): boolean {
  return Boolean(
    p.belt || p.weight || p.badges || p.records || p.training || p.programs || p.recipes,
  );
}

function Section({
  title,
  empty,
  children,
}: {
  title: string;
  empty: boolean;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.section}>
      <Text style={styles.eyebrow} accessibilityRole="header">
        {title}
      </Text>
      {empty ? <Text style={styles.muted}>Nothing yet.</Text> : children}
    </View>
  );
}

function Line({
  title,
  detail,
  value,
  onPress,
}: {
  title: string;
  detail: string;
  value?: string;
  onPress?: () => void;
}) {
  const body = (
    <>
      <View style={styles.lineBody}>
        <Text style={styles.lineTitle}>{title}</Text>
        <Text style={styles.muted}>{detail}</Text>
      </View>
      {value ? <Text style={styles.value}>{value}</Text> : null}
    </>
  );
  if (!onPress) {
    return (
      <View style={styles.line} accessible>
        {body}
      </View>
    );
  }
  return (
    <PressableScale
      style={styles.line}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${detail}`}
    >
      {body}
    </PressableScale>
  );
}

function recordDetail(r: PageRecord, u: UnitSystem): string {
  // A set that had help never reads as a solo one.
  const help = assistedNote(r as unknown as PersonalRecord);
  const set = r.reps && r.weight_kg ? ` · ${r.reps} × ${formatWeight(r.weight_kg, u)}` : '';
  return `${RECORD_LABEL[r.kind]}${set}${help} · ${pageDate(r.achieved_on)}`;
}

function Sections({ page, units }: { page: ProfilePage; units: UnitSystem }) {
  const router = useRouter();
  const open = (kind: ItemKind, id: string) =>
    router.push({
      pathname: '/profile-item',
      params: { username: page.username, kind, id, mine: page.relation === 'self' ? '1' : '' },
    });
  const badges = page.badges?.filter((b) =>
    (ACCOMPLISHMENT_KINDS as readonly string[]).includes(b.kind),
  );
  return (
    <>
      {page.weight && (
        <Section title="Body weight" empty={false}>
          <Line
            title={formatWeight(page.weight.weight_kg, units)}
            detail={`Weighed ${pageDate(page.weight.measured_on)}`}
          />
        </Section>
      )}
      {page.records && (
        <Section title="Records" empty={page.records.length === 0}>
          {page.records.map((e) =>
            e.records
              .filter((r) => r.kind in RECORD_LABEL)
              .slice(0, 1)
              .map((r) => (
                <Line
                  key={e.exercise_id}
                  title={e.exercise_name}
                  detail={recordDetail(r, units)}
                  value={formatRecord(r as unknown as PersonalRecord, units)}
                />
              )),
          )}
        </Section>
      )}
      {page.training && (
        <Section title="Recent training" empty={page.training.length === 0}>
          {page.training.map((t, i) => (
            <Line
              key={`${t.ended_at}-${i}`}
              title={t.name || SPORTS[t.sport] || 'Training'}
              detail={`${SPORTS[t.sport] ?? 'Training'} · ${new Date(t.ended_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`}
              value={t.tonnage_kg > 0 ? formatVolume(t.tonnage_kg, units) : undefined}
            />
          ))}
        </Section>
      )}
      {page.programs && (
        <Section title="Programs" empty={page.programs.length === 0}>
          {page.programs.map((w) => (
            <Line
              key={w.id}
              title={w.name}
              detail={`${SPORTS[w.sport] ?? 'Training'} · ${w.exercises} ${w.exercises === 1 ? 'exercise' : 'exercises'}`}
              onPress={() => open('program', w.id)}
            />
          ))}
        </Section>
      )}
      {page.recipes && (
        <Section title="Recipes" empty={page.recipes.length === 0}>
          {page.recipes.map((r) => (
            <Line
              key={r.id}
              title={r.name}
              detail={`${Math.round(r.kcal)} kcal · ${Math.round(r.protein_g)} g protein per serving`}
              onPress={() => open('recipe', r.id)}
            />
          ))}
        </Section>
      )}
      {badges && (
        <Section title="Badges" empty={badges.length === 0}>
          {badges.map((b) => (
            <Line
              key={b.kind}
              title={labelForAccomplishment(b.kind as AccomplishmentKind)}
              // Their own account is never shown as though somebody checked it.
              detail={[
                b.achieved_on ? pageDate(b.achieved_on) : 'No date',
                b.basis === 'reported' ? 'Self-reported' : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ))}
        </Section>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: Spacing.xxl },
  head: { alignItems: 'center', gap: Spacing.sm },
  name: { ...Typography.title, color: vola.text, textAlign: 'center' },
  belt: { alignItems: 'center', gap: Spacing.xs },
  card: {
    backgroundColor: vola.surface,
    borderRadius: Radius.card,
    padding: Spacing.lg,
    gap: Spacing.sm,
  },
  section: { gap: Spacing.sm },
  eyebrow: {
    ...Typography.eyebrow,
    color: vola.textMuted,
    textTransform: 'uppercase',
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: vola.surface,
    borderRadius: Radius.md,
    padding: Spacing.md,
  },
  lineBody: { flex: 1, gap: Spacing.xxs },
  lineTitle: { ...Typography.emphasis, color: vola.text },
  value: { ...Typography.emphasis, color: vola.text },
  muted: { ...Typography.meta, color: vola.textMuted },
});
