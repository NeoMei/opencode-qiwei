/**
 * 会话管理
 * 维护企微 chatId ↔ OpenCode sessionId 映射 + 流式状态
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createLogger } from "./logger.js";
import type { PendingInteraction } from "./types.js";
import type { HookManager } from "./hook-manager.js";

const log = createLogger("SessionManager");

interface Session {
  id: string;
  opencodeId?: string;
  chatId: string;
  chatType: "single" | "group";
  status: "idle" | "busy";
  lastActivity: number;
  pendingInteraction?: PendingInteraction;
  lastFrame?: any;
}

export interface SessionManagerOptions {
  hookManager?: HookManager;
  opencodeUrl?: string;
}

const PERSIST_FILE = join(homedir(), ".config", "opencode", "qiwei-sessions.json");
const PERSIST_DEBOUNCE_MS = 500;

interface PersistedSession {
  id: string;
  chatId: string;
  chatType: "single" | "group";
  opencodeId?: string;
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private chatToSession = new Map<string, string>();
  private opencodeToSession = new Map<string, string>();
  private creating = new Map<string, Session>();  // Prevent concurrent creation per chatId
  private hookManager?: HookManager;
  private opencodeUrl: string;
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(options: SessionManagerOptions = {}) {
    this.hookManager = options.hookManager;
    this.opencodeUrl = options.opencodeUrl || "http://localhost:19876";
    this.restore();
  }

  /** Restore sessions from disk on startup */
  private restore(): void {
    if (!existsSync(PERSIST_FILE)) return;
    try {
      const raw = readFileSync(PERSIST_FILE, "utf-8");
      const list = JSON.parse(raw) as PersistedSession[];
      if (!Array.isArray(list)) return;
      for (const s of list) {
        if (!s?.id || !s?.chatId) continue;
        const session: Session = {
          id: s.id, chatId: s.chatId, chatType: s.chatType || "single",
          status: "idle", lastActivity: Date.now(),
        };
        if (s.opencodeId) {
          session.opencodeId = s.opencodeId;
          this.opencodeToSession.set(s.opencodeId, s.id);
        }
        this.sessions.set(s.id, session);
        this.chatToSession.set(s.chatId, s.id);
      }
      log.info(`恢复 ${list.length} 个 session`);
    } catch (err) {
      log.warn("恢复 session 失败", { err });
    }
  }

  /** Persist sessions to disk (debounced) */
  private markDirty(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.persist();
    }, PERSIST_DEBOUNCE_MS);
  }

  private persist(): void {
    try {
      const list: PersistedSession[] = [];
      for (const [, session] of this.sessions) {
        list.push({
          id: session.id, chatId: session.chatId,
          chatType: session.chatType, opencodeId: session.opencodeId,
        });
      }
      const dir = dirname(PERSIST_FILE);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const tmp = PERSIST_FILE + ".tmp";
      writeFileSync(tmp, JSON.stringify(list, null, 2));
      renameSync(tmp, PERSIST_FILE);
    } catch (err) {
      log.warn("持久化 session 失败", { err });
    }
  }

  getOrCreate(chatId: string, chatType: "single" | "group"): Session {
    this.cleanExpired();

    const existing = this.chatToSession.get(chatId);
    if (existing) {
      const session = this.sessions.get(existing)!;
      session.lastActivity = Date.now();
      return session;
    }

    // Prevent concurrent creation for the same chatId
    const pending = this.creating.get(chatId);
    if (pending) return pending;

    const id = `qiwei_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const session: Session = { id, chatId, chatType, status: "idle", lastActivity: Date.now() };
    this.sessions.set(id, session);
    this.chatToSession.set(chatId, id);
    this.creating.set(chatId, session);
    this.markDirty();
    log.info(`创建: ${id} → ${chatId}`);

    // Clean up creating entry after a short delay (non-blocking)
    setTimeout(() => { this.creating.delete(chatId); }, 100);
    return session;
  }

  getByChatId(chatId: string): Session | undefined {
    return this.chatToSession.has(chatId) ? this.sessions.get(this.chatToSession.get(chatId)!) : undefined;
  }

  getByOpenCodeId(opencodeId: string): Session | undefined {
    return this.opencodeToSession.has(opencodeId) ? this.sessions.get(this.opencodeToSession.get(opencodeId)!) : undefined;
  }

  /** Fire onSessionCreated hook (awaitable). Call after OpenCode session is created. */
  async fireOnSessionCreated(sessionId: string, opencodeId: string): Promise<void> {
    if (!this.hookManager) return;
    try {
      await this.hookManager.run("onSessionCreated", {
        sessionId: opencodeId,
        opencodeUrl: this.opencodeUrl,
      });
    } catch (err: any) {
      log.error("onSessionCreated hook failed", { err: err?.message || err });
    }
  }

  getChatIdByOpenCodeId(opencodeId: string): string | undefined {
    const session = this.getByOpenCodeId(opencodeId);
    return session?.chatId;
  }

  getSession(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  setOpenCodeId(sessionId: string, opencodeId: string) {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.opencodeId = opencodeId;
      this.opencodeToSession.set(opencodeId, sessionId);
      this.markDirty();
    }
  }

  setStatus(chatId: string, status: "idle" | "busy") {
    const session = this.getByChatId(chatId);
    if (session) session.status = status;
  }

  isBusy(chatId: string): boolean {
    return this.getByChatId(chatId)?.status === "busy";
  }

  getPendingInteraction(chatId: string): PendingInteraction | undefined {
    return this.getByChatId(chatId)?.pendingInteraction;
  }

  setPendingInteraction(chatId: string, interaction: PendingInteraction): void {
    const session = this.getByChatId(chatId);
    if (session) session.pendingInteraction = interaction;
  }

  clearPendingInteraction(chatId: string): void {
    const session = this.getByChatId(chatId);
    if (session) session.pendingInteraction = undefined;
  }

  setLastFrame(chatId: string, frame: any): void {
    const session = this.getByChatId(chatId);
    if (session) session.lastFrame = frame;
  }

  cleanExpired() {
    const cutoff = Date.now() - 3600000;
    let hadExpired = false;
    for (const [id, session] of this.sessions) {
      if (session.lastActivity < cutoff) {
        this.sessions.delete(id);
        this.chatToSession.delete(session.chatId);
        if (session.opencodeId) this.opencodeToSession.delete(session.opencodeId);
        hadExpired = true;
      }
    }
    if (hadExpired) {
      this.markDirty();
    }
  }
}

