/**
 * Hook 管理器 — 生命周期事件脚本执行
 * 
 * 魂器集成关键组件：在 session 创建和 idle 时触发
 * 外部 shell 脚本，注入灵魂文件到 OpenCode session
 */

import { spawn } from "node:child_process";
import { createLogger } from "./logger.js";
import type { HookConfig } from "./types.js";

const log = createLogger("HookManager");

export interface HookContext {
  sessionId: string;
  opencodeUrl: string;
  [key: string]: string | undefined;
}

export class HookManager {
  private config: HookConfig;
  private projectDir: string;

  constructor(config: HookConfig, projectDir: string) {
    this.config = config;
    this.projectDir = projectDir;
  }

  async run(hookName: keyof HookConfig, ctx: HookContext): Promise<void> {
    const scriptPath = this.config[hookName];
    if (!scriptPath) return;

    log.info(`Running hook: ${hookName}, script: ${scriptPath}, session: ${ctx.sessionId}`);

    try {
      await this.execScript(scriptPath, ctx);
      log.info(`Hook completed: ${hookName}, session: ${ctx.sessionId}`);
    } catch (err: any) {
      log.error(`Hook failed: ${hookName}`, { err: err?.message || err });
    }
  }

  private execScript(scriptPath: string, ctx: HookContext): Promise<void> {
    return new Promise((resolve) => {
      const absPath = scriptPath.startsWith("/")
        ? scriptPath
        : `${this.projectDir}/${scriptPath}`;

      const env: Record<string, string | undefined> = {
        ...process.env,
        HOOK_SESSION_ID: ctx.sessionId,
        HOOK_OPENCODE_URL: ctx.opencodeUrl,
      };

      for (const [key, value] of Object.entries(ctx)) {
        if (value !== undefined) {
          env[`HOOK_${key.toUpperCase()}`] = value;
        }
      }

      const child = spawn(absPath, [], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
      });

      let stdout = "";
      let stderr = "";

      child.stdout?.on("data", (data: Buffer) => {
        stdout += data.toString();
      });

      child.stderr?.on("data", (data: Buffer) => {
        stderr += data.toString();
      });

      child.on("close", (code: number | null) => {
        if (code === 0) {
          if (stdout.trim()) log.info(`Hook stdout: ${stdout.trim()}`);
          resolve();
        } else {
          log.warn(`Hook exited non-zero (code=${code})`, { stderr: stderr.trim() });
          resolve();
        }
      });

      child.on("error", (err: Error) => {
        log.warn("Failed to spawn hook script", { err: err.message });
        resolve();
      });
    });
  }
}
