import type { WAMessage } from '@whiskeysockets/baileys';
import type {
  WaMessage,
  ActionItem,
  TriggerMatch,
  WorkflowState,
  SendRequest,
  SendResult,
  StorageSaveRequest,
  StorageSaveResult,
  StorageQueryRequest,
  StorageQueryResult,
  AIRequest,
  AIResponse,
} from './types.js';

export interface EventMap {
  // Layer 1: Ingestion
  'message.raw': { message: WAMessage; chatId: string; isHistorical: boolean };
  'message.parsed': { message: WaMessage; isHistorical: boolean };
  'message.media.downloaded': {
    messageId: string;
    chatId: string;
    buffer: Buffer;
    mimetype: string;
    filename: string;
  };
  'media.recover.needed': { messageId: string; chatId: string };

  // Layer 2: Trigger Detection
  'trigger.detected': { trigger: TriggerMatch; sourceMessage: WaMessage };

  // Layer 3: Workflow Engine
  'workflow.started': {
    workflowId: string;
    name: string;
    state: WorkflowState;
  };
  'workflow.step': {
    workflowId: string;
    stepName: string;
    stepIndex: number;
  };
  'workflow.completed': {
    workflowId: string;
    name: string;
    result: 'success' | 'failure';
    error?: string;
  };

  // Layer 4: Storage
  'storage.save': StorageSaveRequest;
  'storage.saved': StorageSaveResult;
  'storage.query': StorageQueryRequest;
  'storage.query.result': StorageQueryResult;

  // Layer 5: AI
  'ai.request': AIRequest;
  'ai.response': AIResponse;

  // Layer 6: Dispatch
  'message.send': SendRequest;
  'message.sent': SendResult;

  // Action Items
  'actionitems.extraction.complete': {
    worldName: string;
    newItems: ActionItem[];
    completedItemIds: string[];
  };

  // System
  'connection.open': Record<string, never>;
  'connection.close': { reason: string; willReconnect: boolean };
  'connection.qr': { qr: string };
  'error': { module: string; error: Error; context?: Record<string, unknown> };
}
