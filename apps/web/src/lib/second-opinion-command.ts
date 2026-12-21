export const SECOND_OPINION_SKILL = "recense-opinion";

export function secondOpinionCommand(link: string, code: string): string {
  const quoted = link.replaceAll("'", "'\\''");
  return `Use the ${SECOND_OPINION_SKILL} skill to give a second opinion:\nrecense opinion '${quoted}' --code ${code}`;
}
