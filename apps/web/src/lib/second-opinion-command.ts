export const SECOND_OPINION_SKILL = "recense-opinion";

export function secondOpinionCommand(link: string, code: string): string {
  const quoted = link.replaceAll("'", "'\\''");
  return `recense opinion '${quoted}' --code ${code} # Follow the ${SECOND_OPINION_SKILL} skill.`;
}
