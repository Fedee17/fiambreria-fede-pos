export function takeDriveCallback({ location, history }) {
  const fields = new URLSearchParams(location.hash.slice(1));
  if (fields.get('drive') !== 'callback') return null;
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  return { state: fields.get('state'), code: fields.get('code'), error: fields.get('error') };
}

export async function requestDriveConnection(client, fields) {
  const { data, error } = await client.auth.getSession();
  const token = data?.session?.access_token;
  if (error || !token) return { error: 'unauthenticated' };
  const response = await fetch('/api/backup-drive', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  });
  const result = await response.json();
  return response.ok ? result : { error: result.error || 'unavailable' };
}
