export const SKILL_MAIN_FILE = 'SKILL.md';
export const SKILL_LOCK_MARKER = '.locked';
export const SKILL_DISABLED_MARKER = '.disabled';

/** Shelf-local Skill controls are not portable Skill payload. */
export const SKILL_CONTROL_MARKERS = [SKILL_LOCK_MARKER, SKILL_DISABLED_MARKER] as const;
