export { deskDestination as deskTarget, portfolioStatusRequest } from '../../shared/desk-routing';

export const businessChat = (id: string, thread?: string) =>
  `/desk/business/${encodeURIComponent(id)}${thread ? `/${encodeURIComponent(thread)}` : ''}`;
