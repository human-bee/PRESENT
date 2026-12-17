import { agentNames, composerServiceTier, type AgentProvider, type ComposerOptions, type ComposerServiceTier, type ComposerSpeed, type ProviderAvailability } from '../shared/agent-models';

function supportedSpeeds(provider?: ProviderAvailability): ComposerSpeed[] {
  return provider?.serviceTiers ?? (provider?.fast ? [{ id: 'priority', name: 'Fast', description: provider.fastDescription }] : []);
}

export function ModelPicker({ provider, setProvider, options, setOptions, capabilities }: {
  provider: AgentProvider;
  setProvider: (value: AgentProvider) => void;
  options: ComposerOptions;
  setOptions: (value: ComposerOptions) => void;
  capabilities: Record<string, unknown>;
}) {
  const providers = (capabilities.providers ?? []) as ProviderAvailability[];
  const selected = providers.find(item => item.id === provider);
  const available = selected?.reasoning ?? ['low'];
  const speed = composerServiceTier(options);
  const speeds = supportedSpeeds(selected);
  const selectedSpeed = speeds.find(item => item.id === speed);
  const change = (value: AgentProvider) => {
    const next = providers.find(item => item.id === value);
    setProvider(value);
    setOptions({ ...options, reasoning: next?.reasoning?.includes(options.reasoning ?? 'low') ? options.reasoning : 'low',
      serviceTier: supportedSpeeds(next).some(item => item.id === speed) ? speed : 'default', fast: undefined });
  };
  return <>
    <label>Who’s making things?<select value={provider} onChange={event => change(event.target.value as AgentProvider)}>
      {(['sol', 'luna', 'codex', 'cerebras', ...(['spark', 'terra'].includes(provider) ? [provider] : [])] as AgentProvider[]).map(id => {
        const item = providers.find(entry => entry.id === id);
        return <option key={id} value={id} disabled={!item?.configured}>{item?.name ?? agentNames[id]}{id === 'luna' ? ' · quick ideas' : id === 'sol' ? ' · code and complex work' : ''}{item && !item.configured ? ' · unavailable' : ''}</option>;
      })}
    </select></label>
    <label>Reasoning<select aria-label="Reasoning level" value={options.reasoning ?? 'low'} onChange={event => setOptions({ ...options, reasoning: event.target.value as ComposerOptions['reasoning'] })}>
      {available.map(effort => <option key={effort} value={effort}>{effort}</option>)}
    </select></label>
    <label>Composer speed<select value={speed} onChange={event => setOptions({ ...options, serviceTier: event.target.value as ComposerServiceTier, fast: undefined })}>
      <option value="default">Standard</option>
      {speeds.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      {speed !== 'default' && !selectedSpeed && <option value={speed} disabled>{speed === 'priority' ? 'Fast' : 'Ultrafast'} · unavailable</option>}
    </select></label>
    <label className="model-fast"><input type="checkbox" checked={options.decisions !== 'off'} onChange={event => setOptions({ ...options, decisions: event.target.checked ? 'jev' : 'off' })}/> Jev for quick decisions</label>
    {selected?.reason || selectedSpeed?.description ? <p className="settings-note">{selected?.reason || selectedSpeed?.description}</p> : null}
  </>;
}
