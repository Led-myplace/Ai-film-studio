import { app } from '../../server/app';
import type { Env } from '../../server/env';

// Cloudflare Pages Function: every /api/* request is handled by the Hono app.
export const onRequest: PagesFunction<Env> = (context) =>
  app.fetch(context.request, context.env, {
    waitUntil: (p: Promise<unknown>) => context.waitUntil(p),
    passThroughOnException: () => context.passThroughOnException(),
    props: {},
  } as unknown as ExecutionContext);
