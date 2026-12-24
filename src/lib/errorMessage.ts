export function errorMessage(error: unknown, fallback = 'Request failed.'): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.trim()
  )
    return error.message;
  return fallback;
}
