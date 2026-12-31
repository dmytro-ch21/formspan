/**
 * Whether a downloaded workout list predates something this phone has since
 * uploaded (F74).
 *
 * `cacheWorkouts` treats the list as newer than any clean row. A push confirmed
 * AFTER the list was requested breaks that: the row is clean again and the list
 * does not have the change, so writing it would undo the edit, delete a workout
 * just created, or bring back one just deleted.
 *
 * The list carries the mark itself, so a caller cannot forget it: `listWorkouts`
 * notes it and `cacheWorkouts` reads it. In memory is enough — a restart drops
 * any request still in flight.
 */
let pushes = 0;
const pushedAt = new Map<string, number>();
const requestedAt = new WeakMap<object, number>();

/** Take this BEFORE asking the server for the list. */
export const markBeforeRequest = (): number => pushes;

export function noteRequested(list: object, mark: number): void {
  requestedAt.set(list, mark);
}

/** Call BEFORE the statement that marks the row as uploaded. */
export function notePushed(id: string): void {
  pushedAt.set(id, ++pushes);
}

/** True when `id` was uploaded after `list` was requested. */
export function pushedSince(list: object, id: string): boolean {
  const mark = requestedAt.get(list);
  return mark !== undefined && (pushedAt.get(id) ?? 0) > mark;
}

export function idsPushedSince(list: object): string[] {
  return [...pushedAt.keys()].filter((id) => pushedSince(list, id));
}
