import { load, YAMLException } from 'js-yaml';
import { isValidSkillName, parseSkillMeta } from './skills-store';

const CODEX_FIELDS = new Set(['name', 'description', 'license', 'allowed-tools', 'metadata']);
const TODO_PLACEHOLDER = /^\[TODO:[^\]\r\n]*\]/;
const FENCE_MARKER = /^[ \t]*(?:([-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/;

function hasBodyPlaceholder(body: string): boolean {
  let fence: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const [, listMarker, marker, suffix] = FENCE_MARKER.exec(line) ?? [];
    if (fence) {
      if (marker && !listMarker && marker[0] === fence[0] && marker.length >= fence.length && !suffix.trim()) {
        fence = undefined;
      }
      continue;
    }
    if (marker && (marker[0] === '~' || !suffix.includes('`'))) {
      fence = marker;
    } else if (TODO_PLACEHOLDER.exec(line.trim())?.[0] === line.trim()) {
      return true;
    }
  }
  return false;
}

/** Shelf write requirements and advisory compatibility checks for both Skill MCP writes. */
export function validateSkillMcpContent(content: string): { name: string; warnings: string[] } {
  const opening = /^---[ \t]*\r?\n/.exec(content);
  if (!opening) throw new Error('SKILL.md must start with a YAML frontmatter delimiter (---).');
  const rest = content.slice(opening[0].length);
  const closing = /(?:^|(?<=\n))---[ \t]*(?:\r?\n|(?![\s\S]))/.exec(rest);
  if (!closing) throw new Error('SKILL.md frontmatter needs a closing --- delimiter on its own line.');

  let frontmatter: unknown;
  try {
    frontmatter = load(rest.slice(0, closing.index));
  } catch (error) {
    if (!(error instanceof YAMLException)) throw error;
    throw new Error(`SKILL.md frontmatter is not valid YAML: ${error.reason}.`);
  }
  if (!frontmatter || Object.getPrototypeOf(frontmatter) !== Object.prototype) {
    throw new Error('SKILL.md frontmatter must be a YAML mapping.');
  }
  const { name, description } = frontmatter as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('SKILL.md frontmatter name must be a non-empty string.');
  }
  if (!isValidSkillName(name) || name !== name.trim()) {
    throw new Error('SKILL.md frontmatter name must be lowercase kebab-case.');
  }
  if (parseSkillMeta(content).name?.trim() !== name) {
    throw new Error('Shelf could not read back the YAML name. Declare it on a standalone line, for example: name: demo. Use LF line endings.');
  }
  if (typeof description !== 'string' || !description.trim()) {
    throw new Error('SKILL.md frontmatter description must be a non-empty string.');
  }

  const warnings: string[] = [];
  if (name.length > 64) warnings.push('Codex compatibility: name exceeds 64 characters.');
  if (Array.from(description).length > 1024) warnings.push('Codex compatibility: description exceeds 1024 characters.');
  if (/[<>]/.test(description)) warnings.push('Codex compatibility: description contains angle brackets.');
  if (Object.keys(frontmatter).some((key) => !CODEX_FIELDS.has(key))) {
    warnings.push('Codex compatibility: frontmatter contains fields outside name, description, license, allowed-tools, and metadata.');
  }
  if (TODO_PLACEHOLDER.test(description.trimStart()) || hasBodyPlaceholder(rest.slice(closing.index + closing[0].length))) {
    warnings.push('Skill template still contains a [TODO: …] placeholder.');
  }
  return { name, warnings };
}
