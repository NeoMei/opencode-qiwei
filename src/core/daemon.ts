/**
 * Daemon 模式支持
 * 
 * 写入状态文件供 systemd 监控
 * 供魂器 channel-qiwei@.service 使用
 */

import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir, platform } from "node:os";

function getStatusDir(): string {
  const home = homedir();
  if (platform() === "win32") {
    return join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "opencode-qiwei");
  }
  if (platform() === "darwin") {
    return join(home, "Library", "Application Support", "opencode-qiwei");
  }
  return join(home, ".local", "state", "opencode-qiwei");
}

const STATUS_DIR = getStatusDir();
const STATUS_FILE = join(STATUS_DIR, "status.json");

export interface StatusWriterOptions {
  isQiweiConnected: () => boolean;
  getOpencodeUrl: () => string;
}

export function startStatusWriter(options: StatusWriterOptions): () => void {
  if (!existsSync(STATUS_DIR)) {
    mkdirSync(STATUS_DIR, { recursive: true });
  }

  const interval = setInterval(() => {
    try {
      const status = {
        connected: options.isQiweiConnected(),
        opencodeUrl: options.getOpencodeUrl(),
        updatedAt: new Date().toISOString(),
      };
      writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2));
    } catch {}
  }, 10000);

  // 立即写入一次
  try {
    const status = {
      connected: options.isQiweiConnected(),
      opencodeUrl: options.getOpencodeUrl(),
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2));
  } catch {}

  return () => clearInterval(interval);
}
