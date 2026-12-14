export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 500 | 502 | 503 | 504,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new HttpError(400, message);
export const notFound = (message = 'not found') => new HttpError(404, message);
export const conflict = (message: string) => new HttpError(409, message);
