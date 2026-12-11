import { api } from '../api';

export async function request<T>(operation: string, extra: Record<string, unknown> = {}): Promise<T> {
  if (!api) throw new Error('Desktop API unavailable');
  const result = await api.workbenchRequest<T>({ operation, ...extra });
  if (!result.ok || result.data === undefined) throw new Error(result.error || 'Operation failed');
  return result.data;
}
