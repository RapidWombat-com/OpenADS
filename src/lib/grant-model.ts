export const MCP_PATH = '/api/v1/projects/mcp';

export interface Grant {
  id: string;
  label: string;
  mcp: number;
  diagnostics: number;
  renewable: number;
  oauth: number;
  all_projects: number;
  project_names: string;
  project_count: number;
  pending: number;
  suffix: string;
  expires: number;
  revoked: number | null;
  last_request: number | null;
  last_complete: number | null;
  outcome: string | null;
  request_id: string | null;
}

export interface GrantList {
  mode: 'off' | 'enabled' | 'error';
  grants: Grant[];
  canDelegate: boolean;
  oauthEnabled: boolean;
}

export const validClient = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}\.access$/.test(value);
