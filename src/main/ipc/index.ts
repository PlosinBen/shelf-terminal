import { registerPtyHandlers } from './pty';
import { registerProjectHandlers } from './project';
import { registerConnectorHandlers } from './connector';
import { registerGitReviewHandlers } from './git-review';
import { registerGitHandlers } from './git';
import { registerFileTransferHandlers } from './file-transfer';
import { registerDialogHandlers } from './dialog';
import { registerSettingsHandlers } from './settings';
import { registerLogsHandlers } from './logs';
import { registerWebHandlers } from './web';
import { getRootNotes } from '../records/root-notes';
import { registerNotesImportHandlers } from './notes-import';
import { registerNotesHandlers } from './notes';
import { registerNotesTrashHandlers } from './notes-trash';
import { registerAgentHistoryHandlers } from './agent-history';
import { registerAgentBoardHandlers } from './agent-board';
import { registerSkillsHandlers } from './skills';
import { registerMcpHandlers } from './mcp';
import { registerConfigBackupHandlers } from './config-backup';
import { registerUpdaterHandlers } from './updater';
import { registerFindHandlers } from './find';
import { registerProcessMemoryHandlers } from './process-memory';
import { registerExternalUrlIntentHandlers } from './external-url-intent';

/**
 * Registers every domain's IPC handlers. Agent handlers are registered
 * separately via initAgentManager() (see ../agent), and window lifecycle /
 * reload-guard / menu wiring stays in index.ts.
 */
export function registerAllIpcHandlers(): void {
  registerPtyHandlers();
  registerProjectHandlers();
  registerConnectorHandlers();
  registerGitReviewHandlers();
  registerGitHandlers();
  registerFileTransferHandlers();
  registerDialogHandlers();
  registerSettingsHandlers();
  registerLogsHandlers();
  registerWebHandlers();
  registerNotesHandlers();
  registerNotesImportHandlers((projectId, input) => getRootNotes().createUser(projectId, input));
  registerNotesTrashHandlers();
  registerAgentBoardHandlers();
  registerAgentHistoryHandlers();
  registerSkillsHandlers();
  registerMcpHandlers();
  registerConfigBackupHandlers();
  registerUpdaterHandlers();
  registerFindHandlers();
  registerProcessMemoryHandlers();
  registerExternalUrlIntentHandlers();
}
