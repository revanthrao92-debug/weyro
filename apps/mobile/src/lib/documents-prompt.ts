/**
 * "Just signed up as a provider": the app layout then opens the documents screen once. In memory only,
 * so it never shows on a normal login or when the app reopens.
 */
let pending = false;

export function setDocumentsPrompt(on: boolean): void {
  pending = on;
}

/** True once after a provider sign-up, then false again. */
export function takeDocumentsPrompt(): boolean {
  const was = pending;
  pending = false;
  return was;
}
