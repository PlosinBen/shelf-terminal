import { useEffect, useState } from 'react';
import type { DelegationPicker } from '@shared/agent-delegation';
import { useShelfModalBlocked } from './ShelfModalSurface';
import { DelegationTargetDialog, WORKER_AUTHORIZATION_SURFACE_CLASS } from './agent/DelegationPanel';

export function WorkerAuthorizationPrompt() {
  const [request, setRequest] = useState<DelegationPicker | null>(null);
  const blocked = useShelfModalBlocked(WORKER_AUTHORIZATION_SURFACE_CLASS);
  useEffect(() => window.shelfApi.workerAuthorization.subscribe(setRequest), []);
  if (!request || blocked) return null;
  return <DelegationTargetDialog key={request.requestId} request={request}
    choose={index => window.shelfApi.workerAuthorization.choose(request.requestId, index)} />;
}
