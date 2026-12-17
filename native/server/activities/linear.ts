import type { MemberProfile } from '../../shared/meeting';
import { AgentError } from '../agents/contract';
import { configuredLinearKey } from '../connections/store';

const linearApi = 'https://api.linear.app/graphql';
export async function checkLinearKey(token: string, signal: AbortSignal) {
  const response = await fetch(linearApi, {
    method: 'POST', headers: { Authorization: token, 'Content-Type': 'application/json' }, signal,
    redirect: 'error', body: JSON.stringify({ query: 'query PresentLinearConnection { viewer { id } }' }),
  }).catch(() => { throw new AgentError('Linear could not be reached. Try again shortly.', 502); });
  if (!response.ok) throw new AgentError('Linear rejected this key. Check its read access.', 400);
  const result = await response.json().catch(() => { throw new AgentError('Linear returned an unreadable response.', 502); });
  if (result.errors?.length || typeof result.data?.viewer?.id !== 'string')
    throw new AgentError('This key could not read its Linear profile.', 400);
}

export async function fetchLinearProfile(actor: string, userId: string, signal: AbortSignal): Promise<MemberProfile> {
  const token = configuredLinearKey();
  if (!token)
    throw new AgentError(
      'Linear is not connected on this server. Add a read-only Linear key in Room settings → Connected apps, then retry.',
      503,
    );
  const response = await fetch(linearApi, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: token, 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      query:
        (userId === 'viewer' ? 'query { user: viewer' : 'query Member($id: String!) { user(id: $id)') +
        ' { id name url avatarUrl teams(first: 8) { nodes { name } } assignedIssues(first: 20) { nodes { title url project { name } labels(first: 8) { nodes { name } } } } } }',
      variables: userId === 'viewer' ? {} : { id: userId },
    }),
  });
  if (!response.ok) throw new AgentError('Linear could not be read. Check access for this account.', 502);
  const raw = await response.json();
  if (raw.errors?.length || !raw.data?.user)
    throw new AgentError(
      'This member is not visible to the connected Linear account. Ask the workspace administrator to review membership.',
      403,
    );
  const user = raw.data.user as {
    id: string;
    name: string;
    url: string;
    avatarUrl?: string;
    teams: { nodes: { name: string }[] };
    assignedIssues: {
      nodes: {
        title: string;
        project?: { name: string };
        labels: { nodes: { name: string }[] };
      }[];
    };
  };
  return {
    actor,
    avatarUrl: user.avatarUrl ?? '',
    personalStrengths: [],
    about: '',
    name: user.name.slice(0, 80),
    team: user.teams.nodes
      .map((t) => t.name)
      .join(', ')
      .slice(0, 160),
    projects: [
      ...new Set(user.assignedIssues.nodes.flatMap((i) => (i.project ? [i.project.name.slice(0, 160)] : []))),
    ].slice(0, 8),
    strengths: [
      ...new Set(user.assignedIssues.nodes.flatMap((i) => i.labels.nodes.map((l) => l.name.slice(0, 160)))),
    ].slice(0, 8),
    source: 'linear',
    sourceUrl: user.url,
    fetchedAt: Date.now(),
    linearId: user.id,
    status: 'ready',
    error: null,
  };
}
