/** Normalized WhatsApp message — independent of Baileys internal types */
export interface WaMessage {
  messageId: string;
  timestamp: string;
  phoneNumber: string;
  contactName: string;
  chatId: string;
  chatName: string;
  messageDate: string; // DD-MM-YYYY
  messageTime: string; // HH:MM 24h
  text: string;
  mediaFilename?: string;
  mediaMimetype?: string;
  mediaBuffer?: Buffer; // transient — not stored
  mediaDriveId?: string;
  forwardedTime?: string;
  isForwarded: boolean;
  mentions?: string[]; // contact names resolved from @mention JIDs
}

export interface ActionItem {
  actionItemId: string;
  description: string;
  assignee: string;
  confidence: 'high' | 'low';
  status: 'open' | 'complete';
  sourceGroup: string; // chatName of the group where detected
  sourceChatId: string;
  createdDate: string; // ISO 8601
  completedDate?: string; // ISO 8601
  worldName: string;
}

export interface TriggerDefinition {
  name: string;
  pattern: string;
  type: 'exact' | 'startsWith' | 'regex' | 'contains' | 'any';
  chatId: string; // the chat where the trigger is listened for
  workflowName: string;
  cooldownMs: number;
  expiryMs: number; // max message age to fire trigger (0 = no expiry)
  sourceChatId: string; // resolved from workflow's sourceChat
  targetChatId?: string; // resolved from workflow's targetChat (forwarding only)
}

export interface TriggerMatch {
  triggerName: string;
  pattern: string;
  chatId: string; // the chat where the trigger fired
  workflowName: string;
  params: Record<string, string>; // regex groups / startsWith args
  sourceChatId: string;
  targetChatId?: string;
}

export interface WorkflowState {
  id: string;
  name: string;
  status: 'running' | 'paused' | 'completed' | 'failed';
  currentStep: number;
  data: Record<string, unknown>;
  startedAt: string;
  completedAt?: string;
}

export interface SendRequest {
  requestId: string;
  chatId: string;
  type: 'text' | 'image' | 'video' | 'document' | 'audio' | 'forward';
  text?: string;
  caption?: string;
  mediaBuffer?: Buffer;
  mimetype?: string;
  filename?: string;
  quotedMessageId?: string;
  workflowId?: string;
  rawMessage?: import('@whiskeysockets/baileys').WAMessage;
}

export interface SendResult {
  requestId: string;
  success: boolean;
  waMessageId?: string;
  error?: string;
  workflowId?: string;
}

export interface StorageSaveRequest {
  requestId: string;
  chatId: string;
  messages: WaMessage[];
  workflowId?: string;
}

export interface StorageSaveResult {
  requestId: string;
  success: boolean;
  savedCount: number;
  duplicateCount: number;
  error?: string;
  workflowId?: string;
}

export interface StorageQueryRequest {
  queryId: string;
  chatId: string;
  filter: Record<string, unknown>;
}

export interface StorageQueryResult {
  queryId: string;
  rows: WaMessage[];
}

export interface AIRequest {
  requestId: string;
  provider?: string;
  model?: string;
  systemPrompt?: string;
  userPrompt: string;
  messages?: WaMessage[];
  maxTokens?: number;
  workflowId?: string;
}

export interface AIResponse {
  requestId: string;
  success: boolean;
  content?: string;
  error?: string;
  tokensUsed?: number;
  workflowId?: string;
}
