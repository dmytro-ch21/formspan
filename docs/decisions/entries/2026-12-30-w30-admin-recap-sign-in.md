## 2026-12-30 — W30 (#1363): the admin recap page asks a signed-out visitor to sign in

The owner opened `/recap` on the admin app and got "This account isn't on the
admin allowlist", with no way to sign in. N601 added the page and its allowlist
check, but not its path to the list in `apps/admin/src/proxy.ts`, so a
signed-out visitor reached the check instead of a sign-in prompt. Access was
never wrong: the layout and the API's `RequireAdmin` both refused.

A test now fails when a section whose layout checks the allowlist is missing
from that list. It reads `app/*/layout.tsx`, so a gate written in a page file or
a nested folder is outside it.
