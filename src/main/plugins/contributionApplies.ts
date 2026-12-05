// Matches a plugin contribution's `when` rule against a repo's top-folder
// names. It lives apart from the registry so the scan can use it without
// importing the runner, which the registry imports.

/** The parts of a `describe` contribution that `contributionApplies` reads. */
export interface ContributionWhen {
  when?: { files: readonly string[] };
}

/**
 * True when `contribution` has no `when`, or when one of its `when.files`
 * equals one of `topLevelNames`. Pass the names `fs.readdir` lists in the
 * repo's top folder. It compares names only and reads no file (ADR-0049
 * clause 13).
 */
export function contributionApplies(contribution: ContributionWhen, topLevelNames: readonly string[]): boolean {
  if (contribution.when === undefined) return true;
  return contribution.when.files.some((file) => topLevelNames.includes(file));
}
