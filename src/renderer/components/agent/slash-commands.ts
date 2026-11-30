import { useMemo } from 'react';
import type { Capabilities } from '../../agentTabStore';
import type { SkillCommandMenuEntry } from '@shared/skill-invocation';
import { SKILL_COMMAND_AVAILABILITY as SCA } from '@shared/skill-invocation';

/** Finite-option native commands retain their renderer picker path. */
export const OPTIONED_SLASHES: Record<string, 'model' | 'effort' | 'permissionMode'> = {
  model: 'model', effort: 'effort', permission: 'permissionMode',
};
export interface SlashCommand {
  name: string;
  description: string;
  shelf?: SkillCommandMenuEntry;
}
const EMPTY_COMMANDS: SkillCommandMenuEntry[] = [];

export function slashCommandKey(command: SlashCommand): string {
  return JSON.stringify([command.name, command.shelf?.selection.registrationId]);
}

export function isSlashCommandEnabled(command: SlashCommand): boolean {
  return !command.shelf || command.shelf.availability === SCA.READY;
}

/** Prefer native and local commands unless a ready Shelf skill owns the verified native duplicate. */
export function mergeSlashCommands(capabilities: Capabilities | null, shelfCommands: readonly SkillCommandMenuEntry[]): SlashCommand[] {
  const local = Object.keys(OPTIONED_SLASHES).map(name => ({ name, description:
    name === 'model' ? 'Switch agent model' : name === 'effort' ? 'Set reasoning effort' : 'Set permission mode' }));
  const executableNames = new Set<string>();
  const duplicates = new Map(shelfCommands.flatMap(entry =>
    (entry.duplicateNativeNames ?? []).map(name => [name, entry.skillName] as const)));
  const native = (capabilities?.slashCommands ?? []).filter(command =>
    !command.shelfSkillName || duplicates.get(command.name) !== command.shelfSkillName);
  const commands: SlashCommand[] = [];
  for (const command of [...native, ...local]) {
    if (executableNames.has(command.name)) continue;
    executableNames.add(command.name);
    commands.push(command);
  }
  for (const entry of shelfCommands) {
    if (executableNames.has(entry.name)) continue;
    commands.push({ name: entry.name, description: entry.description, shelf: entry });
  }
  return commands;
}
export function useSlashCommands(capabilities: Capabilities | null, slashFilter: string, shelfCommands = EMPTY_COMMANDS) {
  const allCommands = useMemo(() => mergeSlashCommands(capabilities, shelfCommands), [capabilities, shelfCommands]);
  const filteredCommands = useMemo(() => allCommands.filter(command => !slashFilter || command.name.toLowerCase().startsWith(slashFilter.toLowerCase())), [allCommands, slashFilter]);
  return filteredCommands;
}
