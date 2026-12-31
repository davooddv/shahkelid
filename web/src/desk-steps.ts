import { tx } from './i18n';

/** A tool the Director is using, in the owner's words. */
export const doing = (tool: string) => {
  const t = String(tool);
  if (t.includes('agency_context') || t.includes('panel_state')) return tx('Checking the project');
  if (t.includes('report_figures')) return tx('Reading the report figures');
  if (t.includes('read_report')) return tx('Reading the team\'s report');
  if (t.includes('stage_panel_change')) return tx('Preparing the change for you to confirm');
  if (t.includes('stop_work')) return tx('Stopping the work');
  if (t.includes('remember')) return tx('Saving what you said');
  if (t.includes('find_in_conversation')) return tx('Looking back through this chat');
  if (t.includes('read_google_source') || t.includes('read_google_sheet')) return tx('Reading the Google link');
  if (t.includes('open_public_page')) return tx('Reading the website in the project browser');
  if (t.includes('search_public_web') || t === 'WebSearch') return tx('Finding public sources');
  if (t === 'upload_drive_design') return tx('Uploading the selected design to Drive');
  if (t.includes('save_campaign_brief') || t.includes('campaign_fields')) return tx('Writing the brief');
  if (t.includes('start_work')) return tx('Handing it to the team');
  if (t.includes('work_status')) return tx('Checking on the team');
  if (t.includes('offer_choices')) return tx('Setting out your options');
  if (t.includes('read_google_ads')) return tx('Looking at your Google Ads account');
  if (t.includes('meta-ads') || t.includes('read_meta_ads')) return tx('Looking at your Meta ad account');
  if (t.includes('google-ads')) return tx('Looking at your Google Ads account');
  if (/^(Read|Glob|Grep)$/.test(t) || t.includes('project_file')) return tx('Reading your business files');
  return tx('Working it out');
};
