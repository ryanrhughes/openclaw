export type RootMembership = (key: string) => readonly string[] | undefined;
let privateRoots: WeakRef<RootMembership> | undefined;

export function privateRootMembers(entry: { visibility?: string; privateAccessRoot?: string }) {
  return entry.visibility === "draft" && entry.privateAccessRoot
    ? privateRoots?.deref()?.(entry.privateAccessRoot)
    : undefined;
}

export function publishPrivateRootMembership(read: RootMembership) {
  privateRoots = new WeakRef(read);
}
