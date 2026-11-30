import { useEffect, useRef, useState } from 'react';
import { useStore, dismissProjectNotice, expireProjectNotice } from '../store';
import { PROJECT_NOTICE_AUTO_DISMISS_MS, type ProjectNotice } from '../project-notice';

export function ProjectNoticeBannerView({ notice, onDismiss, onPauseChange }: {
  notice: ProjectNotice;
  onDismiss: () => void;
  onPauseChange?: (paused: boolean) => void;
}) {
  return (
    <div
      className="project-notice-banner"
      data-severity={notice.severity}
      role="status"
      onMouseEnter={() => onPauseChange?.(true)}
      onMouseLeave={event => onPauseChange?.(event.currentTarget.contains(document.activeElement))}
      onFocus={() => onPauseChange?.(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          onPauseChange?.(event.currentTarget.matches(':hover'));
        }
      }}
    >
      <span>{notice.message}</span>
      <button
        className="project-notice-dismiss"
        aria-label="Dismiss notice"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}

export function ProjectNoticeBanner() {
  const { projects, activeProjectIndex, projectNotice } = useStore();
  const activeProjectId = projects[activeProjectIndex]?.id;
  const noticeId = projectNotice?.id;
  const visible = projectNotice != null && projectNotice.projectId === activeProjectId;
  const [pausedNoticeId, setPausedNoticeId] = useState<string>();
  const countdown = useRef<{ id: string; remaining: number } | null>(null);
  const paused = visible && pausedNoticeId === noticeId;

  useEffect(() => {
    if (!visible) setPausedNoticeId(undefined);
  }, [visible]);

  useEffect(() => {
    if (!noticeId || paused) return;
    const current = countdown.current?.id === noticeId
      ? countdown.current
      : { id: noticeId, remaining: PROJECT_NOTICE_AUTO_DISMISS_MS };
    countdown.current = current;
    const startedAt = performance.now();
    const timer = window.setTimeout(() => expireProjectNotice(noticeId), current.remaining);
    return () => {
      window.clearTimeout(timer);
      current.remaining = Math.max(0, current.remaining - (performance.now() - startedAt));
    };
  }, [noticeId, paused]);

  if (!projectNotice || !visible) return null;

  return (
    <ProjectNoticeBannerView
      key={projectNotice.id}
      notice={projectNotice}
      onDismiss={() => dismissProjectNotice(projectNotice.id)}
      onPauseChange={paused => setPausedNoticeId(paused ? projectNotice.id : undefined)}
    />
  );
}
