/**
 * Logs where something failed, never why in the error's own words. Those can quote a family's
 * message, a phone number or a key.
 */
export function logError(error: unknown): void {
  if (!(error instanceof Error)) return console.error("Something that isn't an error was thrown");
  // A dropped connection only says why in its cause, with a fixed code such as ECONNRESET.
  const { status, code = (error.cause as { code?: unknown } | undefined)?.code } = error as { status?: unknown; code?: unknown };
  const where = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 6).join("\n");
  console.error([error.name, status, code].filter(Boolean).join(" ") + (where ? `\n${where}` : ""));
}
