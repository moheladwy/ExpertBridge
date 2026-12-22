// ASP.NET BaseModel creates Guid.NewGuid().ToString() keys.
export function entityId(id: unknown): id is string {
  if (typeof id !== "string" || id.length !== 36) return false;
  const groups = id.split("-");
  if (groups.length !== 5) return false;
  for (const [index, group] of groups.entries()) {
    if (group.length !== (index === 0 ? 8 : index === 4 ? 12 : 4)) return false;
    if (!/^[0-9a-fA-F]+$/.test(group)) return false;
  }
  return true;
}
