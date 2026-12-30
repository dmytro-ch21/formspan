import { getDb } from './db';

/**
 * Small per-user key/value store for UI preferences.
 *
 * Scoped by user for the same reason the activity outbox is: a shared device
 * must not hand one account's settings — or its filters — to whoever signs
 * in next.
 */
export async function readPref(userID: string, key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM prefs WHERE user_id = ? AND key = ?`,
    userID,
    key,
  );
  return row?.value ?? null;
}

/**
 * Write a preference.
 *
 * `owed` marks it as holding a value the account has not heard yet — the
 * device is ahead of the server. Preserved rather than defaulted on update:
 * a plain local write (adopting the server's own value, say) must not clear a
 * debt that is still outstanding, and must not invent one either.
 */
export async function writePref(
  userID: string,
  key: string,
  value: string,
  opts: { owed?: boolean } = {},
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO prefs (user_id, key, value, dirty) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, key) DO UPDATE SET
       value = excluded.value,
       -- max(), not excluded.dirty. A write that says nothing about the debt
       -- must leave it standing: clearing it here would silently drop a
       -- preference the athlete changed offline, which is the exact failure
       -- the OWED companion keys were introduced to prevent.
       dirty = max(prefs.dirty, excluded.dirty)`,
    userID,
    key,
    value,
    opts.owed ? 1 : 0,
  );
}

/** Preferences this device holds that the account has not been told about. */
export async function owedPrefs(userID: string): Promise<{ key: string; value: string }[]> {
  const db = await getDb();
  return db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM prefs WHERE user_id = ? AND dirty = 1`,
    userID,
  );
}

/**
 * The account now holds this value; the debt is settled.
 *
 * Takes the value that was pushed and clears the flag ONLY if the row still
 * says the same thing. Otherwise a change made while the push was in flight
 * would be marked as sent and never go out — the same compare-and-swap the
 * session and workout outboxes use, for the same reason.
 */
export async function clearPrefOwed(userID: string, key: string, pushed: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE prefs SET dirty = 0 WHERE user_id = ? AND key = ? AND value = ?`,
    userID,
    key,
    pushed,
  );
}

