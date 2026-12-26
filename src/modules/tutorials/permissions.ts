export function canManageTutorial(
  lecture: { userId: string; isDefault: boolean },
  userId: string,
  isAdmin: boolean,
) {
  return lecture.isDefault ? isAdmin : lecture.userId === userId
}
