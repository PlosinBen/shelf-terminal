import { SKILL_COMMAND_AVAILABILITY as A, type AppSkillCommandCapability, type ProviderSlashCommand, type SkillCommandMenu } from '@shared/skill-invocation';
import { SKILL_COMMAND_RESERVED_ALIASES, type SkillCommandEntry } from '@shared/skill-commands';
import { duplicateNativeNames, skillCommandCatalogRevision } from './skill-invocations';

/** Session truth becomes provider-neutral presentation; no native paths cross IPC. */
export function buildSkillCommandMenu(entries: SkillCommandEntry[], nativeNames: ReadonlySet<string>, ready: boolean, capability?: AppSkillCommandCapability, copilotCommands: readonly ProviderSlashCommand[] = []): SkillCommandMenu {
  if (!capability?.available) return { entries: [] };
  const catalogRevision = skillCommandCatalogRevision(entries);
  return { entries: entries.map(entry => {
    const duplicates = duplicateNativeNames(entry, copilotCommands);
    const alias = entry.command.alias;
    const conflict = SKILL_COMMAND_RESERVED_ALIASES.has(alias) || (nativeNames.has(alias) && !duplicates.includes(alias));
    const [availability, reason] = conflict ? [A.CONFLICT, 'A native command owns this name']
      : entry.disabled ? [A.DISABLED, 'Skill is disabled']
      : !ready ? [A.PENDING, 'Agent session is initializing']
      : [A.READY, undefined];
    return { name: entry.command.alias, description: entry.command.description, skillName: entry.skillName,
      ...(availability === A.READY && duplicates.length ? { duplicateNativeNames: duplicates } : {}),
      selection: { registrationId: entry.command.registrationId, catalogRevision }, availability, ...(reason ? { reason } : {}) };
  }) };
}
