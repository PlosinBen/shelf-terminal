import { CONSULTATION_OP } from '@shared/agent-consultation';
import { NOTE_ASSIGNMENT, noteAssignmentActionSchema, workNoteSelectionSchema } from '@shared/note-assignment';
import type { AgentProvider } from '@shared/types';
import type { ConsultationManager } from './consultation';
import { WORKTREE_PROPOSE_CREATE_OP, withoutLegacyWorktreeFiles } from '@shared/worktree-dispatch-compat';
import { AUTOPILOT as A, taskToolArgs } from '@shared/autopilot';
import { WORKTREE_MERGE as M, WorktreeMergeFailure } from '@shared/worktree-merge';
import { BOARD_OP } from '@shared/agent-message-board';
import { getBoardRecord, listBoardRecords, postBoardRecord } from '../records/root-board';
import { getRootNotes } from '../records/root-notes';
import { NOTES_OP } from '@shared/markdown-note';
import { noteToolArgs } from '@shared/markdown-note-schema';
import { createNoteMatcher } from './note-search';
import { mergeWorktreeProject } from '../worktree/merge-service';
import { validateWorktreeAgent } from '@shared/worktree-child-config';
import { isWorktreeUnavailable } from '@shared/worktree';
/**
 * App-tool dispatcher (main side) — executions an `app_tool` request (op + args)
 * coming from an agent-server bridge tool into a call against client-owned
 * resources (currently app-level skills via skills-store), and returns a
 * structured result the bridge tool relays back to the model.
 *
 * Registry contract: contracts/app-tool-bridge.
 * `op = resource.verb`, each entry flags `safe` (read = no confirm) so the
 * caller can gate mutations. This module is the SINGLE place that maps an op to
 * a resource action — adding an app tool = add a registry entry + (for writes)
 * its mutation path. PURE of any wire/IPC concern, so it's unit-testable.
 *
 * Internal MCP bootstrap shares this RPC but is not a model-facing tool.
 */
import {
  listSkills, getSkill, importSkillFiles, updateSkill, isSkillLocked,
  listSkillAuxFiles, readSkillFile, writeSkillFile, deleteSkillFile, resolveAuxPath,
} from '../skills-store';
import { SKILL_MAIN_FILE, SKILL_READ_BATCH_MAX_BYTES, SKILL_READ_BATCH_MAX_ITEMS, SKILL_READ_OP } from '@shared/skill-files';
import { validateSkillMcpContent } from '../skill-mcp-validation';
import { onSkillsChanged } from '../skills-sync';
import { webFetch } from '../web-session';
import { WEB_DOWNLOAD } from '@shared/web-session';
import { browserDownload, type AgentDownloadTarget } from '../browser-download';
import { parseHttpOrigin } from '../web-session-helpers';
import { isGranted, grant } from '../web-grants';
import { requestWebPermission } from '../web-permission';
import { requestBrowserOpen, openWebTab } from '../browser-open';
import { getMainWindow } from '../app-state';
import { getProjectsRepository } from '../projects/repository-provider';
import { IPC } from '@shared/ipc-channels';
import { SHELF_MCP, isShelfMcpEndpointId } from '@shared/shelf-mcp';
import { shelfMcpAuthority } from './shelf-mcp-authority';
import { DELEGATION as D } from '@shared/agent-delegation';
import { requireDelegationRuntime, selectDelegationTarget } from './delegation-runtime';
import { log } from '@shared/logger';
import { notesTrashTools } from './notes-trash-tools';
import type { NotesActor } from '../records/note-assignment-access';

/** Per-call context the bridge threads in (which tab/project asked). */
export interface AppToolContext {
  /** Owning project — the web.fetch grant key is (projectId, origin). */
  projectId?: string;
  downloadTarget?: AgentDownloadTarget;
  /** Transport liveness rechecked before a direct Git mutation. */
  isActive?: () => boolean;
  /** Trusted transport session, never supplied by model tool arguments. */
  agentSessionId?: string;
  /** Main-bound logical View and runtime tab; never read from tool args. */
  agentViewId?: string;
  agentTabId?: string;
  provider?: AgentProvider;
  consultationId?: string;
}

