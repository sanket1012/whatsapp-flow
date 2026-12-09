import type { WAMessage } from '@whiskeysockets/baileys';
import type { WaMessage, ActionItem, TriggerMatch, WorkflowState, SendRequest, SendResult, StorageSaveRequest, StorageSaveResult, StorageQueryRequest, StorageQueryResult, AIRequest, AIResponse } from './types.js';
export interface EventMap {
    'message.raw': {
        message: WAMessage;
        chatId: string;
        isHistorical: boolean;
    };
    'message.parsed': {
        message: WaMessage;
        isHistorical: boolean;
    };
    'message.media.downloaded': {
        messageId: string;
        chatId: string;
        buffer: Buffer;
        mimetype: string;
        filename: string;
    };
    'media.recover.needed': {
        messageId: string;
        chatId: string;
    };
    'trigger.detected': {
        trigger: TriggerMatch;
        sourceMessage: WaMessage;
    };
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
    'storage.save': StorageSaveRequest;
    'storage.saved': StorageSaveResult;
    'storage.query': StorageQueryRequest;
    'storage.query.result': StorageQueryResult;
    'ai.request': AIRequest;
    'ai.response': AIResponse;
    'message.send': SendRequest;
    'message.sent': SendResult;
    'actionitems.extraction.complete': {
        worldName: string;
        newItems: ActionItem[];
        completedItemIds: string[];
    };
    'connection.open': Record<string, never>;
    'connection.close': {
        reason: string;
        willReconnect: boolean;
    };
    'connection.qr': {
        qr: string;
    };
    'error': {
        module: string;
        error: Error;
        context?: Record<string, unknown>;
    };
}
//# sourceMappingURL=events.d.ts.map