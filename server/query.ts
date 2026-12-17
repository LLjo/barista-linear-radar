/**
 * The GraphQL we send Linear: one request per workspace per poll, plus two rare ones. Pure.
 * Validated against Linear's live schema (a query is validated before auth is checked, so an
 * unauthenticated request answering AUTHENTICATION_ERROR means the text is valid).
 */

/** The notifications page size: a full page means older ones may be behind it. */
export const NOTIFICATIONS_PAGE = 100;

/** Delegated issues of mine whose comments are read, and the newest comments read per issue (delegate-replied). */
export const DELEGATED_PAGE = 25;
export const COMMENTS_PAGE = 20;
/** The newest agent-session activities read per poll, workspace-wide (delegate-replied). */
export const ACTIVITIES_PAGE = 50;
/** Activity types that address a person; thoughts, actions and prompts never fire. */
export const ACTIVITY_TYPES = ["elicitation", "response", "error"] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export const RADAR_QUERY = `query Radar($assigned: IssueFilter!, $created: IssueFilter!, $subscribed: IssueFilter!, $delegated: IssueFilter!, $activities: AgentActivityFilter!) {
  viewer { id name organization { id name urlKey } }
  assigned: issues(first: 50, orderBy: updatedAt, filter: $assigned) { nodes { ...Iss } pageInfo { hasNextPage } }
  created: issues(first: 50, orderBy: updatedAt, filter: $created) { nodes { ...Iss } pageInfo { hasNextPage } }
  subscribed: issues(first: 50, orderBy: updatedAt, filter: $subscribed) { nodes { ...Iss } pageInfo { hasNextPage } }
  delegated: issues(first: ${DELEGATED_PAGE}, orderBy: updatedAt, filter: $delegated) {
    nodes { id comments(first: ${COMMENTS_PAGE}, orderBy: createdAt, filter: { user: { app: { eq: true } } }) { nodes { id body url createdAt user { id name } parent { id body user { name } } } } }
  }
  agentActivities(first: ${ACTIVITIES_PAGE}, orderBy: createdAt, filter: $activities) {
    nodes { id createdAt user { id name } sourceComment { id } agentSession { url issue { id } }
      content { ... on AgentActivityElicitationContent { type body } ... on AgentActivityResponseContent { type body } ... on AgentActivityErrorContent { type body } } }
  }
  notifications(first: ${NOTIFICATIONS_PAGE}, orderBy: updatedAt) {
    nodes { id type readAt snoozedUntilAt createdAt actor { name }
      ... on IssueNotification { issueId issue { ...Iss } comment { id body url user { name } } } }
  }
}
fragment Iss on Issue {
  id identifier title url priority priorityLabel createdAt updatedAt description
  state { name type color }
  team { id key name }
  cycle { number name isActive startsAt endsAt }
  project { id name }
  labels(first: 10) { nodes { name color } }
  assignee { id name isMe }
  creator { id name isMe }
  delegate { id name }
  attachments(first: 10) { nodes { url sourceType } }
}`;

export const VIEWER_QUERY = `query { viewer { id name organization { id name urlKey } } }`;

export const TEAMS_QUERY = `query { teams(first: 100) { nodes { id key name } } }`;

/** Open = not done and not cancelled; every list filter carries it. */
export const OPEN = { state: { type: { nin: ["completed", "canceled"] } } };

export interface RadarVars {
  assigned: Record<string, unknown>;
  created: Record<string, unknown>;
  subscribed: Record<string, unknown>;
  delegated: Record<string, unknown>;
  activities: Record<string, unknown>;
}

export function buildVars(): RadarVars {
  return {
    assigned: { and: [{ assignee: { isMe: { eq: true } } }, OPEN] },
    created: { and: [{ creator: { isMe: { eq: true } } }, OPEN] },
    subscribed: { and: [{ subscribers: { some: { isMe: { eq: true } } } }, OPEN] },
    delegated: { and: [{ assignee: { isMe: { eq: true } } }, { delegate: { null: false } }, OPEN] },
    activities: { type: { in: [...ACTIVITY_TYPES] } },
  };
}

export interface Viewer {
  id: string;
  name: string;
  organization: { id: string; name: string; urlKey: string };
}

export interface GqlIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  priority: number;
  priorityLabel?: string;
  createdAt: string;
  updatedAt: string;
  description?: string | null;
  state: { name: string; type: string; color?: string } | null;
  team: { id: string; key: string; name: string } | null;
  cycle: { number: number; name?: string | null; isActive?: boolean | null } | null;
  project: { id: string; name: string } | null;
  labels: { nodes: { name: string; color?: string }[] } | null;
  assignee: { id: string; name: string; isMe: boolean } | null;
  creator: { id: string; name: string; isMe: boolean } | null;
  /** An agent the issue is delegated to (Linear's agents, e.g. a coding agent). */
  delegate?: { id: string; name: string } | null;
  attachments?: { nodes: { url: string; sourceType?: string | null }[] } | null;
}

export interface GqlConnection {
  nodes: GqlIssue[];
  pageInfo: { hasNextPage: boolean };
}

export interface GqlNotification {
  id: string;
  type: string;
  readAt: string | null;
  snoozedUntilAt: string | null;
  createdAt: string;
  actor?: { name: string } | null;
  issueId?: string | null;
  issue?: GqlIssue | null;
  /** The comment that mentions me, on a comment mention. */
  comment?: { id: string; body: string; url: string; user?: { name: string } | null } | null;
}

/** One comment on a delegated issue: top level, or a thread reply (`parent`), agent-session replies included. */
export interface GqlComment {
  id: string;
  body: string | null;
  url: string | null;
  createdAt: string;
  user?: { id: string; name: string } | null;
  parent?: { id: string; body: string | null; user?: { name: string } | null } | null;
}

/** An issue of mine that is delegated to an agent, with its newest comments. */
export interface GqlDelegated {
  id: string;
  comments: { nodes: GqlComment[] } | null;
}

/** One agent-session activity (Linear's agent panel); `content` is empty for a type the query does not select. */
export interface GqlActivity {
  id: string;
  createdAt: string;
  user?: { id: string; name: string } | null;
  sourceComment?: { id: string } | null;
  agentSession?: { url?: string | null; issue?: { id: string } | null } | null;
  content?: { type?: string; body?: string | null } | null;
}

export interface RadarData {
  viewer: Viewer;
  assigned: GqlConnection;
  created: GqlConnection;
  subscribed: GqlConnection;
  /** Absent in a reply from before 0.5 (tests, fixtures): no delegate comments. */
  delegated?: { nodes: GqlDelegated[] };
  /** Absent in a reply from before 0.6 (tests, fixtures): no agent activities. */
  agentActivities?: { nodes: GqlActivity[] };
  notifications: { nodes: GqlNotification[] };
}

export interface TeamsData {
  teams: { nodes: { id: string; key: string; name: string }[] };
}
