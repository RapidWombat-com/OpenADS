function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrap(content: unknown): unknown {
  if (!Array.isArray(content) || content.length !== 1) return content;
  const item: unknown = content[0];
  if (!record(item) || item.type !== 'text' || typeof item.text !== 'string') return content;
  try {
    return JSON.parse(item.text);
  } catch {
    return item.text;
  }
}

export function xResult(content: unknown) {
  const value = unwrap(content);
  const data = record(value) && 'data' in value ? value.data : value;
  const items = Array.isArray(data) ? data : [data];
  const rows = items
    .filter(record)
    .filter((row) => typeof row.name === 'string' || typeof row.id === 'string');
  return {
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    rows: rows.length === items.length ? rows : [],
  };
}
