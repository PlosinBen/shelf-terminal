export const SKILL_MAIN_FILE = 'SKILL.md';
export const SKILL_LOCK_MARKER = '.locked';
export const SKILL_DISABLED_MARKER = '.disabled';

export const SKILL_READ_OP = { GET: 'app_skill.get', READ_FILE: 'app_skill.read_file' } as const;
export const SKILL_READ_BATCH_MAX_ITEMS = 20;
export const SKILL_READ_BATCH_MAX_BYTES = 256 * 1024;

/** Shelf-local Skill controls are not portable Skill payload. */
export const SKILL_CONTROL_MARKERS = [SKILL_LOCK_MARKER, SKILL_DISABLED_MARKER] as const;
