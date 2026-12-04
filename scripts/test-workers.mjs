// Vitest accepts the percentage itself. The node:test launcher resolves it against its own CPU count.
export function parseTestWorkers(value) {
  if (value === undefined) return "25%";
  if (/^(?:[1-9][0-9]?|100)%$/.test(value)) return value;
  if (/^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value);
  throw new Error("RECENSE_TEST_WORKERS must be a positive integer or a percentage from 1% to 100%");
}
