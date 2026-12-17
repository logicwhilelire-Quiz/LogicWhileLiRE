export interface LoginValidationResult {
  valid: boolean;
  identifier: string;
  password: string;
  error?: string;
}

/**
 * Shared validation rule across Student, Faculty, Inspector, and Admin login pages.
 */
export function validateLoginCredentials(
  rawIdentifier: string,
  rawPassword: string,
  identifierLabel = 'username or email'
): LoginValidationResult {
  const identifier = String(rawIdentifier || '').trim();
  const password = String(rawPassword || '');

  if (!identifier || identifier.length < 2) {
    return {
      valid: false,
      identifier,
      password,
      error: `Please enter a valid ${identifierLabel}.`,
    };
  }

  if (!password || password.length < 6) {
    return {
      valid: false,
      identifier,
      password,
      error: 'Please enter your password (minimum 6 characters).',
    };
  }

  return { valid: true, identifier, password };
}
