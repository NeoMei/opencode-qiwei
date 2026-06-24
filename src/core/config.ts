import { z } from "zod";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { homedir } from "os";
import type { WecomConfig } from "./types.js";

const HookConfigSchema = z.object({
  onSessionCreated: z.string().optional(),
  onSessionIdle: z.string().optional(),
}).optional();

const WecomConfigSchema = z.object({
  botId: z.string().min(1),
  secret: z.string().min(1),
  corpId: z.string().optional().default(""),
  corpSecret: z.string().optional().default(""),
  agentId: z.number().int().positive().optional(),
  token: z.string().optional().default(""),
  encodingAESKey: z.string().optional().default(""),
  opencodeUrl: z.string().url().default("http://localhost:19876"),
  streaming: z.boolean().default(true),
  requireMention: z.boolean().default(true),
  groupPolicy: z.enum(["open", "allowlist", "disabled"]).default("allowlist"),
  allowlist: z.array(z.string()).optional(),
  showProcess: z.enum(["none", "tools", "thinking", "full"]).default("tools"),
  autoApprove: z.boolean().default(false),
  scene: z.number().int().optional(),
  plugVersion: z.string().optional(),
  maxAuthFailureAttempts: z.number().int().optional(),
  wsUrl: z.string().optional(),
  requestTimeout: z.number().int().positive().optional(),
  nonBlockingStream: z.boolean().optional().default(true),
  hooks: HookConfigSchema,
});

const DEFAULT_CONFIG_PATH = join(homedir(), ".config", "opencode", "qiwei.json");

/**
 * Resolve secrets in priority order: env vars > config file.
 */
export function resolveSecrets(config: WecomConfig): WecomConfig {
  return {
    ...config,
    secret: process.env.QIWEI_BOT_SECRET?.trim() || config.secret,
    corpSecret: process.env.QIWEI_CORP_SECRET?.trim() || config.corpSecret,
    token: process.env.QIWEI_TOKEN?.trim() || config.token,
    encodingAESKey: process.env.QIWEI_AES_KEY?.trim() || config.encodingAESKey,
  };
}
export class ConfigManager {
  private configPath: string;

  constructor(configPath?: string) {
    this.configPath = configPath || DEFAULT_CONFIG_PATH;
  }

  load(): WecomConfig {
    const dir = dirname(this.configPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    if (!existsSync(this.configPath)) {
      throw new Error(`配置文件不存在: ${this.configPath}\n请先配置企业微信凭证`);
    }
    const raw = JSON.parse(readFileSync(this.configPath, "utf-8"));
        const parsed = WecomConfigSchema.parse(raw);
    return resolveSecrets(parsed);
  }

  save(config: WecomConfig): void {
    const dir = dirname(this.configPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(this.configPath, JSON.stringify(config, null, 2));
  }
}

export { WecomConfigSchema };
