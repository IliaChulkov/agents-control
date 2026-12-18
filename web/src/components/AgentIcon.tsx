import claudeIcon from '../assets/claude.svg';
import openAiIcon from '../assets/openai.svg';

const icons = {
  claude: { src: claudeIcon, name: 'Claude' },
  codex: { src: openAiIcon, name: 'Codex' },
};

export function AgentIcon({ agent, tile = false }: { agent: string; tile?: boolean }) {
  if (agent !== 'claude' && agent !== 'codex') return tile ? null : <span>{agent}</span>;
  const { src, name } = icons[agent];
  const size = tile ? 12 : 16;
  return <img className="agent-icon" data-agent={agent} src={src} width={size} height={size} alt={name} title={name} draggable={false} />;
}
