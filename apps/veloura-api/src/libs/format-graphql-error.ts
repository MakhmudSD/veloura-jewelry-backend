import { GraphQLFormattedError } from 'graphql';

const SAFE_CLIENT_CODES = new Set([
  'BAD_REQUEST', 'BAD_USER_INPUT', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND',
  'GRAPHQL_VALIDATION_FAILED', 'GRAPHQL_PARSE_FAILED',
]);

export function formatGraphqlError(error: GraphQLFormattedError) {
  const rawCode = error.extensions?.code;
  const code = error.extensions?.status === 404 ? 'NOT_FOUND'
    : typeof rawCode === 'string' && SAFE_CLIENT_CODES.has(rawCode) ? rawCode : 'INTERNAL_SERVER_ERROR';
  // Preserve the existing top-level code for older clients and the standard
  // extensions.code for Apollo clients. Never return database/provider exception bodies.
  const message = code === 'INTERNAL_SERVER_ERROR' ? 'Something went wrong. Please try again.' : error.message;
  return { code, message, extensions: { code } };
}
