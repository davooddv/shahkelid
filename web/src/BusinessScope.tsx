import { tx } from './i18n';
import type { ReactNode } from 'react';
import { AppCtx, useApp } from './api';

export function BusinessScope({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const app = useApp();
  const ws = app.boot.workspaces.find(business => business.id === workspaceId);
  if (!ws) return <p role="alert">{tx('This business is unavailable.')}</p>;
  return <AppCtx.Provider value={{ ...app, ws }}>{children}</AppCtx.Provider>;
}
