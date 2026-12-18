/** Types for index.js (nuoikenh#87), for the api's tests of the proxy. */
export interface ProxyRequest {
  method: string;
  url: string;
  body?: unknown;
  accountability?: { user?: string | null; admin?: boolean } | null;
}
export interface ProxyResponse {
  status(code: number): ProxyResponse;
  json(body: unknown): unknown;
  redirect(status: number, url: string): unknown;
  type(contentType: string): ProxyResponse;
  send(body: string): unknown;
}
export interface ProxyOptions {
  apiUrl: string | undefined;
  token: string | undefined;
  fetch?: typeof fetch;
  log?: { warn(message: string): void; error(message: string): void };
}
export const PUBLISHED_SERVICE_TOKENS: readonly string[];
export function createApiProxy(options: ProxyOptions): (req: ProxyRequest, res: ProxyResponse) => Promise<unknown>;
declare const extension: { id: string; handler: (router: { use(path: string, handler: unknown): void }, context: { logger?: ProxyOptions['log'] }) => void };
export default extension;
