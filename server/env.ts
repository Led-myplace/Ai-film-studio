export interface Env {
  DB: D1Database;
  FILES?: R2Bucket;
  NVIDIA_API_KEY?: string;
  NVIDIA_DEFAULT_MODEL?: string;
  /** One-time code required to create the owner account on first run. */
  SETUP_CODE?: string;
  /** Only for local development / automated tests. Never set in production. */
  NVIDIA_BASE_URL?: string;
  /** Optional: pin one hosted image model (see server/images.ts). */
  NVIDIA_IMAGE_MODEL?: string;
  /** Only for local development / automated tests. Never set in production. */
  NVIDIA_IMAGE_BASE_URL?: string;
  /** Cloudflare Workers AI for storybook pictures (free daily allowance). The token is a secret. */
  CF_AI_ACCOUNT_ID?: string;
  CF_AI_TOKEN?: string;
  /** Only for local development / automated tests. Never set in production. */
  CF_AI_BASE_URL?: string;
}

export interface SessionUser {
  id: string;
  username: string;
  sessionId: string;
  csrf: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
