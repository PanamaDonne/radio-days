export function nextAdminView<T extends { signedIn?: boolean }>(current: T, incoming: unknown): T {
  if (isSignedState(incoming)) return incoming as T;
  return current;
}

function isSignedState(value: unknown): value is { signedIn: boolean } {
  return typeof value === "object" && value !== null && "signedIn" in value && typeof value.signedIn === "boolean";
}
