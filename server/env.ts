export function getEnv(key: string): string | undefined {
  const netlifyEnv = (
    globalThis as unknown as {
      Netlify?: { env?: { get(k: string): string | undefined } };
    }
  ).Netlify?.env;

  if (netlifyEnv) {
    return netlifyEnv.get(key) ?? process.env[key];
  }
  return process.env[key];
}

export function getJwtSecret(): Uint8Array {
  const secret = getEnv("JWT_SECRET");
  if (secret && secret.length >= 16) {
    return new TextEncoder().encode(secret);
  }
  const isProd = getEnv("CONTEXT") === "production";
  if (isProd) {
    throw new Error("JWT_SECRET environment variable must be configured in production.");
  }
  return new TextEncoder().encode("cafepos-dev-secret-change-in-production");
}
