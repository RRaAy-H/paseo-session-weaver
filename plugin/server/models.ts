import type { RpcInput } from '@getpaseo/plugin';

import type { RunningCenter } from '../../src/server/center.ts';
import type { modelSettings } from '../shared/models.ts';

export function manageModels(center: RunningCenter, { change }: RpcInput<typeof modelSettings>) {
  const settings = center.settings;
  if (change?.kind === 'executor') settings.setAnalysisExecutor(change.executor);
  if (change?.kind === 'steward') settings.setStewardModel({ provider: change.provider, model: change.model });
  if (change?.kind === 'model') settings.setModels({ [change.role]: change.model });
  if (change?.kind === 'provider') settings.setProvider(change.mode, change.secret);
  const { roles, models, model_options, provider } = settings.view();
  const usage = settings.callsLastWeek();
  const { enabled, pause_reason, paused_until } = center.status();
  return {
    executor: settings.analysisExecutor(),
    roles: roles.map(({ role }) => {
      const recent = usage.find(row => row.role === role);
      return { role, label: { digest: 'Session digest', curate: 'Project curator', restage: 'Stage review' }[role], model: models[role], calls: recent?.calls ?? 0, failures: recent?.failures ?? 0 };
    }),
    steward: settings.stewardModel(),
    model_options: model_options.map(option => ({ ...option, label: option.label.split('（')[0] })),
    provider, enabled, pause_reason, paused_until,
  };
}
