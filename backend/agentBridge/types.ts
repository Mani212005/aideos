/**
 * File Description: Type definitions for the Aideos Agent Bridge Hub, task queue, and multi-channel dispatcher.
 * Inputs and outputs: TypeScript definitions -> types for agent tasks, events, and bridge state.
 * Used by: backend/agentBridge/contextBuilder.ts, backend/agentBridge/dispatcher.ts.
 */

import type { Film } from "../../src/dl/schema";

export type AgentEventType =
  | "auto_build_scenes"
  | "voiceover_ready"
  | "script_updated"
  | "ai_edit"
  | "custom_directive"
  | "produce_film"
  | "canvas_updated"
  | "design_film"
  | "reel_cut";

export type AgentTaskStatus =
  | "pending"
  | "claimed"
  | "completed"
  | "failed";

export type DispatchChannel =
  | "firstmate_inbox"
  | "mcp_queue"
  | "agent_run";

export interface AgentTaskContext {
  filmId: string;
  filmTitle: string;
  scriptText?: string;
  scriptPath?: string;
  film?: Film | null;
  /** The theme and accent the user chose for this project; binding on every design the agent makes. */
  theme?: { background: string; accent: string } | null;
  filmPath?: string;
  voiceoverPath?: string;
  voiceoverWordsPath?: string;
  voiceoverWords?: any[];
  durationSec?: number;
  shotCount?: number;
  customInstruction?: string;
  metadata?: Record<string, any>;
}

export interface AgentTask {
  id: string;
  eventType: AgentEventType;
  filmId: string;
  filmTitle: string;
  prompt: string;
  context: AgentTaskContext;
  createdAt: string;
  updatedAt: string;
  status: AgentTaskStatus;
  claimedBy?: string;
  claimedAt?: string;
  completedAt?: string;
  result?: any;
  error?: string;
  dispatchedChannels: DispatchChannel[];
  inboxMessagePath?: string;
}

export interface DispatchOptions {
  eventType: AgentEventType;
  filmId: string;
  filmTitle?: string;
  scriptText?: string;
  voiceoverFile?: string;
  durationSec?: number;
  shotCount?: number;
  customInstruction?: string;
  metadata?: Record<string, any>;
  inboxDir?: string;
}

export interface DispatchResult {
  ok: boolean;
  taskId: string;
  task: AgentTask;
  channels: DispatchChannel[];
  inboxMessagePath?: string;
  prompt: string;
  message: string;
}
