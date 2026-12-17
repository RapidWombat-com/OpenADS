export interface Grant {
  id: string;
  label: string;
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
}

export const validClient = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}\.access$/.test(value);
