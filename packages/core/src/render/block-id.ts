export const sectionBlockId = (section: string, identity: string) => `${section}-${identity}`;

/** Block ids are <section>-<hash8> with a numbered suffix for repeats in that section. */
export function blockIdentity(id: string): string {
  return /^(.*-[0-9a-f]{8})(?:-[1-9]\d*)?$/.exec(id)?.[1] ?? id;
}
