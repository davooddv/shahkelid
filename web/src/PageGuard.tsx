import { Component, type ReactNode } from 'react';
import { tx } from './i18n';

/** Keeps the menu usable when one page fails. After an update, a page file may be gone: that page reloads once by itself. */
export class PageGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) {
    if (!/dynamically imported module|Importing a module|module script/i.test(error.message)) return;
    const last = Number(sessionStorage.getItem('agency.reloaded') ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem('agency.reloaded', String(Date.now()));
    location.reload();
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="page"><div className="empty" role="alert"><div className="t">{tx('This page could not be shown')}</div>
      <p>{tx('Your data is safe and running work continues. Reload the page, or open another one from the menu.')}</p>
      <button className="btn primary" onClick={() => location.reload()}>{tx('Reload the page')}</button></div></div>;
  }
}