export interface AppToolResult {
  ok: boolean;
  /** JSON-serializable result, including structured failure receipts when available. */
  data?: unknown;
  /** Present when !ok — human-readable reason surfaced to the model. */
  error?: string;
}

class SkillReadError extends Error {
  constructor(readonly reason: string, item: string) {
    super(`${reason}: ${item}`);
  }
}

function skillReadBatchItems(args: Record<string, unknown>, single: string, plural: string): string[] | undefined {
  const items = args[plural];
  if (items === undefined) return undefined;
  if (args[single] !== undefined) throw new Error(`Pass exactly one of "${single}" or "${plural}"`);
  if (!Array.isArray(items) || items.length < 1 || items.length > SKILL_READ_BATCH_MAX_ITEMS
    || items.some(item => typeof item !== 'string')) {
    throw new Error(`"${plural}" must contain 1 to ${SKILL_READ_BATCH_MAX_ITEMS} strings`);
  }
  return items;
}

async function readSkillBatch<T extends object>(items: string[], read: (item: string) => Promise<T>) {
  const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  const failures = items.map((_item, index) => ({
    index, ok: false as const, error: 'Batch response size limit exceeded. Split the batch or read this item individually.',
  }));
  const results: Array<(typeof failures)[number] | ({ index: number; ok: true } & T)> = [...failures];
  let bytes = sizeOf({ results });
  for (const [index, item] of items.entries()) {
    const reservedBytes = sizeOf(failures[index]);
    // Reserve a bounded, index-addressed receipt for every item before adding content.
    const availableBytes = SKILL_READ_BATCH_MAX_BYTES - bytes + reservedBytes;
    let result: (typeof results)[number];
    try {
      result = { index, ok: true, ...await read(item.trim()) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      result = { index, ok: false, error: detail };
      if (sizeOf(result) > availableBytes) {
        result.error = error instanceof SkillReadError ? error.reason : 'Read failed. Read this item individually for details.';
      }
    }
    const resultBytes = sizeOf(result);
    if (resultBytes <= availableBytes) {
      results[index] = result;
      bytes += resultBytes - reservedBytes;
    }
  }
  return { results };
}

async function readSkillMain(name: string) {
  if (!name) throw new Error(`${SKILL_READ_OP.GET} requires a "name"`);
  const content = await getSkill(name);
  if (content === null) throw new SkillReadError('skill not found', name);
  const files = await listSkillAuxFiles(name);
  return { name, content, files };
}

export const NESTED_WORKTREE_CREATE_ERROR =
  'Cannot create a worktree project from a worktree project. Continue in the current child project and use propose_worktree_finish when the work is ready.';

function taskCaller(ctx: AppToolContext) {
  const runtime = requireDelegationRuntime();
  if (!runtime.autopilot) throw new Error('Autopilot is unavailable');
  const caller = runtime.caller(ctx);
  const active = () => {
    runtime.caller(ctx);
    return ctx.isActive?.() ?? true;
  };
  return { caller, api: runtime.autopilot, active };
}

interface AppToolDef {
  /** Safe (read-only) ops need no user confirmation; mutations do. */
  safe: boolean;
  run: (args: Record<string, unknown>, ctx: AppToolContext) => Promise<unknown>;
}

function exactDelegationArgs(args: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error('Unexpected delegation argument');
}
function delegationText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Non-empty delegation text is required');
  return value;
}

/** Bridge owns authorization; the source store runs this inside its mutation boundary. */
function agentSkillMutationGuard(name: string) {
  return async () => {
    if (await getSkill(name) === null) throw new Error(`skill not found: ${name} (use create_app_skill to make a new one)`);
    if (isSkillLocked(name)) throw new Error(`skill '${name}' is locked against agent edits; unlock it in the Skills panel`);
  };
}

function requireBoardProject(ctx: AppToolContext): string {
  if (!ctx.projectId || !getProjectsRepository().get(ctx.projectId) || ctx.isActive?.() === false) {
    throw new Error('Message board requires a live Project context');
  }
  return ctx.projectId;
}

