export function campaignStatus(campaign: any) {
  if (campaign.status === 'in_progress' || campaign.flow?.build === 'running') return tx('Team preparing the draft');
  switch (campaign.flow?.action?.status) {
    case 'proposed': return tx('Waiting for your approval');
    case 'rejected': return tx('Needs a revised brief');
    case 'approved': return tx('Approved · ready to apply');
    case 'executing': return tx('Applying the approved change');
    case 'failed': return tx('Apply failed · check the result');
    case 'done': return tx('Applied · verify in the ad account');
  }
  if (['failed', 'cancelled', 'partial'].includes(campaign.flow?.build)) return tx('Build needs attention');
  if (campaign.missing?.length) return tx('Brief needs details');
  return campaign.blueprint ? tx('Draft plan saved') : tx('Brief ready to build');
}import { tx } from './i18n';