/** How many preferences are waiting to reach the account. */
export async function countOwedPrefs(userID: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM prefs WHERE user_id = ? AND dirty = 1`,
    userID,
  );
  return row?.n ?? 0;
}

/**
 * Keys, named in one place so a typo can't silently create a second
 * preference that nothing ever reads.
 */
export const PREF_UNIT_SYSTEM = 'unit_system';
/**
 * The display unit for FOOD quantities — 'g' | 'oz' (N90).
 *
 * A SECOND key rather than a reading of `PREF_UNIT_SYSTEM`, because kitchen
 * scales and US nutrition labels are both in grams: an imperial athlete
 * weighing chicken still wants grams. Absent means "not chosen yet", which
 * falls back to `defaultFoodUnit(unit_system)` — and that is a different state
 * from having chosen 'g', because it still follows a later switch to imperial.
 */
export const PREF_FOOD_UNIT = 'food_unit';
/**
 * `'1'` while the local unit choice hasn't reached the account.
 *
 * Persisted rather than held in component state because Settings is a screen
 * people leave immediately: a flag that dies on unmount would stop admitting
 * the change was local-only while it still was. It also gates the server-wins
 * refresh in `useUnits`, so a pending choice can't be silently reverted by the
 * next successful profile read.
 *
 * A one-key stand-in for the preference outbox that arrives with the sync
 * orchestrator — deliberately not generalised here.
 */
/**
 * @deprecated Superseded by the `dirty` column on `prefs` (schema v10).
 *
 * Kept only so an upgrading device can migrate its outstanding debt across —
 * see `adoptLegacyOwedFlags`. Do not write it.
 */
export const PREF_UNIT_SYSTEM_OWED = 'unit_system_owed';
/**
 * Whether ticking a set starts the rest countdown.
 *
 * Local rather than on the profile, for the same reason the per-exercise
 * rest durations are: the rest timer is mobile-only by the platform rule,
 * so there's no second client to keep in step.
 *
 * Defaults **off**. A countdown that starts itself is one you spend
 * attention cancelling when it guesses wrong, and it guesses wrong often —
 * you tick late, or tick a set you finished five minutes ago. Off is the
 * behaviour that never surprises; on is there for people whose ticking
 * really is the moment they rack the bar.
 */
/**
 * How many times the "add what happened in rolling" offer has been shown.
 *
 * A COUNT, not a boolean, because the offer is allowed a few appearances
 * before it stops for good. Device-local and not synced: it bounds a nudge,
 * and an athlete on a second device seeing it a few more times is a far
 * smaller cost than the sync surface for it.
 */
export const PREF_DETAIL_OFFERS = 'bjj_detail_offers';

/**
 * Technique ids the athlete has dismissed a suggestion for, as a JSON array.
 *
 * One key holding a set rather than a key per technique, because the
 * suggestion rule needs the WHOLE set to pick its next-best candidate — a
 * per-technique key would answer "is this one dismissed" and could not answer
 * "which is the best one that is not".
 *
 * Device-local, like {@link PREF_DETAIL_OFFERS} and for the same reason: it
 * bounds a nudge. Dismissing on a phone and seeing it once more on a tablet is
 * a smaller cost than the sync surface, and `writePref` only pushes what is
 * explicitly marked owed.
 */
export const PREF_DISMISSED_SUGGESTIONS = 'bjj_dismissed_suggestions';

/** `'0'` turns every suggestion off. Absent means on — the default needs no write. */
export const PREF_SUGGESTIONS = 'suggestions_enabled';

/**
 * Modules with suggestions turned off, as a JSON array of sport keys.
 *
 * An OFF list rather than an on list, so a discipline added to the registry
 * later is suggestible without a migration, and so the master switch can be
 * flipped without destroying the athlete's per-module choices.
 */
export const PREF_SUGGESTIONS_OFF = 'suggestions_off';

/**
 * `'0'` silences the timer chimes. Absent means on, so the default needs no
 * write — same shape as {@link PREF_SUGGESTIONS}.
 *
 * Device-local rather than on the profile, and deliberately so: whether your
 * phone is allowed to make a noise is a property of the phone and the room it
 * is in, not of the athlete. Muting on the gym's shared iPad should not silence
 * your own handset.
 */
export const PREF_SOUNDS = 'sounds_enabled';

/**
 * `'0'` silences the guided workout's spoken cues. Absent means on.
 *
 * A key of its own rather than riding {@link PREF_SOUNDS}, because they are
 * genuinely different questions. A chime is anonymous and survives a shared
 * room; a voice saying "set completed" out loud in a busy gym is a thing plenty
 * of people want off while still wanting to hear their rest timer. Muting sounds
 * does silence the voice too — see `Countdown`'s run handler — but not the
 * reverse.
 *
 * Device-local, same reasoning as {@link PREF_SOUNDS}: whether your phone is
 * allowed to talk is a property of the phone and the room it is in.
 */
export const PREF_VOICE = 'voice_cues';

/**
 * The athlete's daily-movement level — `sedentary` | `light` | `active`.
 *
 * A CACHE of `profile.activity_level`, not the source of truth, and one of only
 * three keys here that are ever marked owed (the others being the unit system
 * and effort tracking). The reasoning for putting it on the account rather than
 * on the device is in `lib/activityLevel.ts` and is worth reading before
 * changing anything here: it feeds a calorie target that web derives too, so a
 * device-local answer makes two surfaces compute different numbers for the same
 * athlete.
 *
 * Absent means this device has never seen a choice — which is NOT the same as
 * the athlete having chosen `light`, and the Goals screen renders the two
 * differently.
 */
export const PREF_ACTIVITY_LEVEL = 'activity_level';

export const PREF_AUTO_REST = 'auto_rest';
export const PREF_TRACK_EFFORT = 'track_effort';
/**
 * `'1'` while the local effort-tracking choice hasn't reached the account.
 *
 * Exactly the same debt `PREF_UNIT_SYSTEM_OWED` records, and added because
 * `useTrackEffort` was missing it: turning effort off with no signal pushed
 * to the server, failed, was swallowed — and then the next successful profile
 * read set it straight back on and overwrote the cache. The switch reverted
 * on its own, silently, some minutes later.
 */
export const PREF_TRACK_EFFORT_OWED = 'track_effort_owed';
/** The Library tab's sport filter. Deliberately remembered; its search box
 *  deliberately isn't — see the Library screen for the reasoning. */
export const PREF_LIBRARY_SPORT = 'library_sport';
/**
 * The Saved foods list's sort — `name` | `recent` | `used` (N532/#963).
 *
 * Remembered like {@link PREF_LIBRARY_SPORT} and for the same reason: how you
 * like a long list ordered is a standing preference, not a question you asked
 * once. Its search box is deliberately NOT remembered, same as the Library's.
 * Absent means the default (`recent`), so the common case needs no write.
 * Device-local, never `owed` — how this phone arranges a list, not a fact
 * about the athlete. `lib/savedFoodsSort.ts` owns the value set.
 */
export const PREF_SAVED_FOODS_SORT = 'saved_foods_sort';
/**
 * The last stuck-row report this device sent for this athlete, as JSON
 * `{ at, signature }` — N565/#1108, `lib/stuckRows.ts`.
 *
 * `at` is epoch milliseconds; `signature` is the domain/state/code/count
 * shape, and deliberately no ages. It is what caps the report at once a day
 * unless the counts change. Local-only, never `owed`: a fact about what THIS
 * device has already told the server, which a second device must not inherit.
 */
export const PREF_STUCK_ROWS_REPORTED = 'stuck_rows_reported';
/**
 * The Library tab's belt cap for BJJ techniques.
 *
 * Remembered like the sport filter, and deliberately NOT cleared when the
 * sport chip moves away from BJJ the way the position filter is — a belt
 * changes over years, not per visit, so "I've reached Blue" is a standing
 * fact about the athlete in the same way "I train Strength" is, not a
 * transient narrowing that would surprise them if it silently persisted.
 */
export const PREF_LIBRARY_BELT = 'library_belt';
/**
 * The shape of the last BJJ session logged, as this time's defaults.
 *
 * The single biggest lever on the three-tap budget: people train the same way
 * most weeks, so last time's answers for how long, how many rounds and gi or
 * not are almost always right, which turns four decisions into zero. Stored
 * as one JSON blob for the same reason `PREF_MODULES` is — it is read once,
 * before the first paint of the log screen, and N keyed reads would be N
 * round trips to SQLite for one form.
 *
 * Deliberately does NOT carry the note, the body note or the tags: those are
 * facts about one session, and pre-filling them would put last week's words
 * in this week's record.
 */
export const PREF_BJJ_LAST_LOG = 'bjj_last_log';

/**
 * The whole module set, JSON, under one key.
 *
 * One key rather than one per module because this is read before the first
 * paint — the tab bar is built from it — and N sequential reads is exactly the
 * delay that makes the tabs rearrange after launch.
 */
export const PREF_MODULES = 'modules';

/**
 * The chosen accent — a device preference, never synced.
 *
 * Deliberately not `owed`: the accent is how this phone looks, not a fact about
 * the athlete, and there is no server field for it. Someone signing in on a
 * second device gets the default rather than an inherited colour, which is the
 * right answer for a look-and-feel choice made on one screen.
 */
export const PREF_ACCENT = 'accent';

/**
 * Which macros Today's rings track, as a JSON array of {@link RingKey}.
 *
 * **One key holding the whole set**, not one key per ring — the same shape
 * `PREF_MODULES` and `PREF_DISMISSED_SUGGESTIONS` use, and for the reason stated
 * there: this is read before the card's first paint, and four keyed reads are
 * four SQLite round trips to answer one question.
 *
 * Device-local and never `owed`, like {@link PREF_ACCENT}. Which rings this
 * phone draws is a look-and-feel choice about a screen, not a fact about the
 * athlete, and there is no server field for it. Absent means the default (all
 * four), so the common case needs no write at all.
 */
export const PREF_MACRO_RINGS = 'macro_rings';


/**
 * Timestamp of the first successful full seed, or absent if it never ran.
 *
 * Deliberately a timestamp rather than a boolean: "when" answers questions a
 * flag cannot — whether the seed predates a schema change, and whether an
 * install that has been offline since day one has ever actually held data.
 */
export const PREF_SEEDED_AT = 'seeded_at';

/**
 * The pinned-records shortlist, as a JSON array of exercise ids.
 *
 * Held in prefs rather than a table because that is genuinely all it is — a
 * short ordered list of ids. The names, thumbnails and load types it renders
 * against come from `exercise_cache`, which the seed fills first, so the
 * Records screen has everything it needs offline without a second store to
 * keep reconciled.
 */
export const PREF_PINNED_RECORDS = 'pinned_records';

/**
 * When the calorie targets were last successfully read from the server.
 *
 * The one thing the target cache cannot infer from its own rows: an athlete
 * with NO target and an athlete this device has never managed to ask about
 * both have zero cached rows, and telling them apart is the difference between
 * "set a target" and "could not check". Same shape and same reasoning as
 * {@link PREF_SEEDED_AT} — a timestamp rather than a boolean, because "when"
 * answers questions a flag cannot.
 *
 * Local-only: written with `dirty = 0` and never pushed. It is a fact about
 * this device's network luck, not a preference the account holds.
 */
export const PREF_TARGETS_FETCHED_AT = 'targets_fetched_at';

/**
 * When this device last FINISHED a fresh-install backfill of the food log
 * (N428, #686) — a full pass, every window in the budget asked for with none
 * throwing, never a partial one.
 *
 * Same shape and reasoning as {@link PREF_SEEDED_AT}: `food_entries`'s own
 * row count cannot answer "has this device ever asked the server for its
 * history" reliably, because a meal logged (and pushed) before the backfill
 * runs, several meals logged offline before connectivity returns, or the
 * backfill's own window 1 landing before window 2 throws would all make the
 * table non-empty without the backfill ever having FINISHED — and a
 * row-count gate reads any of those as "already backfilled", permanently.
 * This pref is the fact the row count cannot be trusted to carry.
 *
 * Local-only: written with `dirty = 0` and never pushed, same as
 * {@link PREF_TARGETS_FETCHED_AT} — it is a fact about this device's own
 * sync history, not a preference the account holds.
 */
export const PREF_FOOD_BACKFILL_DONE_AT = 'food_backfill_done_at';

/**
 * When the saved-food list was last pulled WHOLE from the server (N587/#1304).
 * Absent means this phone's copy may be missing rows, so an empty "Shared with
 * you" list is "not checked yet", never "nothing has been shared".
 *
 * Local-only, like {@link PREF_FOOD_BACKFILL_DONE_AT}.
 */
export const PREF_FOODS_PULLED_AT = 'foods_pulled_at';

/**
 * Carry pre-v10 OWED flags onto the `dirty` column.
 *
 * The companion-key scheme worked; it just did not generalise. Migrating
 * rather than dropping matters because the flag means "the athlete changed
 * this offline and the account still has not heard" — throwing it away on
 * upgrade silently reverts their choice on the next profile fetch, which is
 * the precise bug the flag existed to stop.
 *
 * Idempotent: the legacy key is deleted once adopted.
 */
export async function adoptLegacyOwedFlags(userID: string): Promise<void> {
  const db = await getDb();
  for (const [legacy, key] of [
    [PREF_UNIT_SYSTEM_OWED, PREF_UNIT_SYSTEM],
    [PREF_TRACK_EFFORT_OWED, PREF_TRACK_EFFORT],
  ] as const) {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM prefs WHERE user_id = ? AND key = ?`,
      userID,
      legacy,
    );
    if (row?.value === '1') {
      await db.runAsync(
        `UPDATE prefs SET dirty = 1 WHERE user_id = ? AND key = ?`,
        userID,
        key,
      );
    }
    if (row) {
      await db.runAsync(`DELETE FROM prefs WHERE user_id = ? AND key = ?`, userID, legacy);
    }
  }
}

