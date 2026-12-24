export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const diagnostic = typeof data?.error === 'object' && data.error ? data.error : null;
    const code = diagnostic?.code
      ? ` (Meta ${diagnostic.code}${diagnostic.subcode ? `/${diagnostic.subcode}` : ''})`
      : '';
    const error = new Error(
      (typeof data?.error === 'string' ? data.error : diagnostic?.message)
        ? `${typeof data?.error === 'string' ? data.error : diagnostic.message}${code}`
        : `Request failed (${res.status})`,
    );
    Object.assign(error, { data });
    throw error;
  }
  return data as T;
}