function requireNoteAuthor(ctx: AppToolContext) {
  const projectId = requireBoardProject(ctx);
  if (!ctx.agentSessionId) throw new Error('Writing Notes requires an Agent session');
  return { projectId, sessionId: ctx.agentSessionId, ...(ctx.agentViewId ? { viewId: ctx.agentViewId } : {}) };
}

function liveNotesActor(ctx: AppToolContext): NotesActor {
  const projectId = requireBoardProject(ctx);
  const view = requireDelegationRuntime().caller(ctx);
  if (view.projectId !== projectId) throw new Error('Notes Project changed');
  return { kind: view.worktree ? 'worker' : 'parent', view };
}

let consultations: ConsultationManager | undefined;
export function configureConsultationTools(manager: ConsultationManager) {
  consultations = manager;
}

function consultationTools(): ConsultationManager {
  if (!consultations) throw new Error('Consultation runtime is unavailable');
  return consultations;
}

const REGISTRY: Record<string, AppToolDef> = {
  ...notesTrashTools,
  [CONSULTATION_OP.LIST]: { safe: true, run: async (_args, ctx) => consultationTools().list(ctx) },
  [CONSULTATION_OP.CONSULT]: { safe: false, run: async (args, ctx) => consultationTools().consult(args, ctx) },
  [CONSULTATION_OP.GET]: { safe: true, run: async (args, ctx) => consultationTools().get(args, ctx) },
  [CONSULTATION_OP.STOP]: { safe: false, run: async (args, ctx) => consultationTools().stop(args, ctx) },
  [CONSULTATION_OP.SUBMIT]: { safe: false, run: async (args, ctx) => consultationTools().submit(args, ctx) },
  [BOARD_OP.POST]: { safe: false, run: async (args, ctx) => postBoardRecord(args, requireNoteAuthor(ctx), () => liveNotesActor(ctx)) },
  [BOARD_OP.LIST]: { safe: true, run: async (args, ctx) => ({
    messages: await listBoardRecords(args, requireBoardProject(ctx)),
  }) },
  [BOARD_OP.GET]: { safe: true, run: async (args, ctx) => getBoardRecord(args, requireBoardProject(ctx)) },
  [NOTES_OP.LIST]: { safe: true, run: async (args, ctx) => {
    const { category, isDone, limit = 30, textContains } = noteToolArgs.LIST.parse(args);
    const categories = typeof category === 'string' ? [category] : category;
    const findMatches = textContains === undefined ? undefined : createNoteMatcher(textContains);
    const notes = [];
    for (const { body, ...summary } of await getRootNotes().listForAgent(requireBoardProject(ctx))) {
      if (categories && !categories.includes(summary.category)) continue;
      if (isDone !== undefined && summary.isDone !== isDone) continue;
      const matches = findMatches?.(summary.title, body);
      if (matches && !matches.titleMatched && matches.body.length === 0) continue;
      notes.push(matches ? { ...summary, matches } : summary);
      if (notes.length === limit) break;
    }
    return { notes };
  } },
  [NOTES_OP.GET]: { safe: true, run: async (args, ctx) => {
    const { id, startLine, endLine } = noteToolArgs.GET.parse(args);
    const start = startLine ?? 1;
    if (endLine !== undefined && endLine < start) throw new Error('endLine must be at least startLine');
    const note = await getRootNotes().getForAgent(requireBoardProject(ctx), id);
    if (!note) throw new Error('Note not found');
    if (startLine === undefined && endLine === undefined) return note;
    // Retain line endings in the selected section, including CRLF.
    const lines = note.body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    return { ...note, body: lines.slice(start - 1, endLine).join(''), startLine: start, totalLines: lines.length };
  } },
  [NOTES_OP.CREATE]: { safe: false, run: async (args, ctx) => {
    const { category = 'note', ...fields } = noteToolArgs.CREATE.parse(args);
    return getRootNotes().createAgent(requireNoteAuthor(ctx), { ...fields, category }, () => liveNotesActor(ctx));
  } },
  [NOTES_OP.UPDATE]: { safe: false, run: async (args, ctx) => {
    const { id, ...patch } = noteToolArgs.UPDATE.parse(args);
    const { projectId } = requireNoteAuthor(ctx);
    const result = await getRootNotes().update(projectId, id, patch, () => liveNotesActor(ctx));
    if (!result) throw new Error('Note not found');
    return result;
  } },
  [A.OP.LIST]: { safe: true, run: async (args, ctx) => {
    taskToolArgs.LIST.strict().parse(args);
    const { api, caller } = taskCaller(ctx); return api.list(caller);
  } },
  [A.OP.CANDIDATES]: { safe: true, run: async (args, ctx) => {
    const { taskId } = taskToolArgs.CANDIDATES.strict().parse(args);
    const { api, caller } = taskCaller(ctx); return api.candidates(caller, taskId);
  } },
  [A.OP.ATTACH]: { safe: false, run: async (args, ctx) => {
    const input = taskToolArgs.ATTACH.strict().parse(withoutLegacyWorktreeFiles(args));
    const { api, caller, active } = taskCaller(ctx);
    if (input.content && api.needsConsent(caller, input.taskId, input)) {
      const selection = await selectDelegationTarget(ctx, input, input.taskId);
      if (selection.cancelled) return selection;
    }
    return api.attach(caller, input.taskId, input, input.content, active, input);
  } },
  [A.OP.CREATE]: { safe: false, run: async (args, ctx) => {
    const input = taskToolArgs.CREATE.strict().parse(withoutLegacyWorktreeFiles(args));
    const { api, caller, active } = taskCaller(ctx);
    return api.create(caller, input.taskId, input.branch, input.content, active, { model: input.model, effort: input.effort }, input.provider, input.profile, input);
  } },
  [NOTE_ASSIGNMENT.OP.CHANGE]: { safe: false, run: async (args, ctx) => {
    const { api, caller, active } = taskCaller(ctx);
    return api.changeNoteAssignment(caller.projectId, noteAssignmentActionSchema.parse(args), caller, active);
  } },
  [A.OP.MERGE]: { safe: false, run: async (args, ctx) => {
    const { taskId, delegationId } = taskToolArgs.MERGE.strict().parse(args);
    const { api, caller, active } = taskCaller(ctx); return api.integrate(caller, taskId, delegationId, 'merge', active);
  } },
  [A.OP.CLOSE]: { safe: false, run: async (args, ctx) => {
    const { taskId, delegationId } = taskToolArgs.CLOSE.strict().parse(args);
    const { api, caller, active } = taskCaller(ctx); return api.integrate(caller, taskId, delegationId, 'close', active);
  } },
  [D.OP.SELECT]: { safe: false, run: async (args, ctx) => {
    exactDelegationArgs(args, []); return selectDelegationTarget(ctx);
  } },
  [D.OP.START]: { safe: false, run: async (args, ctx) => {
    args = withoutLegacyWorktreeFiles(args);
    exactDelegationArgs(args, ['projectId', 'agentViewId', 'content']);
    const { api, caller, active } = taskCaller(ctx);
    return api.attach(caller, undefined, { projectId: delegationText(args.projectId), agentViewId: delegationText(args.agentViewId) }, delegationText(args.content), active);
  } },
  [D.OP.SEND]: { safe: false, run: async (args, ctx) => {
    args = withoutLegacyWorktreeFiles(args);
    exactDelegationArgs(args, ['delegationId', 'content', 'workNote', 'referenceNotes']);
    const r = requireDelegationRuntime();
    const selection = workNoteSelectionSchema.parse(args);
    return r.service.send(r.caller(ctx), delegationText(args.delegationId), delegationText(args.content), selection, () => {
      r.caller(ctx);
      return ctx.isActive?.() ?? true;
    });
  } },
  [D.OP.CANCEL]: { safe: false, run: async (args, ctx) => {
    exactDelegationArgs(args, ['delegationId', 'workId']);
    const r = requireDelegationRuntime();
    return r.service.cancelWork(r.caller(ctx), delegationText(args.delegationId), delegationText(args.workId));
  } },
  [D.OP.STATUS]: { safe: true, run: async (args, ctx) => {
    exactDelegationArgs(args, ['delegationId']); const r = requireDelegationRuntime();
    return r.service.status(r.caller(ctx), args.delegationId === undefined ? undefined : delegationText(args.delegationId));
  } },
  [D.OP.PROGRESS]: { safe: false, run: async (args, ctx) => {
    exactDelegationArgs(args, ['delegationId', 'content']); const r = requireDelegationRuntime();
    r.service.progress(r.caller(ctx), delegationText(args.delegationId), delegationText(args.content)); return { updated: true };
  } },
  [D.OP.LIST]: { safe: true, run: async (args, ctx) => {
    exactDelegationArgs(args, ['readyOnly']); const r = requireDelegationRuntime();
    if (args.readyOnly !== undefined && typeof args.readyOnly !== 'boolean') throw new Error('Invalid readyOnly');
    return r.service.listReports(r.caller(ctx), args.readyOnly === true);
  } },
  [D.OP.GET]: { safe: true, run: async (args, ctx) => {
    exactDelegationArgs(args, ['reportId']); const r = requireDelegationRuntime();
    return r.service.getReport(r.caller(ctx), delegationText(args.reportId));
  } },
  [D.OP.CONSUME]: { safe: false, run: async (args, ctx) => {
    exactDelegationArgs(args, ['reportId']); const r = requireDelegationRuntime();
    return r.service.consumeReport(r.caller(ctx), delegationText(args.reportId));
  } },
  [D.OP.RESULT]: { safe: false, run: async (args, ctx) => {
    exactDelegationArgs(args, ['delegationId', 'content', 'workId', 'workNoteRevision']);
    const r = requireDelegationRuntime();
    const delegationId = delegationText(args.delegationId);
    const workId = args.workId === undefined ? undefined : delegationText(args.workId);
    const workNoteRevision = args.workNoteRevision;
    if (workNoteRevision !== undefined && (typeof workNoteRevision !== 'number' || !Number.isSafeInteger(workNoteRevision) || workNoteRevision < 1)) {
      throw new Error('Work Note revision must be a positive integer');
    }
    const content = delegationText(args.content);
    return getRootNotes().submitWithNote(() => {
      if (ctx.isActive?.() === false) throw new Error('Inactive Agent channel');
      return r.caller(ctx);
    }, { delegationId, workId, workNoteRevision }, caller => {
      r.service.submit(caller, delegationId, content, workId);
      return { submitted: true };
    });
  } },
  // Internal bootstrap only: intentionally absent from model-facing tool specs.
  [SHELF_MCP.AUTHORIZE]: {
    safe: true,
    run: async (args, ctx) => {
      if (!ctx.projectId || !getProjectsRepository().get(ctx.projectId)) throw new Error('Shelf MCP authorization requires a live Project context');
      if (!ctx.agentSessionId) throw new Error('Shelf MCP authorization requires an Agent session context');
      if (Object.keys(args).some(key => key !== 'endpointId') || !isShelfMcpEndpointId(args.endpointId)) {
        throw new Error('Invalid Shelf MCP authorization arguments');
      }
      return shelfMcpAuthority.authorize(ctx.projectId, ctx.agentSessionId, args.endpointId);
    },
  },
  'app_skill.list': {
    safe: true,
    run: async () => ({ skills: await listSkills() }),
  },
  [SKILL_READ_OP.GET]: {
    safe: true,
    run: async (args) => {
      const names = skillReadBatchItems(args, 'name', 'names');
      if (names) return readSkillBatch(names, readSkillMain);
      return readSkillMain(typeof args.name === 'string' ? args.name.trim() : '');
    },
  },
  [SKILL_READ_OP.READ_FILE]: {
    safe: true,
    run: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw new Error(`${SKILL_READ_OP.READ_FILE} requires a "name"`);
      const paths = skillReadBatchItems(args, 'path', 'paths');
      let skill: ReturnType<typeof getSkill> | undefined;
      const read = async (filePath: string) => {
        if (!filePath) throw new Error(`${SKILL_READ_OP.READ_FILE} requires a "path"`);
        if (await (skill ??= getSkill(name)) === null) throw new SkillReadError('skill not found', name);
        if (resolveAuxPath(name, filePath) === null) throw new SkillReadError('invalid or reserved skill file path', filePath);
        const content = await readSkillFile(name, filePath);
        if (content === null) throw new SkillReadError('file not found', filePath);
        return { name, path: filePath, content };
      };
      if (paths) return readSkillBatch(paths, read);
      return read(typeof args.path === 'string' ? args.path.trim() : '');
    },
  },
  'app_skill.write_file': {
    safe: false,
    run: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      const content = args.content;
      if (!name) throw new Error('app_skill.write_file requires a "name"');
      if (!filePath) throw new Error('app_skill.write_file requires a "path"');
      if (typeof content !== 'string') throw new Error('app_skill.write_file requires "content" (a string)');
      // Aux files cannot bootstrap a skill — identity comes only from SKILL.md.
      if (await getSkill(name) === null) throw new Error(`skill not found: ${name} (use create_app_skill to make a new one)`);
      // Lock = the user's hard "agent, hands off this whole skill" — covers aux
      // files too, enforced here so it holds under bypass permission mode.
      if (isSkillLocked(name)) throw new Error(`skill '${name}' is locked against agent edits; unlock it in the Skills panel`);
      const res = await writeSkillFile(name, filePath, content, agentSkillMutationGuard(name));
      if (!res.ok) throw new Error(res.error ?? 'failed to write skill file');
      onSkillsChanged();
      return { name, path: filePath };
    },
  },
  'app_skill.delete_file': {
    safe: false,
    run: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const filePath = typeof args.path === 'string' ? args.path.trim() : '';
      if (!name) throw new Error('app_skill.delete_file requires a "name"');
      if (!filePath) throw new Error('app_skill.delete_file requires a "path"');
      if (await getSkill(name) === null) throw new Error(`skill not found: ${name}`);
      if (isSkillLocked(name)) throw new Error(`skill '${name}' is locked against agent edits; unlock it in the Skills panel`);
      // SKILL.md / .locked are reserved in resolveAuxPath → can never be deleted
      // here, so this op can never orphan a skill's SKILL.md.
      const res = await deleteSkillFile(name, filePath, agentSkillMutationGuard(name));
      if (!res.ok) throw new Error(res.error ?? 'failed to delete skill file');
      onSkillsChanged();
      return { name, path: filePath };
    },
  },
  'app_skill.create': {
    safe: false, // mutation — gated by the tool permission prompt
    run: async (args) => {
      const content = typeof args.content === 'string' ? args.content : '';
      if (!content.trim()) throw new Error('app_skill.create requires "content" (a full SKILL.md)');
      const { name, warnings } = validateSkillMcpContent(content);
      await importSkillFiles(name, new Map([[SKILL_MAIN_FILE, { contents: Buffer.from(content), executable: false }]]), []);
      onSkillsChanged();
      return warnings.length ? { name, warnings } : { name };
    },
  },
  [WEB_DOWNLOAD.op]: { safe: false, run: browserDownload },
  'web.fetch': {
    // The per-(project,origin) gate lives HERE — the single provider-agnostic
    // choke point both Claude and Copilot funnel through (so behaviour is
    // identical, and bypass mode is gated automatically because the tool still
    // executes this). A granted origin runs with no prompt; an un-granted one
    // raises a generic web-permission popup (decoupled from the agent timeline).
    safe: false,
    run: async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url : '';
      if (!url) throw new Error('web.fetch requires a "url"');
      const projectId = ctx.projectId;
      if (!projectId) throw new Error('web.fetch requires a project context');
      const parsed = parseHttpOrigin(url);
      if (!parsed) throw new Error(`web.fetch: invalid or non-http(s) URL: ${url}`);
      const method = typeof args.method === 'string' ? args.method : undefined;

      if (!isGranted(projectId, parsed.origin)) {
        const decision = await requestWebPermission({
          projectId,
          origin: parsed.origin,
          registrableDomain: parsed.registrableDomain,
          method: method ?? 'GET',
        }, ctx.agentTabId, ctx.isActive);
        if (decision === 'deny' || ctx.isActive?.() === false) {
          throw new Error(`web.fetch denied by user for ${parsed.origin}`);
        }
        if (decision === 'always') grant(projectId, parsed.origin);
      }

      const headers = (args.headers && typeof args.headers === 'object')
        ? (args.headers as Record<string, string>) : undefined;
      const body = typeof args.body === 'string' ? args.body : undefined;
      // Return the raw {status, headers, body}. No auth/expiry interpretation —
      // the agent/user judges from the actual response (a login page or 401/400
      // is not reliably distinguishable from real data on the wire).
      return await webFetch({ url, method, headers, body });
    },
  },
  'web.open': {
    // Open a visible Web tab for the user to log in. Carries its OWN per-call
    // confirm popup (browser-open.ts) — Open/Deny only, never remembered, so a
    // single approval can't enable background opens. safe:false + the provider
    // skips the SDK tool prompt (canUseTool/skipPermission), so this gate is the
    // single choke point (runs even in bypass mode — the tool still executes).
    safe: false,
    run: async (args, ctx) => {
      const url = typeof args.url === 'string' ? args.url : '';
      if (!url) throw new Error('web.open requires a "url"');
      const projectId = ctx.projectId;
      if (!projectId) throw new Error('web.open requires a project context');
      const parsed = parseHttpOrigin(url);
      if (!parsed) throw new Error(`web.open: invalid or non-http(s) URL: ${url}`);
      // Agent-supplied, non-authoritative — trimmed + length-capped so a runaway
      // string can't blow up the popup; shown as context, never trusted.
      const rawReason = typeof args.reason === 'string' ? args.reason.trim() : '';
      const reason = rawReason ? rawReason.slice(0, 300) : undefined;

      const decision = await requestBrowserOpen({
        projectId,
        url,
        origin: parsed.origin,
        registrableDomain: parsed.registrableDomain,
        reason,
      }, ctx.agentTabId, ctx.isActive);
      if (decision === 'deny' || ctx.isActive?.() === false) {
        // Fail-loud: the agent must know not to retry (no silent swallow).
        throw new Error(`browser_open denied by user for ${parsed.origin}`);
      }

      openWebTab(projectId, url);
      return { opened: true, url: parsed.origin,
        message: `Opened ${url} in a Web tab. Ask the user to log in there, then retry browser_fetch.` };
    },
  },
  // Worktree lifecycle mutations remain user-initiated UI. These proposal ops
  // only open the relevant UI, so the human still reviews and commits Create /
  // Finish; neither op runs git or creates/removes a worktree.
  [WORKTREE_PROPOSE_CREATE_OP]: {
    safe: false,
    run: async (args, ctx) => {
      const projectId = ctx.projectId;
      if (!projectId) throw new Error(`${WORKTREE_PROPOSE_CREATE_OP} requires a project context`);
      const project = getProjectsRepository().get(projectId);
      if (!project) throw new Error(`project not found: ${projectId}`);
      if (project.parentProjectId) throw new Error(NESTED_WORKTREE_CREATE_ERROR);
      withoutLegacyWorktreeFiles(args);
      const agent = validateWorktreeAgent(args.agent, import.meta.env.DEV);
      const win = getMainWindow();
      if (!win || win.isDestroyed()) throw new Error('cannot open New Worktree dialog: no application window');
      const branch = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined;
      const workNotes = workNoteSelectionSchema.parse(args);
      const sourceAgentSessionId = ctx.agentViewId;
      if (sourceAgentSessionId && !project.agentViews?.[sourceAgentSessionId]) {
        throw new Error(`Worktree proposal source Agent View not found: ${sourceAgentSessionId}`);
      }
      win.webContents.send(IPC.WORKTREE_PROPOSE_CREATE, { projectId, ...(branch ? { branch } : {}), ...workNotes, ...(agent ? { agent } : {}),
        ...(sourceAgentSessionId ? { sourceAgentSessionId } : {}) });
      return {
        opened: true,
        ...(branch ? { branch } : {}),
        ...workNotes,
        ...(agent ? { agent } : {}),
        message: 'The user must confirm Create. When Autopilot is selected, Shelf delivers the selected notes once to the ready child. Stay in the parent to coordinate other tasks; do not send a duplicate first task.',
      };
    },
  },
  [M.OP]: {
    safe: false,
    run: async (args, ctx) => {
      if (ctx.projectId && ctx.agentViewId && requireDelegationRuntime().service.isAutopilotWorker({
        projectId: ctx.projectId, agentViewId: ctx.agentViewId,
      })) throw new Error('This worker is managed by Autopilot. Ask the parent to merge under its Autopilot permissions. Merge using the Shelf UI is also available.');
      const result = await mergeWorktreeProject(ctx.projectId, typeof args.targetBranch === 'string' ? args.targetBranch : '', ctx.isActive);
      if (result.outcome !== M.OUTCOME.MERGED) throw new WorktreeMergeFailure(result);
      return result;
    },
  },
  'worktree.propose_finish': {
    safe: false,
    run: async (_args, ctx) => {
      const projectId = ctx.projectId;
      if (!projectId) throw new Error('worktree.propose_finish requires a project context');
      const project = getProjectsRepository().get(projectId);
      if (!project) throw new Error(`project not found: ${projectId}`);
      if (isWorktreeUnavailable(project)) {
        throw new Error(project.longTermWorktree
          ? 'Worktree is unavailable. Rescan project worktrees in Shelf. To remove the Shelf project, select Turn off Long-term worktree first.'
          : 'Worktree is unavailable; rescan or remove it in Shelf');
      }
      if (!project.parentProjectId) throw new Error(`${project.name} is not a worktree — nothing to finish`);
      const win = getMainWindow();
      if (!win || win.isDestroyed()) throw new Error('cannot open Finish Worktree gate: no application window');
      win.webContents.send(IPC.WORKTREE_PROPOSE_FINISH, { projectId });
      const message = project.longTermWorktree
        ? 'Opened the Finish Worktree gate with Only merge locked on. The user must review the target and press Finish. A successful merge keeps this long-term worktree, branch and Shelf project.'
        : 'Opened the Finish Worktree gate. The user must review and press Finish.';
      return { opened: true, message };
    },
  },
  'app_skill.update': {
    safe: false,
    run: async (args) => {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      const content = typeof args.content === 'string' ? args.content : '';
      if (!name) throw new Error('app_skill.update requires a "name"');
      if (!content.trim()) throw new Error('app_skill.update requires "content" (a full SKILL.md)');
      const guard = agentSkillMutationGuard(name);
      await guard();
      const { warnings } = validateSkillMcpContent(content);
      const res = await updateSkill(name, content, guard);
      if (!res.ok) throw new Error(res.error ?? 'failed to update skill');
      onSkillsChanged();
      return warnings.length ? { name: res.name, warnings } : { name: res.name };
    },
  },
};