/**
 * Which sections of the Goals screen the athlete has folded away.
 *
 * A comma-separated list of section ids, device-local and deliberately not
 * `owed`: this is how this phone is arranged, not a fact about the athlete, and
 * there is no server field for it.
 *
 * **It exists because the default cannot be conditional on text size.** The
 * screen opens with everything expanded, which matches the design reference and
 * is one viewport at ordinary text sizes. At accessibility sizes the same
 * content is several viewports (#484 measured the old screen at twelve to
 * fifteen), and the honest answer there is to let the athlete fold what they do
 * not need and have it stay folded. Deriving a default from `PixelRatio
 * .getFontScale()` instead is the trap `workouts.tsx` documents: it is a
 * `Dimensions` snapshot, a module-scope const freezes it at bundle load, and
 * iOS does not restart the JS bundle when you change text size and come back.
 */
export const PREF_GOALS_COLLAPSED = 'goals_collapsed';

/**
 * `'1'` while importing runs from Apple HealthKit is turned on (N465).
 * Absent (or any other value) means off, which is the default — nothing is
 * read from Health until the athlete opts in from Settings.
 *
 * Device-local and never `owed`, same reasoning as {@link PREF_SOUNDS}:
 * whether THIS PHONE is allowed to read from Apple Health is a property of
 * the phone (only one of an athlete's devices is the one with a watch paired
 * to it), not a fact about the athlete the account should carry to a second
 * device.
 */
