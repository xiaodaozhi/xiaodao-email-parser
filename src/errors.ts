export type EmailParseErrorCode =
  | 'UNSUPPORTED_FORMAT'
  | 'INPUT_TOO_LARGE'
  | 'MIME_LIMIT'
  | 'INVALID_EML'
  | 'INVALID_MSG';

export function parseError(code: EmailParseErrorCode, message: string, cause?: unknown): Error {
  const options = cause === undefined ? undefined : { cause };
  const error = code === 'INPUT_TOO_LARGE' ? new RangeError(message, options) : new Error(message, options);
  return Object.assign(error, { code });
}
