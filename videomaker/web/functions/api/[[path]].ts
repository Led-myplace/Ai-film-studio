import { app } from '../../server/app.ts';
import type { Env } from '../../server/util.ts';

export const onRequest: PagesFunction<Env> = (ctx) => app.fetch(ctx.request, ctx.env, ctx as unknown as ExecutionContext);