/** True iff `op` is a known safe (read-only) op — caller may skip confirmation. */
export function isSafeAppToolOp(op: string): boolean {
  return REGISTRY[op]?.safe === true;
}

/** True iff `op` is registered at all. */
export function isKnownAppToolOp(op: string): boolean {
  return op in REGISTRY;
}

/** Run an app-tool op. Never throws — failures come back as `{ ok:false, error }`. */
export async function handleAppTool(op: string, args: Record<string, unknown> = {}, ctx: AppToolContext = {}): Promise<AppToolResult> {
  if (ctx.consultationId && op !== CONSULTATION_OP.SUBMIT && op !== SHELF_MCP.AUTHORIZE
      && op !== NOTES_OP.LIST && op !== NOTES_OP.GET) {
    return { ok: false, error: 'Consultants can read Notes and submit their conclusions' };
  }
  const def = REGISTRY[op];
  if (!def) return { ok: false, error: `unknown app_tool op: ${op}` };
  try {
    if (ctx.consultationId) consultationTools().authorizeConsultant(ctx);
    return { ok: true, data: await def.run(args, ctx) };
  } catch (err: any) {
    if (err instanceof WorktreeMergeFailure) return { ok: false, error: err.message, data: err.result };
    if ((Object.values(D.OP) as string[]).includes(op)) {
      log.warn('agent-delegation', `op=${op} projectId=${ctx.projectId} viewId=${ctx.agentViewId} delegationId=${args.delegationId ?? '-'}: ${err?.message ?? String(err)}`);
    }
    return { ok: false, error: err?.message ?? String(err) };
  }
}
