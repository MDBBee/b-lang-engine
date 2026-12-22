/**
 * Who may generate, regenerate, edit or re-translate a lecture's tutorial.
 *
 * Public content is admin-only. `isDefault` means an admin published this lecture to
 * everybody, so it is no longer one person's to change — not even the person who
 * uploaded it, who may have been published by an admin or demoted since.
 */
export function canManageTutorial(
  lecture: { userId: string; isDefault: boolean },
  userId: string,
  isAdmin: boolean,
) {
  return lecture.isDefault ? isAdmin : lecture.userId === userId
}
