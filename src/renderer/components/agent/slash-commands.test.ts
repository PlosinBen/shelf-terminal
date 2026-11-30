import { expect, it } from 'vitest';
import { mergeSlashCommands } from './slash-commands';
import { SKILL_COMMAND_AVAILABILITY as A } from '@shared/skill-invocation';
it('keeps the executable local command and a differently named disabled skill', () => {
  const entry = { name: 'model', description: 'Workflow', skillName: 'flow', selection: { registrationId: 'id', catalogRevision: 'revision' }, availability: A.CONFLICT, reason: 'Native command owns this name' };
  const disabled = { ...entry, name: 'model-notes', availability: A.DISABLED, reason: 'Skill is disabled' };
  const commands = mergeSlashCommands(null, [entry, disabled]);
  expect(commands.filter(command => command.name.startsWith('model'))).toEqual([
    { name: 'model', description: 'Switch agent model' },
    { name: 'model-notes', description: disabled.description, shelf: disabled },
  ]);
});
