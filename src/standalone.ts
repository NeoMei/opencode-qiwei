/**
 * opencode-qiwei 独立运行入口
 * 企微 WSClient → 消息处理 → OpenCode → 流式回复
 */

import { WSClient } from "@wecom/aibot-node-sdk";
import type { WecomConfig } from "./core/types.js";
import { ConfigManager } from "./core/config.js";
import { createLogger } from "./core/logger.js";
import { SessionManager } from "./core/session-manager.js";
import { MessageHandler } from "./core/message-handler.js";
import { HookManager } from "./core/hook-manager.js";
import { OpenCodeClient } from "./opencode/client.js";
import { OpenCodeEventHandler } from "./opencode/event-handler.js";
import { isAbsolute } from "node:path";
import { startStatusWriter } from "./core/daemon.js";

const log = createLogger("Standalone");

export interface StartStandaloneOptions {
  configPath?: string;
  daemon?: boolean;
}

export async function startStandalone(options: StartStandaloneOptions = {}) {
  console.log("🚀 启动 OpenCode 企业微信桥接\n");

  // 1. 加载配置
  const configManager = new ConfigManager(options.configPath);
  const config = configManager.load();
  console.log(`   Bot ID: ${config.botId}`);
  console.log(`   OpenCode: ${config.opencodeUrl}`);
  console.log(`   流式: ${config.streaming ? "✅" : "❌"}`);
  console.log(`   自动授权: ${config.autoApprove ? "✅" : "❌"}`);
  if (config.hooks?.onSessionCreated) {
    console.log(`   灵魂注入: ✅ onSessionCreated → ${config.hooks.onSessionCreated}`);
  }
  console.log("");

  // 2. 连接 OpenCode
  const opencode = new OpenCodeClient({ baseUrl: config.opencodeUrl });
  try { await opencode.listSessions(); console.log("✅ OpenCode 已连接\n"); }
  catch { log.warn("OpenCode 未响应"); }

  // 3. 初始化 HookManager（魂器集成）
  let hookManager: HookManager | undefined;
  if (config.hooks) {
    // 从 hooks 脚本路径推导项目目录
    const onSessionCreated = config.hooks.onSessionCreated;
    const projectDir = onSessionCreated
      ? (isAbsolute(onSessionCreated) ? onSessionCreated.replace(/[\/]connectors[\/]qiwei[\/]hooks[\/].*$/, "") : process.cwd())
      : process.cwd();
    hookManager = new HookManager(config.hooks, projectDir);
    console.log("🪝 魂器 hooks: 已启用\n");
  }

  // 4. 初始化会话管理器
  const sessionManager = new SessionManager({
    hookManager,
    opencodeUrl: config.opencodeUrl,
  });

  // 5. 企微 WebSocket
  console.log("📡 连接企业微信 WebSocket...");
  const wsClientOptions: any = {
    botId: config.botId,
    secret: config.secret,
    reconnectInterval: 2000,
    maxReconnectAttempts: 100,  // ~3 min total; service manager handles restarts
    maxAuthFailureAttempts: config.maxAuthFailureAttempts ?? 5,
    heartbeatInterval: 30000,
    requestTimeout: config.requestTimeout ?? 10000,
  };
  if (config.wsUrl) {
    wsClientOptions.wsUrl = config.wsUrl;
  }
  if (config.scene !== undefined) {
    wsClientOptions.scene = config.scene;
  }
  if (config.plugVersion) {
    wsClientOptions.plug_version = config.plugVersion;
  }
  const wsClient = new WSClient(wsClientOptions);

  // 6. 消息处理
  const messageHandler = new MessageHandler(config, sessionManager, wsClient, opencode);

  // 7. SSE 事件 → 流式推送
  let eventHandler: OpenCodeEventHandler | undefined;
  if (config.streaming) {
    eventHandler = new OpenCodeEventHandler(sessionManager, messageHandler, config.opencodeUrl, config.autoApprove, opencode, hookManager);

    opencode.subscribeEvents().then(stream => {
      eventHandler!.start(stream).catch(err => log.error("SSE error", { err }));
    }).catch(err => {
      log.warn("SSE 连接失败，流式推送将不可用。Event handler 将自动重试。", { err });
    });
  }

  // 8. 消息监听
  wsClient.on("message.text", frame => messageHandler.handleMessage(frame).catch(e => log.error("text", { err: e })));
  wsClient.on("message.image", frame => messageHandler.handleImageMessage(frame).catch(e => log.error("image", { err: e })));
  wsClient.on("message.mixed", frame => messageHandler.handleMixedMessage(frame).catch(e => log.error("mixed", { err: e })));
  wsClient.on("message.voice", frame => messageHandler.handleVoiceMessage(frame).catch(e => log.error("voice", { err: e })));
  wsClient.on("message.file", frame => messageHandler.handleFileMessage(frame).catch(e => log.error("file", { err: e })));
  wsClient.on("message.video", frame => messageHandler.handleVideoMessage(frame).catch(e => log.error("video", { err: e })));

  wsClient.on("event.enter_chat", frame => messageHandler.handleEnterChat(frame).catch(e => log.error("enter", { err: e })));
  wsClient.on("event.template_card_event", frame => messageHandler.handleCardEvent(frame).catch(e => log.error("card", { err: e })));
  wsClient.on("event.feedback_event", frame => {
    const userid = frame.body?.from?.userid;
    log.info(`💬 用户反馈: ${userid}`);
  });
  wsClient.on("event.disconnected_event", frame => {
    log.warn("🔌 服务端要求断开（可能有多端登录），SDK 将自动处理");
  });

  wsClient.on("connected", () => log.info("🔗 WebSocket 已连接"));
  wsClient.on("disconnected", reason => log.warn(`🔌 断开: ${reason}`));
  wsClient.on("reconnecting", attempt => log.info(`🔄 重连中 (第 ${attempt} 次)...`));
  wsClient.on("error", err => log.error(`WebSocket 错误: ${err.message}`));

  // Track actual connection state from SDK events
  let qiweiConnected = false;
  wsClient.on("authenticated", () => { qiweiConnected = true; console.log("✅ 企业微信认证成功\n"); });
  wsClient.on("disconnected", reason => { qiweiConnected = false; log.warn(`🔌 断开: ${reason}`); });

  wsClient.connect();

  // 9. 状态
  console.log("╔════════════════════════════════════════════════╗");
  console.log("║     OpenCode 企业微信桥接 运行中              ║");
  console.log("╠════════════════════════════════════════════════╣");
  console.log(`║  OpenCode: ${config.opencodeUrl.padEnd(36)} ║`);
  console.log(`║  流式:     ${(config.streaming ? "Markdown 实时推送" : "禁用").padEnd(36)} ║`);
  if (hookManager) console.log(`║  魂器:     ${"灵魂注入已启用".padEnd(36)} ║`);
  console.log("╚════════════════════════════════════════════════╝\n");

  // 10. Daemon 模式 — 写入状态文件供 systemd 监控
  let stopStatusWriter: (() => void) | undefined;
  if (options.daemon) {
    stopStatusWriter = startStatusWriter({
      isQiweiConnected: () => qiweiConnected,
      getOpencodeUrl: () => config.opencodeUrl,
    });
    console.log("📝 Daemon 模式: 状态文件已启用\n");
  }

  // 11. 全局错误处理
  process.on("uncaughtException", (err) => {
    log.error("未捕获的异常", { err: err.message, stack: err.stack });
    cleanup();
    setTimeout(() => process.exit(1), 1000);
  });
  process.on("unhandledRejection", (reason, promise) => {
    log.error("未处理的 Promise 拒绝", { reason });
  });

  // 12. 退出
  let cleaningUp = false;
  const cleanup = () => {
    if (cleaningUp) return;
    cleaningUp = true;
    log.info("正在关闭连接...");
    wsClient.disconnect();
    eventHandler?.stop();
    stopStatusWriter?.();
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}
