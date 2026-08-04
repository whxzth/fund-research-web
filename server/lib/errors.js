export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message, details) =>
  new AppError(400, 'INVALID_REQUEST', message, details);

export const notFound = (message = 'Requested resource was not found') =>
  new AppError(404, 'NOT_FOUND', message);

export const upstreamError = (message, details) =>
  new AppError(502, 'UPSTREAM_ERROR', message, details);

export const asyncRoute = (handler) => (request, response, next) => {
  Promise.resolve(handler(request, response, next)).catch(next);
};

export function errorMiddleware(error, request, response, _next) {
  const status = Number.isInteger(error.status) ? error.status : 500;
  const code = error.code || 'INTERNAL_ERROR';

  if (status >= 500) {
    console.error(`[${request.id || 'no-request-id'}]`, error);
  }

  response.status(status).json({
    ok: false,
    error: {
      code,
      message: status === 500 ? 'The server could not complete the request' : error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      requestId: request.id,
    },
  });
}

