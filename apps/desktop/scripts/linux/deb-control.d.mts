/** `control` text with each of `pkgs` (any version constraint) taken out of Depends and added once to Recommends. */
export function moveToRecommends(control: string, pkgs: string[]): string;
