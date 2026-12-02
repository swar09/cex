process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:1/test";
process.env.REDIS_URL = "redis://127.0.0.1:1";
process.env.JWT_SECRET = "unit-test-secret-that-is-at-least-32-bytes";
process.env.JWT_ISSUER = "auth.internal";
process.env.JWT_TTL_SECS = "3600";
