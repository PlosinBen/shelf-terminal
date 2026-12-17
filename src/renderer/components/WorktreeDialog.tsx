import type { RootMarkdownNoteSummary } from '@shared/markdown-note';
import { WorkNotePicker } from './WorkNotePicker';
import { noteAssignmentApi, useNoteAssignments, workNotePrefill, type NoteAssignment, type WorkNoteSelection } from './note-assignments';
import { selectAgentProfile } from '@shared/agent-profiles';
import { reportWorktreeError } from '../worktree-agent-input';
import { AutopilotGrants } from './agent/AutopilotGrants';
import { autopilotTargetIssue, readAutopilotBranches, type AutopilotBranches } from './agent/autopilot-branches';
import { developmentGrants, WORKTREE_STARTUP_MESSAGE } from '@shared/autopilot';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useStore, getProjectById, projectDisplayLabel } from '../store';
import { on, emit, emitAddProject, Events } from '../events';
import { setDelegationError, useDelegations } from '../delegationStore';
import { debugLog } from '../debugLog';
import { buildWorktreeChildConfig } from '../worktree-child-config';
import { normalizeWorktreeStartup, resolveWorktreeAgentSource, WORKTREE_AGENT_SOURCE_REQUIRED, WORKTREE_STARTUP_REQUIRED, type WorktreeCreatePrefill } from '@shared/worktree-child-config';
import { normalizeWorktreePrefillNotePaths } from '../worktree-prefill';
import type { AgentProvider, FeatureNoteInfo } from '@shared/types';
import type { Project } from '@shared/projects';
import { ANTIGRAVITY_PROVIDER, projectAgentProviderEntries } from '@shared/agent-providers';
import { WORKTREE_PREF_KEYS, unavailableWorktreePrefs, type WorktreePrefKey, type WorktreePrefsDraft, type WorktreePrefsOptions } from '@shared/worktree-agent-prefs';
import { ShelfModalSurface } from './ShelfModalSurface';
import { dismissOnBackdrop } from '../utils/renderer-overlay';
import { tabFieldScope } from '../utils/workspace-tab';

function validateWorkNoteSelection(selection: WorkNoteSelection, notes: RootMarkdownNoteSummary[], assignments: NoteAssignment[]) {
  const { workNote, referenceNotes = [] } = selection;
  if (!workNote) return 'Select an Active Work Note.';
  const ids = [workNote, ...referenceNotes].map(note => note.id);
  if (new Set(ids).size !== ids.length) return 'Select each Note only once.';
  for (const snapshot of [workNote, ...referenceNotes]) {
    const note = notes.find(row => row.id === snapshot.id);
    if (!note || note.revision !== snapshot.revision) return 'A selected Note changed. Review the current selection.';
    if (snapshot === workNote && (note.isDone || assignments.some(item => item.noteId === note.id))) {
      return 'The Work Note is unavailable for this worker. Select an unassigned Active Note.';
    }
  }
  return null;
}

