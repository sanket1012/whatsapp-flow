/** Normalized WhatsApp message — independent of Baileys internal types */
export interface WaMessage {
    messageId: string;
    timestamp: string;
    phoneNumber: string;
    contactName: string;
    chatId: string;
    chatName: string;
    messageDate: string;
    messageTime: string;
    text: string;
    mediaFilename?: string;
    mediaMimetype?: string;
    mediaBuffer?: Buffer;
    mediaDriveId?: string;
    forwardedTime?: string;
    isForwarded: boolean;
    mentions?: string[];
}
export interface ActionItem {
    actionItemId: string;
    description: string;
    assignee: string;
    confidence: 'high' | 'low';
    status: 'open' | 'complete';
    sourceGroup: string;
    sourceChatId: string;
    createdDate: string;
    completedDate?: string;
    worldName: string;
}
export interface TriggerDefinition {
    name: string;
    pattern: string;
    type: 'exact' | 'startsWith' | 'regex' | 'contains' | 'any';
    chatId: string;
    workflowName: string;
    cooldownMs: number;
    expiryMs: number;
    sourceChatId: string;
    targetChatId?: string;
}
export interface TriggerMatch {
    triggerName: string;
    pattern: string;
    chatId: string;
    workflowName: string;
    params: Record<string, string>;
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
//# sourceMappingURL=types.d.ts.map