import { RedisClient } from "bun";
import { config } from "./config";

const redis = new RedisClient(config.REDIS_URL);

export async function revokeToken(tokenId: string): Promise<void> {
  await redis.set(`blacklist:${tokenId}`, tokenId, "EX", config.JWT_TTL_SECS);
}
