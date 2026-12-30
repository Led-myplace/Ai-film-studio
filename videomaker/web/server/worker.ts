import { app } from './app.ts';
import { prepare } from './schema.ts';
import type { Env } from './util.ts';

export default {
  async fetch(request, env, ctx) {
    try { await prepare(env.DB); } catch (e) {
      console.error(e);
      return Response.json({ error: 'The website could not open its database. Please try again in a minute.' }, { status: 503 });
    }
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
