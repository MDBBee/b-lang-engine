export function canManageTutorial(
  lecture: { userId: string; isDefault: boolean },
  userId: string,
  isAdmin: boolean,
) {
  return lecture.userId === userId || (isAdmin && lecture.isDefault);
}
