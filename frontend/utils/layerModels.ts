import type { ModelSettings } from '../types';
import type { AISettings, ProviderConfig } from '../types/settings';

export type LayerModelChoice = Pick<ModelSettings, 'provider' | 'model' | 'intentModel'> & { intentProvider?: string };

function firstEnabledLayer(provider?: ProviderConfig) {
  return provider?.models?.find(model => model.modality === 'layer' && model.enabled && model.modelId);
}

export function resolveLayerModelChoice(ai: AISettings | null, choice: LayerModelChoice) {
  const providers = ai?.providers.filter(provider => provider.type === 'gemini') ?? [];
  const available = providers.filter(provider => provider.enabled && firstEnabledLayer(provider));
  const defaultConnection = available.find(provider => provider.id === ai?.defaultProviderId) ??
    (available.length === 1 ? available[0] : undefined);
  const connection = choice.provider
    ? providers.find(provider => provider.id === choice.provider)
    : defaultConnection;
  const modelId = choice.model || firstEnabledLayer(connection)?.modelId;
  const model = connection?.models?.find(entry => entry.modality === 'layer' && entry.modelId === modelId);
  const intentConnection = choice.intentProvider ? ai?.providers.find(provider => provider.id === choice.intentProvider) : connection;
  const intentModelId = choice.intentModel || intentConnection?.intentModel;
  const intentModel = intentConnection?.models?.find(entry => entry.modality === 'vision' && entry.modelId === intentModelId);
  return { providers, defaultConnection, defaultModel: firstEnabledLayer(defaultConnection), connection, model, intentConnection, intentModel };
}