export const PREF_HEALTHKIT_IMPORT = 'healthkit_import_enabled';

/**
 * The RFC3339 `measured_at` of the newest VO₂max sample this device has
 * already offered to the `biometric` module, or absent if none ever has —
 * N477/#822. `lib/biometricSync.ts`'s high-water mark: a value that reads
 * from a HealthKit query's own `startDate` filter rather than a ledger
 * table, because VO₂max is a profile-level trend rather than a per-session
 * fact (design doc §3) and has no session id to key a ledger row on.
 *
 * Device-local and never `owed`, same reasoning as {@link PREF_HEALTHKIT_IMPORT}
 * — which devices have already offered which readings is a fact about this
 * phone's own sync progress, not something a second device should inherit.
 */
export const PREF_VO2MAX_LAST_SYNCED_AT = 'biometric_vo2max_last_synced_at';

/**
 * How many biometric-sync failures the most recent pass (or the one
 * currently running) hit — N502/#873's minimal visible signal for a class of
 * failure that was previously invisible end to end: `biometricSync.ts`
 * swallows every individual error by design (see that file's doc comment on
 * why no retry ladder is needed), which is the right retry posture but left
 * NOTHING for the athlete, or a future debugging session, to see when a
 * pass kept failing. Reset to `'0'` at the start of every pass and
 * incremented on each failure within it — see
 * `biometricSync.ts`'s `recordBiometricSyncFailure`/
 * `readBiometricSyncFailureCount`.
 *
 * Device-local and never `owed`, same reasoning as
 * {@link PREF_VO2MAX_LAST_SYNCED_AT} — a count of how a PARTICULAR device's
 * last sync pass went is not a fact the account should carry to another
 * device.
 */