function featureNoteFilename(path: string): string {
  return path.split('/').pop() ?? path;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function matchingCachedPreference(options: WorktreePrefsOptions | undefined, key: WorktreePrefKey, value: string | null | undefined) {
  const field = options?.[key];
  return value && field?.state === 'available' && field.options.some(option => option.value === value) ? value : undefined;
}

function reviewWorktreeOptions(details: HTMLDetailsElement | null) {
  if (!details) return;
  details.open = true;
  details.querySelector('summary')?.focus();
}

function logCreateFailure(input: {
  projectId: string;
  branch: string;
  baseCwd: string;
  worktreePath?: string;
  failedStep: string;
  error: string;
}) {
  debugLog('worktree-create', JSON.stringify({ operation: 'create', ...input }));
}

function buildCreateFailurePrompt(input: {
  branch: string;
  baseCwd: string;
  worktreePath?: string;
  migrationError?: string;
  rollbackError?: string;
  setupError?: string;
  createError?: string;
}) {
  const lines = [
    'The worktree create flow failed. Please inspect the repository/worktree state and repair it so I can retry Create.',
    '',
    `Branch: ${input.branch}`,
    `Base cwd: ${input.baseCwd}`,
    `Attempted worktree path: ${input.worktreePath ?? '(not returned)'}`,
  ];
  if (input.createError) lines.push('', `Create error:\n${input.createError}`);
  if (input.migrationError) lines.push('', `Migration error:\n${input.migrationError}`);
  if (input.rollbackError) lines.push('', `Rollback error:\n${input.rollbackError}`);
  if (input.setupError) lines.push('', `Setup error:\n${input.setupError}`);
  return lines.join('\n');
}

export function WorktreeDialog() {
  const { projects, settings } = useStore();
  const defaultMessage = settings.worktreeStartupText ?? WORKTREE_STARTUP_MESSAGE;
  const [startupText, setStartupText] = useState(defaultMessage);
  const [sendStartup, setSendStartup] = useState(true);
  const [taskGoal, setTaskGoal] = useState('');
  const [grants, setGrants] = useState(() => developmentGrants());
  const newNoteInFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [creating, setCreating] = useState(false);
  const [createRequiresRecovery, setCreateRequiresRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failurePrompt, setFailurePrompt] = useState<string | null>(null);
  // In-progress feature notes in the base repo, offered as the handoff seed. The
  // checked notes are migrated into the worktree before its agent boots.
  const [notes, setNotes] = useState<FeatureNoteInfo[]>([]);
  const [featureNoteDir, setFeatureNoteDir] = useState<string | null>(null);
  const [noteListError, setNoteListError] = useState<string | null>(null);
  const [selectedNotes, setSelectedNotes] = useState<Set<string>>(() => new Set());
  const [workNotes, setWorkNotes] = useState<WorkNoteSelection>({});
  const [legacyHandoff, setLegacyHandoff] = useState(false);
  const [rootNotes, setRootNotes] = useState<RootMarkdownNoteSummary[]>([]);
  const [addingWorkNote, setAddingWorkNote] = useState(false);
  const [rootNotesError, setRootNotesError] = useState('');
  const [notesReload, setNotesReload] = useState(0);
  const assignmentState = useNoteAssignments(open ? projectId ?? undefined : undefined);
  const refreshAssignments = assignmentState.refresh;
  const [parentViewId, setParentViewId] = useState<string>();
  const [autopilot, setAutopilot] = useState(false);
  const [lookup, setLookup] = useState<AutopilotBranches>({ status: 'loading' });
  const baseBranch = lookup.status === 'ready' ? lookup.branches.find(branch => branch.current)?.name : undefined;
  const [startupAgentProvider, setStartupAgentProvider] = useState<AgentProvider | ''>('');
  const [startupTerminal, setStartupTerminal] = useState(true);
  const [preferredSourceSessionId, setPreferredSourceSessionId] = useState<string>();
  const [sourceAgentSessionId, setSourceAgentSessionId] = useState<string>();
  const [prefsDraft, setPrefsDraft] = useState<WorktreePrefsDraft>({});
  const [prefsLookup, setPrefsLookup] = useState<{ scope: string; key: string; options: WorktreePrefsOptions }>();
  const project = projectId === null ? undefined : projects.find((p) => p.id === projectId);
  const providerUnavailable = !!startupAgentProvider && !projectAgentProviderEntries(project, import.meta.env.DEV).some(([id]) => id === startupAgentProvider);
  const requestedWorkNotes = !legacyHandoff && Boolean(workNotes.workNote || workNotes.referenceNotes?.length);
  const modernHandoff = (assignmentState.enabled || requestedWorkNotes) && !legacyHandoff;
  const useHandoff = !!parentViewId && !!startupAgentProvider && autopilot && (modernHandoff || selectedNotes.size > 0);
  const useWorkNote = useHandoff && modernHandoff;
  const workNoteIssue = useWorkNote && validateWorkNoteSelection(workNotes, rootNotes, assignmentState.assignments);
  const unavailableNotes = useWorkNote && (!assignmentState.enabled || assignmentState.pending || assignmentState.error || rootNotesError);
  const workNoteTargetMissing = autopilot && requestedWorkNotes && (!parentViewId || !startupAgentProvider);
  const owner = useDelegations().parents.find(p => p.parent.projectId === projectId && p.parent.agentViewId === parentViewId);
  const startupApplies = !!startupAgentProvider && (selectedNotes.size > 0 || useWorkNote);
  const invalidMessage = startupApplies && ((sendStartup && !startupText.trim()) || (useWorkNote && !sendStartup));
  const invalidGrants = useHandoff && !owner && !!autopilotTargetIssue(grants, lookup);
  const sources = Object.entries(project?.agentViews ?? {}).filter(([, view]) => view.provider === startupAgentProvider);
  const sourcePrefs = useHandoff && startupAgentProvider ? selectAgentProfile(settings.agentProfiles, 'worker', startupAgentProvider) : sourceAgentSessionId ? project?.agentViews[sourceAgentSessionId]?.prefs : undefined;
  const sourceModel = sourcePrefs?.model;
  const sourceEffort = useHandoff && prefsDraft.model !== undefined ? undefined : sourcePrefs?.effort;
  const draftModel = prefsDraft.model === undefined ? sourceModel : prefsDraft.model;
  const cachedOnly = startupAgentProvider === ANTIGRAVITY_PROVIDER;
  const cacheSourceId = cachedOnly ? sourceAgentSessionId : undefined;
  const prefsScope = JSON.stringify([projectId, startupAgentProvider, cacheSourceId]);
  const prefsKey = JSON.stringify([prefsScope, draftModel ?? null]);
  const sourceError = startupAgentProvider && (sourceAgentSessionId
    ? !sources.some(([id]) => id === sourceAgentSessionId) : sources.length > 0)
    ? WORKTREE_AGENT_SOURCE_REQUIRED : null;
  const startupSelectionError = providerUnavailable
    ? 'This Agent provider is unavailable under Allowed Agent Providers.'
    : !startupAgentProvider && !startupTerminal ? WORKTREE_STARTUP_REQUIRED : null;
  const inputRef = useRef<HTMLInputElement>(null);
  const workNoteRef = useRef<HTMLDivElement>(null);
  const focusWorkNote = useRef(false);
  const permissionsRef = useRef<HTMLDetailsElement>(null);
  const startupMessageRef = useRef<HTMLDetailsElement>(null);
  const createInFlight = useRef(false);
  const requestGenerationRef = useRef(0);

  const loadBranches = useCallback(async (project: Project, generation: number) => {
    setLookup({ status: 'loading' });
    const result = await readAutopilotBranches(project);
    if (requestGenerationRef.current !== generation) return;
    setLookup(result);
    if (result.status === 'ready') {
      const target = result.branches.find(branch => branch.current)?.name;
      if (target) setGrants(current => current.target ? current : { ...current, target });
    }
  }, []);

  useEffect(() => {
    const off = on(Events.CREATE_WORKTREE, (targetProjectId: string, prefill?: WorktreeCreatePrefill) => {
      if (createInFlight.current || newNoteInFlight.current) return;
      const requestGeneration = ++requestGenerationRef.current;
      const prefilledNotePaths = normalizeWorktreePrefillNotePaths(prefill?.notePaths);
      setProjectId(targetProjectId);
      const selection = workNotePrefill(prefill);
      setWorkNotes(selection);
      setLegacyHandoff(!selection.workNote && !selection.referenceNotes?.length && prefilledNotePaths.length > 0);
      setRootNotes([]);
      setAddingWorkNote(false);
      setRootNotesError('');
      setNotesReload(value => value + 1);
      focusWorkNote.current = false;
      setAutopilot(!!(prefill?.sourceAgentSessionId || selection.workNote || selection.referenceNotes?.length));
      setStartupText(defaultMessage);
      setSendStartup(selection.workNote || selection.referenceNotes?.length ? true : settings.worktreeStartupEnabled ?? true);
      setTaskGoal('');
      setGrants(developmentGrants());
      setOpen(true);
      setInput(prefill?.branch ?? '');
      setError(null);
      setFailurePrompt(null);
      setCreateRequiresRecovery(false);
      setNotes([]);
      setFeatureNoteDir(null);
      setNoteListError(null);
      setSelectedNotes(new Set());
      setLookup({ status: 'loading' });
      setStartupAgentProvider(prefill?.agent ?? '');
      setStartupTerminal(true);
      setPrefsDraft({});
      setPrefsLookup(undefined);

      // Fetch the base repo's in-progress notes for the picker. Pre-select when
      // there's exactly one (the common case: one feature under discussion);
      // otherwise default to none so the user chooses deliberately.
      const proj = projects.find((p) => p.id === targetProjectId);
      const activeTab = proj?.tabs[proj.activeTabIndex];
      const preferred = prefill?.sourceAgentSessionId ?? (activeTab?.type === 'agent' ? activeTab.sessionId : undefined);
      setParentViewId(preferred);
      setPreferredSourceSessionId(preferred);
      setSourceAgentSessionId(proj && prefill?.agent ? resolveWorktreeAgentSource(proj, prefill.agent, preferred) : undefined);
      if (proj) {
        const configuredDir = proj.featureNoteDir;
        setFeatureNoteDir(configuredDir ?? null);
        void loadBranches(proj, requestGeneration);
        if (configuredDir) {
          window.shelfApi.git
            .listFeatureNotes(proj.connection, proj.cwd, configuredDir)
            .then((result) => {
              if (requestGenerationRef.current !== requestGeneration) return;
              if (!result.ok) {
                setNoteListError(result.error);
                return;
              }
              setNotes(result.notes);
              const availablePaths = new Set(result.notes.map((note) => note.path));
              const selectedPrefills = prefilledNotePaths.filter((path) => availablePaths.has(path));
              if (selectedPrefills.length > 0) {
                setSelectedNotes(new Set(selectedPrefills));
              } else if (prefilledNotePaths.length === 0 && result.notes.length === 1 && !noteAssignmentApi().noteAssignments) {
                setSelectedNotes(new Set([result.notes[0].path]));
              }
            })
            .catch((err) => {
              if (requestGenerationRef.current === requestGeneration) setNoteListError(errorText(err));
            });
        }
      }
    });
    return () => { off(); };
  }, [projects, defaultMessage, settings.worktreeStartupEnabled, loadBranches]);

  useEffect(() => {
    if (!open || !projectId || !assignmentState.enabled) return;
    let generation = 0;
    const load = async () => {
      const request = ++generation;
      try {
        const rows = await window.shelfApi.notes.listRoot(projectId);
        if (request === generation) { setRootNotes(rows); setRootNotesError(''); }
      } catch (failure) {
        if (request === generation) setRootNotesError(errorText(failure));
      }
    };
    void load();
    const unsubscribe = window.shelfApi.notes.onChanged(load);
    return () => { ++generation; unsubscribe(); };
  }, [open, projectId, assignmentState.enabled, notesReload]);

  useEffect(() => {
    if (!open || creating) return;
    const frame = requestAnimationFrame(() => {
      if (focusWorkNote.current) {
        focusWorkNote.current = false;
        workNoteRef.current?.focus();
      } else inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, creating]);

  useEffect(() => {
    if (!open || !projectId || !startupAgentProvider || providerUnavailable) return;
    const requestId = crypto.randomUUID();
    let active = true;
    const setOptions = (options: WorktreePrefsOptions) => {
      if (active) setPrefsLookup({ scope: prefsScope, key: prefsKey, options });
    };
    window.shelfApi.worktree.queryPrefs({ requestId, projectId, provider: startupAgentProvider, sourceSessionId: cacheSourceId,
      draft: { model: draftModel ?? null } })
      .then(setOptions, () => setOptions(unavailableWorktreePrefs('Could not look up provider preferences.')));
    return () => {
      active = false;
      void window.shelfApi.worktree.cancelPrefs(requestId).catch(() => {});
    };
  }, [open, projectId, startupAgentProvider, cacheSourceId, draftModel, prefsScope, prefsKey, providerUnavailable]);

  const currentOptions = prefsLookup?.key === prefsKey ? prefsLookup.options : undefined;
  const waitingForCachedPrefs = cachedOnly && !currentOptions;

  const handleCreate = useCallback(async () => {
    const branch = input.trim();
    if (!branch || projectId === null || createInFlight.current || createRequiresRecovery || sourceError || invalidMessage || invalidGrants || waitingForCachedPrefs || providerUnavailable || workNoteIssue || unavailableNotes || addingWorkNote || workNoteTargetMissing) return;

    const proj = projects.find((p) => p.id === projectId);
    if (!proj) return;

    let startup;
    try {
      startup = normalizeWorktreeStartup({
        startupAgentProvider: startupAgentProvider || undefined, startupTerminal,
      }, import.meta.env.DEV);
    } catch (err) {
      setError(errorText(err));
      debugLog('worktree-create', `projectId=${projectId} invalid startup: ${errorText(err)}`);
      return;
    }
    createInFlight.current = true;
    setCreating(true);
    setError(null);
    setFailurePrompt(null);
    const { connection, cwd } = proj;

    let lifecycleStarted = false;
    let checkoutMayExist = false;
    let failedStep = 'lifecycle';
    let worktreePath: string | undefined;
    let created = false;
    try {
      if (useWorkNote) {
        const notesApi = noteAssignmentApi();
        try {
          const [latest, assignments] = await Promise.all([
            window.shelfApi.notes.listRoot(proj.id), notesApi.noteAssignments!(proj.id),
          ]);
          const conflict = validateWorkNoteSelection(workNotes, latest, assignments);
          if (conflict) throw new Error(conflict);
        } catch (failure) {
          setError(errorText(failure));
          setNotesReload(value => value + 1);
          refreshAssignments();
          focusWorkNote.current = true;
          return;
        }
      }
      await window.shelfApi.worktree.lifecycle(proj.id, true);
      lifecycleStarted = true;
    let agentSnapshotId: string | undefined;
    if (startupAgentProvider) {
      failedStep = 'snapshotPrefs';
      const draft = { ...prefsDraft };
      for (const key of WORKTREE_PREF_KEYS) {
        if (cachedOnly) {
          const inherited = key === 'model' ? sourceModel : sourceEffort;
          const choice = draft[key] === undefined ? inherited : draft[key];
          draft[key] = matchingCachedPreference(currentOptions, key, choice) ?? null;
          continue;
        }
        const options = currentOptions?.[key];
        if (!useHandoff && options && options.state !== 'available' && draft[key] === undefined) draft[key] = null;
      }
      agentSnapshotId = await window.shelfApi.worktree.snapshotPrefs(proj.id, startupAgentProvider, sourceAgentSessionId, draft, useHandoff);
    }
    // 1. Create the worktree (captures the parent's baseBranch atomically).
    failedStep = 'worktreeAdd';
    checkoutMayExist = true;
    const result = await window.shelfApi.git.worktreeAdd(connection, cwd, branch, true, startup, proj.id);
    worktreePath = result.path;
    if (!result.ok || !result.path) {
      checkoutMayExist = result.ok || !!worktreePath;
      const createError = result.error ?? 'Failed to create worktree';
      logCreateFailure({
        projectId: proj.id,
        branch,
        baseCwd: cwd,
        worktreePath: result.path,
        failedStep: 'worktreeAdd',
        error: createError,
      });
      setError(createError);
      setFailurePrompt(buildCreateFailurePrompt({ branch, baseCwd: cwd, worktreePath: result.path, createError }));
      return;
    }

    // 2. Migrate the picked note BEFORE the sub-project (and its agent) exists, so
    //    the fresh agent boots with it in place. Fail-loud + roll back the just-
    //    created worktree rather than booting a broken one.
    const selectedNotePaths = Array.from(selectedNotes);
    if (selectedNotePaths.length > 0) {
      failedStep = 'migrateNote';
      const mig = await window.shelfApi.git.migrateNote(connection, cwd, result.path, selectedNotePaths);
      if (!mig.ok) {
        const migrationError = mig.error ?? 'Failed to migrate feature notes';
        logCreateFailure({
          projectId: proj.id,
          branch,
          baseCwd: cwd,
          worktreePath: result.path,
          failedStep: 'migrateNote',
          error: migrationError,
        });
        const rollback = await window.shelfApi.git.worktreeRemove(connection, cwd, result.path)
          .catch(error => ({ ok: false, error: errorText(error) }));
        checkoutMayExist = !rollback.ok;
        const rollbackError = rollback.ok ? undefined : (rollback.error ?? 'Failed to remove worktree after note migration failure');
        if (rollbackError) {
          logCreateFailure({
            projectId: proj.id,
            branch,
            baseCwd: cwd,
            worktreePath: result.path,
            failedStep: 'rollbackWorktreeRemove',
            error: rollbackError,
          });
        }
        const fullError = rollbackError
          ? `Failed to migrate feature notes:\n\n${migrationError}\n\nRollback also failed:\n\n${rollbackError}`
          : `Failed to migrate feature notes:\n\n${migrationError}`;
        setError(fullError);
        setFailurePrompt(buildCreateFailurePrompt({
          branch,
          baseCwd: cwd,
          worktreePath: result.path,
          migrationError,
          rollbackError,
        }));
        return;
      }
    }

    // 3. Persist the child project before auto-connect.
    try {
      const childInput = buildWorktreeChildConfig(proj, {
        cwd: result.path,
        worktreeBranch: branch,
        baseBranch: result.baseBranch,
        ...startup,
        agentSnapshotId,
      });
      const childProject = await new Promise<Project>((resolve, reject) => {
        emitAddProject(childInput, (settled) => {
          if (settled.ok) resolve(settled.project);
          else reject(settled.error);
        }, useHandoff);
      });
      if (!getProjectById(proj.id) || !getProjectById(childProject.id)) {
        throw new Error('The worktree project or its parent was removed before auto-connect');
      }
      if (useHandoff && parentViewId) {
        try {
          await window.shelfApi.delegation.handoff({
            parent: { projectId: proj.id, agentViewId: parentViewId },
            childProjectId: childProject.id,
            notePaths: selectedNotePaths, startupText: sendStartup ? startupText : null,
            grants: owner ? undefined : grants, goal: taskGoal.trim() || branch,
            ...(useWorkNote ? workNotes : {}),
          });
        } catch (cause) {
          // The worktree and migrated notes already exist. Keep it usable as
          // an independent project and surface the failed handoff to the parent.
          const message = `Created ${branch}, but Autopilot could not start: ${errorText(cause)}`;
          setDelegationError(message);
          if (useWorkNote) {
            setError(message);
            emit(Events.AUTO_CONNECT_PROJECT, childProject.id);
            focusWorkNote.current = true;
            return;
          }
        }
      }
      if (!useHandoff && startupApplies && sendStartup) {
        try { await window.shelfApi.autopilot.startup(childProject.id, startupText, selectedNotePaths); }
        catch (cause) { setDelegationError('Could not register startup message: ' + errorText(cause)); }
      }
      emit(Events.AUTO_CONNECT_PROJECT, childProject.id);
    } catch (err) {
      const setupError = errorText(err);
      logCreateFailure({
        projectId: proj.id,
        branch,
        baseCwd: cwd,
        worktreePath: result.path,
        failedStep: 'setupChildProject',
        error: setupError,
      });
      setError(`Worktree was created, but setup failed:\n\n${setupError}`);
      setFailurePrompt(buildCreateFailurePrompt({ branch, baseCwd: cwd, worktreePath: result.path, setupError }));
      return;
    }

    // 4. Auto-connect the fresh worktree so its agent boots (and, with a note
    //    seeded, has context to read). Deterministic post-store connect lives in
    //    App, keyed on the store — avoids the bus handlers' stale-projects closure.
    created = true;
    } catch (error) {
      setError(errorText(error));
      logCreateFailure({ projectId: proj.id, branch, baseCwd: cwd, worktreePath, failedStep, error: errorText(error) });
      if (checkoutMayExist) {
        setFailurePrompt(buildCreateFailurePrompt({ branch, baseCwd: cwd, worktreePath, createError: errorText(error) }));
      }
    } finally {
      if (lifecycleStarted) {
        try { await window.shelfApi.worktree.lifecycle(proj.id, false); }
        catch (error) {
          created = false;
          const releaseError = `Could not release the worktree operation:\n\n${errorText(error)}`;
          setError(current => current ? `${current}\n\n${releaseError}` : releaseError);
          logCreateFailure({ projectId: proj.id, branch, baseCwd: cwd, worktreePath, failedStep: 'releaseLifecycle', error: errorText(error) });
        }
      }
      if (created) setOpen(false);
      else setCreateRequiresRecovery(checkoutMayExist);
      createInFlight.current = false;
      setCreating(false);
    }

  }, [input, projectId, projects, startupApplies, sendStartup, startupText, taskGoal, grants, owner, invalidGrants, invalidMessage, useHandoff, parentViewId, createRequiresRecovery, selectedNotes, startupAgentProvider, startupTerminal, sourceAgentSessionId, sourceError, prefsDraft, currentOptions, cachedOnly, waitingForCachedPrefs, sourceModel, sourceEffort, providerUnavailable, useWorkNote, workNotes, workNoteIssue, unavailableNotes, refreshAssignments, addingWorkNote, workNoteTargetMissing]);

  const toggleSelectedNote = useCallback((path: string) => {
    setSelectedNotes((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const dismiss = () => {
    if (createInFlight.current || addingWorkNote) return;
    ++requestGenerationRef.current;
    setOpen(false);
  };

  if (!open) return null;

  const agentTabId = project?.tabs.find((t) => t.type === 'agent')?.id;

  const sendFailureToAgent = () => {
    if (createInFlight.current || !projectId || !agentTabId || !failurePrompt) return;
    try {
      reportWorktreeError(projectId, agentTabId, failurePrompt);
      dismiss();
    } catch (cause) {
      void window.shelfApi.dialog.warn('Cannot send message', String(cause));
    }
  };

  return (
    <ShelfModalSurface workspaceShortcuts label="New Worktree" initialFocus=".worktree-input" dismiss={dismiss}>
    <div className="settings-overlay" onMouseDown={e => dismissOnBackdrop(e, dismiss)}>
      <div className="worktree-dialog" aria-busy={creating} {...tabFieldScope}>
        <div className="settings-header">
          <span>New Worktree</span>
          <button className="settings-close" aria-label="Close New Worktree" onClick={dismiss} disabled={creating || addingWorkNote}>×</button>
        </div>
        <div className="worktree-dialog-body">
          {project && (
            <div className="project-requester">Requested by: {projectDisplayLabel(project)}</div>
          )}
          <div className="worktree-target">
            {project?.name ?? 'Unknown project'} @ {baseBranch ?? 'unknown branch'}
          </div>
          <label className="settings-label" htmlFor="worktree-branch">New branch name</label>
          <input
            id="worktree-branch"
            aria-describedby={error ? 'worktree-create-error' : undefined}
            ref={inputRef}
            className="worktree-input"
            type="text"
            placeholder="New branch name"
            value={input}
            onChange={(e) => { setInput(e.target.value); setError(null); setFailurePrompt(null); }}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleCreate();
              }
            }}
            disabled={creating}
            readOnly={createRequiresRecovery}
          />
          <label className="worktree-note-picker">
            <span className="worktree-note-picker-label">Agent view</span>
            <select
              className="worktree-select worktree-startup-tabs-override"
              value={startupAgentProvider}
              onChange={(e) => {
                const provider = e.target.value as AgentProvider | '';
                setStartupAgentProvider(provider);
                setPrefsDraft({});
                setPrefsLookup(undefined);
                setSourceAgentSessionId(project && provider ? resolveWorktreeAgentSource(project, provider, preferredSourceSessionId) : undefined);
                setError((current) => current === WORKTREE_STARTUP_REQUIRED ? null : current);
              }}
              disabled={creating || addingWorkNote}
            >
              <option value="">None</option>
              {providerUnavailable && <option value={startupAgentProvider} disabled>{startupAgentProvider} (unavailable)</option>}
              {projectAgentProviderEntries(project, import.meta.env.DEV).map(([id, meta]) => (
                <option key={id} value={id}>{meta.label}</option>
              ))}
            </select>
          </label>
          {startupAgentProvider && (sources.length > 0 ? (
            <label className="worktree-note-picker">
              <span className="worktree-note-picker-label">Copy Agent settings from</span>
              <select className="worktree-select" aria-label="Copy Agent settings from"
                value={sourceAgentSessionId ?? ''} disabled={creating}
                onChange={(e) => { setPrefsDraft({}); setSourceAgentSessionId(e.target.value || undefined); }}>
                <option value="" disabled>Select an Agent view</option>
                {sources.map(([id, view], index) => {
                  const label = project?.tabs.find(tab => tab.sessionId === id)?.label
                    ?? project?.defaultTabs.find(tab => tab.kind === 'agent' && tab.sessionId === id)?.name
                    ?? startupAgentProvider;
                  return <option key={id} value={id}>{label}{sources.length > 1 ? ` (${index + 1})` : ''} — {Object.values(view.prefs).join(', ') || 'Provider defaults'}</option>;
                })}
              </select>
            </label>
          ) : null)}
          {startupAgentProvider && WORKTREE_PREF_KEYS.map(key => {
            const label = key === 'model' ? 'Model' : 'Effort';
            const field = currentOptions?.[key]
              ?? (key === 'model' && prefsLookup?.scope === prefsScope ? prefsLookup.options.model : undefined);
            const available = field?.state === 'available';
            const draft = cachedOnly && prefsDraft[key] !== undefined
              ? matchingCachedPreference(currentOptions, key, prefsDraft[key]) ?? null : prefsDraft[key];
            const sourceValue = key === 'model' ? sourceModel : sourceEffort;
            const inherited = cachedOnly ? matchingCachedPreference(currentOptions, key, sourceValue) : sourceValue;
            const value = !useHandoff && !available && field && draft === undefined ? 'default'
              : draft === undefined && inherited ? 'inherit' : draft ? `value:${draft}` : 'default';
            return (
              <label className="worktree-note-picker" key={key}>
                <span className="worktree-note-picker-label">{label}</span>
                <select className="worktree-select" aria-label={label} value={value}
                  disabled={creating || (!available && !(useHandoff && inherited))}
                  onChange={event => {
                    const choice = event.target.value;
                    const selected = choice === 'inherit' ? undefined : choice === 'default' ? null : choice.slice('value:'.length);
                    setPrefsDraft(current => {
                      const next = { ...current };
                      if (selected === undefined) delete next[key];
                      else next[key] = selected;
                      if (key === 'model' && (selected === undefined ? inherited : selected) !== draftModel) next.effort = null;
                      return next;
                    });
                  }}>
                  <option value="default">Use provider default</option>
                  {inherited && <option value="inherit">{useHandoff ? 'Worker preference' : 'Inherit'} {inherited}</option>}
                  {available && field.options.map(option => (
                    <option key={option.value} value={`value:${option.value}`}>{option.displayName}</option>
                  ))}
                </select>
                <span className="worktree-note-empty" aria-live="polite">
                  {!field ? 'Checking provider options…' : !available ? field.reason
                    : key === 'effort' && draft === null ? 'Choose an effort for this model or use the provider default.' : ''}
                </span>
              </label>
            );
          })}
          {sourceError && <pre className="worktree-error-text" role="alert">{sourceError}</pre>}
          <label className="worktree-startup-terminal-row">
            <input
              className="worktree-startup-terminal"
              type="checkbox"
              checked={startupTerminal}
              onChange={(e) => { setStartupTerminal(e.target.checked); setError((current) => current === WORKTREE_STARTUP_REQUIRED ? null : current); }}
              disabled={creating}
            />
            <span>Terminal view</span>
          </label>
          {parentViewId && <label className="worktree-startup-terminal-row">
            <input type="checkbox" checked={useHandoff} disabled={creating || addingWorkNote || !startupAgentProvider || (!modernHandoff && !selectedNotes.size)}
              onChange={event => {
                setAutopilot(event.target.checked);
                if (event.target.checked && modernHandoff) setSendStartup(true);
              }} />
            <span>{modernHandoff ? 'Autopilot · Start development work from ' : 'Autopilot · delegate selected notes from '}{project?.tabs.find(tab => tab.sessionId === parentViewId)?.label ?? 'parent Agent'}</span>
          </label>}
          {workNoteTargetMissing && <div role="alert">A Parent and Worker Agent are required for Work Note dispatch. <button type="button"
            className="secondary-action" onClick={() => setAutopilot(false)}>Create without dispatch</button></div>}
          {useWorkNote && projectId && <div ref={workNoteRef} tabIndex={-1} className="worktree-note-picker">
            <WorkNotePicker key={requestGenerationRef.current} projectId={projectId} notes={rootNotes} assignments={assignmentState.assignments}
              selection={workNotes} onSavingChange={saving => { newNoteInFlight.current = saving; setAddingWorkNote(saving); }} disabled={creating || createRequiresRecovery || !!unavailableNotes}
              onChange={selection => { setWorkNotes(selection); setError(null); }}
              onAdded={note => setRootNotes(current => [note, ...current.filter(item => item.id !== note.id)])} />
            {!assignmentState.enabled && <div role="alert">Work Note assignments are unavailable in this window.</div>}
            {(assignmentState.error || rootNotesError) && <div role="alert">{assignmentState.error || rootNotesError} <button type="button" className="secondary-action"
              onClick={() => { setNotesReload(value => value + 1); refreshAssignments(); }}>Retry</button></div>}
            {workNoteIssue && <small>{workNoteIssue}</small>}
          </div>}
          {featureNoteDir && (
            <details open={!assignmentState.enabled || undefined} className="worktree-note-picker">
              <summary className="worktree-note-picker-label">
                Feature notes · Legacy files <code className="worktree-note-dir">{featureNoteDir}</code>
              </summary>
              {assignmentState.enabled && parentViewId && <label>
                <input type="checkbox" checked={legacyHandoff} disabled={creating || addingWorkNote}
                  onChange={event => setLegacyHandoff(event.target.checked)} />
                Use the legacy Autopilot handoff
              </label>}
              {noteListError ? (
                <pre className="worktree-error-text worktree-note-list-error">{noteListError}</pre>
              ) : notes.length === 0 ? (
                <span className="worktree-note-empty">No feature notes available</span>
              ) : (
                <div className="worktree-note-list">
                {notes.map((n) => {
                  const filename = featureNoteFilename(n.path);
                  const checked = selectedNotes.has(n.path);
                  return (
                    <label key={n.path} className="worktree-note-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelectedNote(n.path)}
                        disabled={creating}
                      />
                      <span className="worktree-note-row-main">
                        <span className="worktree-note-heading">
                          <span className="worktree-note-filename">{filename}</span>
                          {n.status && <span className="worktree-note-status">{n.status}</span>}
                        </span>
                        {n.title && <span className="worktree-note-title">{n.title}</span>}
                      </span>
                    </label>
                  );
                })}
                </div>
              )}
            </details>
          )}
          {useHandoff && <details ref={permissionsRef}><summary>Autopilot task and permissions</summary>
            <label>Task goal<input className="settings-input settings-input-wide" value={taskGoal} placeholder={input} disabled={creating} onChange={e => setTaskGoal(e.target.value)} /></label>
            {owner ? <p>This task uses the parent’s current Autopilot permissions.</p> : <AutopilotGrants value={grants} change={setGrants} disabled={creating} lookup={lookup}
              retry={() => { if (project) void loadBranches(project, requestGenerationRef.current); }} />}
          </details>}
          <details ref={startupMessageRef}><summary>Agent startup message</summary>
            <fieldset disabled={!startupApplies || creating}>
              <label><input type="checkbox" checked={startupApplies && sendStartup} disabled={useWorkNote && sendStartup} onChange={e => setSendStartup(e.target.checked)} />
                Send automatically when the Agent is ready</label>
              <label>Startup message<textarea className="settings-input settings-input-wide" value={startupText} onChange={e => setStartupText(e.target.value)} /></label>
              <button className="secondary-action" onClick={() => setStartupText(defaultMessage)}>Reset to default</button>
            </fieldset>
            {startupApplies ? selectedNotes.size > 0 && <pre>{Array.from(selectedNotes).join('\n')}</pre> : <span>Select an Agent and working notes to send a startup message.</span>}
          </details>
          {startupSelectionError && <pre className="worktree-error-text worktree-startup-error" role="alert">{startupSelectionError}</pre>}
          {error && (
            <div className="worktree-error">
              <pre id="worktree-create-error" className="worktree-error-text" role="alert">{error}</pre>
              {createRequiresRecovery && <p>Check the existing checkout and project before starting Create again.</p>}
              {failurePrompt && (
                <div className="worktree-error-actions">
                  <button
                    className="conn-btn conn-btn-next"
                    onClick={sendFailureToAgent}
                    disabled={creating || !agentTabId}
                    title={agentTabId ? 'Send this error to the base project agent' : 'No agent tab open in the base project'}
                  >
                    Send to agent
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {(invalidGrants || invalidMessage) && (
          <div className="worktree-validation">
            {invalidGrants && (
              <div>
                <span role="alert">Confirm a local target branch for Autopilot.</span>
                <button className="conn-btn conn-btn-cancel" onClick={() => reviewWorktreeOptions(permissionsRef.current)}>
                  Review Autopilot task and permissions
                </button>
              </div>
            )}
            {invalidMessage && (
              <div>
                <span role="alert">{useWorkNote ? 'Enter a startup message to start development work.' : 'Enter a startup message or turn off automatic sending.'}</span>
                <button className="conn-btn conn-btn-cancel" onClick={() => reviewWorktreeOptions(startupMessageRef.current)}>
                  Review Agent startup message
                </button>
              </div>
            )}
          </div>
        )}
        <div className="project-edit-footer">
          <button className="conn-btn conn-btn-cancel" onClick={dismiss} disabled={creating || addingWorkNote}>Cancel</button>
          <button
            className="conn-btn conn-btn-next"
            disabled={!input.trim() || creating || createRequiresRecovery || !!startupSelectionError || !!sourceError || invalidGrants || invalidMessage || waitingForCachedPrefs || !!workNoteIssue || !!unavailableNotes || addingWorkNote || workNoteTargetMissing}
            onClick={handleCreate}
          >
            {creating ? 'Creating...' : useWorkNote && sendStartup ? 'Create & dispatch' : 'Create'}
          </button>
        </div>
      </div>
    </div>
    </ShelfModalSurface>
  );
}