export const PREF_BIOMETRIC_SYNC_FAILURE_COUNT = 'biometric_sync_failure_count';

/**
 * The Android equivalent of {@link PREF_HEALTHKIT_IMPORT} (N478) — `'1'`
 * while heart-rate/VO2max reading from Health Connect is turned on. Same
 * default-off, device-local, never-`owed` reasoning: whether THIS PHONE may
 * read from Health Connect is a property of the phone (only one of an
 * athlete's devices is paired to the watch), not a fact the account should
 * carry to a second device.
 *
 * A second key rather than reusing {@link PREF_HEALTHKIT_IMPORT} across
 * platforms — they gate two different native modules with two different
 * permission scopes (workouts/routes vs. heart rate/VO2max) and turning one
 * on must never silently turn on the other on whichever platform an athlete
 * happens to be running.
 */
export const PREF_HEALTH_CONNECT_IMPORT = 'health_connect_import_enabled';

/**
 * N569/#1130: `'1'` once the athlete has tapped "Allow steps" on this phone, so
 * the Health read passes may include steps in the access they request. Absent
 * means never asked — and then the passes leave steps OUT, because a type the
 * athlete has never decided on makes the system sheet appear, and a sheet that
 * pops up on a foreground return is widening the ask silently. See
 * `lib/steps.ts`'s `readStepsAsked`.
 *
 * Device-local and never `owed`, same reasoning as {@link PREF_HEALTHKIT_IMPORT}:
 * a permission prompt is shown by this phone's OS, not by the account.
 */
export const PREF_STEPS_ASKED = 'steps_permission_asked';

/**
 * N527/#949: the record types Health Connect REFUSED on the last pass that
 * actually reached its reads, as the JSON array `syncHealthConnectBiometrics`
 * returned in `notPermitted` — see `lib/healthConnectRefusals.ts`, which owns
 * both what gets written and what Settings may show from it.
 *
 * Per user, like every key here, so a second account on the same phone never
 * sees this athlete's line. Device-local and never `owed`: which grants THIS
 * phone's Health Connect refused is a fact about the phone, not the account.
 */
export const PREF_HEALTH_CONNECT_REFUSED = 'health_connect_refused_types';

/**
 * N528/#958: the remembered heart-rate monitor, as JSON
 * `{ id, name, rememberedAt }` — see `lib/hrMonitor/hrMonitorStore.ts`. Absent
 * means none paired; the live-HR machinery does nothing at all then.
 */
export const PREF_HR_MONITOR = 'hr_monitor';

/**
 * N195/#612: `'1'` while the athlete wants a rest that ends with the phone
 * locked to sound a notification. Absent (or anything else) means off, which
 * is the default — see `lib/restLockAlert.ts` for why it is opt-in.
 *
 * Device-local and never `owed`, same reasoning as {@link PREF_STEPS_ASKED}:
 * notification permission is granted to THIS phone by its OS, and a second
 * device inheriting "on" would claim an alert it has no permission to send.
 */
export const PREF_REST_LOCK_ALERT = 'rest_lock_alert';

/** `'0'` hides the numbers on the year recap's poster and its shared image. */
export const PREF_RECAP_NUMBERS = 'recap_numbers';

/** The last answer about a pending account deletion (N600). */
export const PREF_ACCOUNT_DELETION = 'account_deletion';

/** The athlete dismissed "friends can visit your profile" (N605). */
export const PREF_PROFILE_NOTICE = 'profile_page_notice';
