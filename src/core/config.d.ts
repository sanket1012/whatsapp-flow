import { z } from 'zod';
import type { TriggerDefinition } from './types.js';
declare const ChatDefinitionSchema: z.ZodObject<{
    id: z.ZodUnion<[z.ZodString, z.ZodArray<z.ZodString, "many">]>;
    name: z.ZodString;
}, "strip", z.ZodTypeAny, {
    id: string | string[];
    name: string;
}, {
    id: string | string[];
    name: string;
}>;
declare const WorkflowSchema: z.ZodDiscriminatedUnion<"type", [z.ZodObject<{
    name: z.ZodString;
    type: z.ZodLiteral<"capture">;
    sourceChat: z.ZodString;
    storage: z.ZodObject<{
        sheetTab: z.ZodString;
        captureMedia: z.ZodDefault<z.ZodBoolean>;
    }, "strip", z.ZodTypeAny, {
        sheetTab: string;
        captureMedia: boolean;
    }, {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    }>;
    trigger: z.ZodOptional<z.ZodUndefined>;
    options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}, "strip", z.ZodTypeAny, {
    options: Record<string, unknown>;
    type: "capture";
    name: string;
    sourceChat: string;
    storage: {
        sheetTab: string;
        captureMedia: boolean;
    };
    trigger?: undefined;
}, {
    type: "capture";
    name: string;
    sourceChat: string;
    storage: {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    };
    options?: Record<string, unknown> | undefined;
    trigger?: undefined;
}>, z.ZodObject<{
    name: z.ZodString;
    type: z.ZodLiteral<"forwarding">;
    sourceChat: z.ZodString;
    targetChat: z.ZodString;
    trigger: z.ZodObject<{
        chat: z.ZodString;
        pattern: z.ZodDefault<z.ZodString>;
        matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
        cooldownMs: z.ZodDefault<z.ZodNumber>;
        expiryMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    }, {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    }>;
    storage: z.ZodOptional<z.ZodObject<{
        sheetTab: z.ZodString;
        captureMedia: z.ZodDefault<z.ZodBoolean>;
    }, "strip", z.ZodTypeAny, {
        sheetTab: string;
        captureMedia: boolean;
    }, {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    }>>;
    options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}, "strip", z.ZodTypeAny, {
    options: Record<string, unknown>;
    type: "forwarding";
    name: string;
    sourceChat: string;
    trigger: {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    };
    targetChat: string;
    storage?: {
        sheetTab: string;
        captureMedia: boolean;
    } | undefined;
}, {
    type: "forwarding";
    name: string;
    sourceChat: string;
    trigger: {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    };
    targetChat: string;
    options?: Record<string, unknown> | undefined;
    storage?: {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    } | undefined;
}>, z.ZodObject<{
    name: z.ZodString;
    type: z.ZodLiteral<"summary">;
    sourceChat: z.ZodString;
    trigger: z.ZodObject<{
        chat: z.ZodString;
        pattern: z.ZodDefault<z.ZodString>;
        matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
        cooldownMs: z.ZodDefault<z.ZodNumber>;
        expiryMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    }, {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    }>;
    storage: z.ZodOptional<z.ZodObject<{
        sheetTab: z.ZodString;
        captureMedia: z.ZodDefault<z.ZodBoolean>;
    }, "strip", z.ZodTypeAny, {
        sheetTab: string;
        captureMedia: boolean;
    }, {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    }>>;
    options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}, "strip", z.ZodTypeAny, {
    options: Record<string, unknown>;
    type: "summary";
    name: string;
    sourceChat: string;
    trigger: {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    };
    storage?: {
        sheetTab: string;
        captureMedia: boolean;
    } | undefined;
}, {
    type: "summary";
    name: string;
    sourceChat: string;
    trigger: {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    };
    options?: Record<string, unknown> | undefined;
    storage?: {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    } | undefined;
}>, z.ZodObject<{
    name: z.ZodString;
    type: z.ZodLiteral<"custom">;
    sourceChat: z.ZodString;
    workflowHandler: z.ZodString;
    trigger: z.ZodOptional<z.ZodObject<{
        chat: z.ZodString;
        pattern: z.ZodDefault<z.ZodString>;
        matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
        cooldownMs: z.ZodDefault<z.ZodNumber>;
        expiryMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    }, {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    }>>;
    storage: z.ZodOptional<z.ZodObject<{
        sheetTab: z.ZodString;
        captureMedia: z.ZodDefault<z.ZodBoolean>;
    }, "strip", z.ZodTypeAny, {
        sheetTab: string;
        captureMedia: boolean;
    }, {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    }>>;
    params: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodString>>;
    options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
}, "strip", z.ZodTypeAny, {
    params: Record<string, string>;
    options: Record<string, unknown>;
    type: "custom";
    name: string;
    sourceChat: string;
    workflowHandler: string;
    storage?: {
        sheetTab: string;
        captureMedia: boolean;
    } | undefined;
    trigger?: {
        chat: string;
        pattern: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        cooldownMs: number;
        expiryMs: number;
    } | undefined;
}, {
    type: "custom";
    name: string;
    sourceChat: string;
    workflowHandler: string;
    params?: Record<string, string> | undefined;
    options?: Record<string, unknown> | undefined;
    storage?: {
        sheetTab: string;
        captureMedia?: boolean | undefined;
    } | undefined;
    trigger?: {
        chat: string;
        matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
        pattern?: string | undefined;
        cooldownMs?: number | undefined;
        expiryMs?: number | undefined;
    } | undefined;
}>]>;
declare const ActionItemConfigSchema: z.ZodObject<{
    sheetTab: z.ZodString;
    batchIntervalMs: z.ZodDefault<z.ZodNumber>;
}, "strip", z.ZodTypeAny, {
    sheetTab: string;
    batchIntervalMs: number;
}, {
    sheetTab: string;
    batchIntervalMs?: number | undefined;
}>;
declare const WorldSchema: z.ZodObject<{
    chats: z.ZodArray<z.ZodString, "many">;
    actionItems: z.ZodOptional<z.ZodObject<{
        sheetTab: z.ZodString;
        batchIntervalMs: z.ZodDefault<z.ZodNumber>;
    }, "strip", z.ZodTypeAny, {
        sheetTab: string;
        batchIntervalMs: number;
    }, {
        sheetTab: string;
        batchIntervalMs?: number | undefined;
    }>>;
    workflows: z.ZodArray<z.ZodDiscriminatedUnion<"type", [z.ZodObject<{
        name: z.ZodString;
        type: z.ZodLiteral<"capture">;
        sourceChat: z.ZodString;
        storage: z.ZodObject<{
            sheetTab: z.ZodString;
            captureMedia: z.ZodDefault<z.ZodBoolean>;
        }, "strip", z.ZodTypeAny, {
            sheetTab: string;
            captureMedia: boolean;
        }, {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        }>;
        trigger: z.ZodOptional<z.ZodUndefined>;
        options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    }, "strip", z.ZodTypeAny, {
        options: Record<string, unknown>;
        type: "capture";
        name: string;
        sourceChat: string;
        storage: {
            sheetTab: string;
            captureMedia: boolean;
        };
        trigger?: undefined;
    }, {
        type: "capture";
        name: string;
        sourceChat: string;
        storage: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        };
        options?: Record<string, unknown> | undefined;
        trigger?: undefined;
    }>, z.ZodObject<{
        name: z.ZodString;
        type: z.ZodLiteral<"forwarding">;
        sourceChat: z.ZodString;
        targetChat: z.ZodString;
        trigger: z.ZodObject<{
            chat: z.ZodString;
            pattern: z.ZodDefault<z.ZodString>;
            matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
            cooldownMs: z.ZodDefault<z.ZodNumber>;
            expiryMs: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        }, {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        }>;
        storage: z.ZodOptional<z.ZodObject<{
            sheetTab: z.ZodString;
            captureMedia: z.ZodDefault<z.ZodBoolean>;
        }, "strip", z.ZodTypeAny, {
            sheetTab: string;
            captureMedia: boolean;
        }, {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        }>>;
        options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    }, "strip", z.ZodTypeAny, {
        options: Record<string, unknown>;
        type: "forwarding";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        };
        targetChat: string;
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
    }, {
        type: "forwarding";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        };
        targetChat: string;
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
    }>, z.ZodObject<{
        name: z.ZodString;
        type: z.ZodLiteral<"summary">;
        sourceChat: z.ZodString;
        trigger: z.ZodObject<{
            chat: z.ZodString;
            pattern: z.ZodDefault<z.ZodString>;
            matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
            cooldownMs: z.ZodDefault<z.ZodNumber>;
            expiryMs: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        }, {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        }>;
        storage: z.ZodOptional<z.ZodObject<{
            sheetTab: z.ZodString;
            captureMedia: z.ZodDefault<z.ZodBoolean>;
        }, "strip", z.ZodTypeAny, {
            sheetTab: string;
            captureMedia: boolean;
        }, {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        }>>;
        options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    }, "strip", z.ZodTypeAny, {
        options: Record<string, unknown>;
        type: "summary";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        };
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
    }, {
        type: "summary";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        };
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
    }>, z.ZodObject<{
        name: z.ZodString;
        type: z.ZodLiteral<"custom">;
        sourceChat: z.ZodString;
        workflowHandler: z.ZodString;
        trigger: z.ZodOptional<z.ZodObject<{
            chat: z.ZodString;
            pattern: z.ZodDefault<z.ZodString>;
            matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
            cooldownMs: z.ZodDefault<z.ZodNumber>;
            expiryMs: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        }, {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        }>>;
        storage: z.ZodOptional<z.ZodObject<{
            sheetTab: z.ZodString;
            captureMedia: z.ZodDefault<z.ZodBoolean>;
        }, "strip", z.ZodTypeAny, {
            sheetTab: string;
            captureMedia: boolean;
        }, {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        }>>;
        params: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodString>>;
        options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
    }, "strip", z.ZodTypeAny, {
        params: Record<string, string>;
        options: Record<string, unknown>;
        type: "custom";
        name: string;
        sourceChat: string;
        workflowHandler: string;
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
        trigger?: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        } | undefined;
    }, {
        type: "custom";
        name: string;
        sourceChat: string;
        workflowHandler: string;
        params?: Record<string, string> | undefined;
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
        trigger?: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        } | undefined;
    }>]>, "many">;
}, "strip", z.ZodTypeAny, {
    chats: string[];
    workflows: ({
        options: Record<string, unknown>;
        type: "capture";
        name: string;
        sourceChat: string;
        storage: {
            sheetTab: string;
            captureMedia: boolean;
        };
        trigger?: undefined;
    } | {
        options: Record<string, unknown>;
        type: "forwarding";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        };
        targetChat: string;
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
    } | {
        options: Record<string, unknown>;
        type: "summary";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        };
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
    } | {
        params: Record<string, string>;
        options: Record<string, unknown>;
        type: "custom";
        name: string;
        sourceChat: string;
        workflowHandler: string;
        storage?: {
            sheetTab: string;
            captureMedia: boolean;
        } | undefined;
        trigger?: {
            chat: string;
            pattern: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            cooldownMs: number;
            expiryMs: number;
        } | undefined;
    })[];
    actionItems?: {
        sheetTab: string;
        batchIntervalMs: number;
    } | undefined;
}, {
    chats: string[];
    workflows: ({
        type: "capture";
        name: string;
        sourceChat: string;
        storage: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        };
        options?: Record<string, unknown> | undefined;
        trigger?: undefined;
    } | {
        type: "forwarding";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        };
        targetChat: string;
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
    } | {
        type: "summary";
        name: string;
        sourceChat: string;
        trigger: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        };
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
    } | {
        type: "custom";
        name: string;
        sourceChat: string;
        workflowHandler: string;
        params?: Record<string, string> | undefined;
        options?: Record<string, unknown> | undefined;
        storage?: {
            sheetTab: string;
            captureMedia?: boolean | undefined;
        } | undefined;
        trigger?: {
            chat: string;
            matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
            pattern?: string | undefined;
            cooldownMs?: number | undefined;
            expiryMs?: number | undefined;
        } | undefined;
    })[];
    actionItems?: {
        sheetTab: string;
        batchIntervalMs?: number | undefined;
    } | undefined;
}>;
declare const ConfigSchema: z.ZodEffects<z.ZodObject<{
    app: z.ZodObject<{
        name: z.ZodDefault<z.ZodString>;
        logLevel: z.ZodDefault<z.ZodEnum<["debug", "info", "warn", "error"]>>;
        triggerPrefix: z.ZodDefault<z.ZodString>;
    }, "strip", z.ZodTypeAny, {
        name: string;
        logLevel: "debug" | "info" | "warn" | "error";
        triggerPrefix: string;
    }, {
        name?: string | undefined;
        logLevel?: "debug" | "info" | "warn" | "error" | undefined;
        triggerPrefix?: string | undefined;
    }>;
    baileys: z.ZodObject<{
        authDir: z.ZodDefault<z.ZodString>;
        syncFullHistory: z.ZodDefault<z.ZodBoolean>;
        markOnlineOnConnect: z.ZodDefault<z.ZodBoolean>;
        reconnect: z.ZodObject<{
            maxRetries: z.ZodDefault<z.ZodNumber>;
            baseDelayMs: z.ZodDefault<z.ZodNumber>;
            maxDelayMs: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            maxRetries: number;
            baseDelayMs: number;
            maxDelayMs: number;
        }, {
            maxRetries?: number | undefined;
            baseDelayMs?: number | undefined;
            maxDelayMs?: number | undefined;
        }>;
    }, "strip", z.ZodTypeAny, {
        authDir: string;
        syncFullHistory: boolean;
        markOnlineOnConnect: boolean;
        reconnect: {
            maxRetries: number;
            baseDelayMs: number;
            maxDelayMs: number;
        };
    }, {
        reconnect: {
            maxRetries?: number | undefined;
            baseDelayMs?: number | undefined;
            maxDelayMs?: number | undefined;
        };
        authDir?: string | undefined;
        syncFullHistory?: boolean | undefined;
        markOnlineOnConnect?: boolean | undefined;
    }>;
    chats: z.ZodRecord<z.ZodString, z.ZodObject<{
        id: z.ZodUnion<[z.ZodString, z.ZodArray<z.ZodString, "many">]>;
        name: z.ZodString;
    }, "strip", z.ZodTypeAny, {
        id: string | string[];
        name: string;
    }, {
        id: string | string[];
        name: string;
    }>>;
    worlds: z.ZodRecord<z.ZodString, z.ZodObject<{
        chats: z.ZodArray<z.ZodString, "many">;
        actionItems: z.ZodOptional<z.ZodObject<{
            sheetTab: z.ZodString;
            batchIntervalMs: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            sheetTab: string;
            batchIntervalMs: number;
        }, {
            sheetTab: string;
            batchIntervalMs?: number | undefined;
        }>>;
        workflows: z.ZodArray<z.ZodDiscriminatedUnion<"type", [z.ZodObject<{
            name: z.ZodString;
            type: z.ZodLiteral<"capture">;
            sourceChat: z.ZodString;
            storage: z.ZodObject<{
                sheetTab: z.ZodString;
                captureMedia: z.ZodDefault<z.ZodBoolean>;
            }, "strip", z.ZodTypeAny, {
                sheetTab: string;
                captureMedia: boolean;
            }, {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            }>;
            trigger: z.ZodOptional<z.ZodUndefined>;
            options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
        }, "strip", z.ZodTypeAny, {
            options: Record<string, unknown>;
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia: boolean;
            };
            trigger?: undefined;
        }, {
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            };
            options?: Record<string, unknown> | undefined;
            trigger?: undefined;
        }>, z.ZodObject<{
            name: z.ZodString;
            type: z.ZodLiteral<"forwarding">;
            sourceChat: z.ZodString;
            targetChat: z.ZodString;
            trigger: z.ZodObject<{
                chat: z.ZodString;
                pattern: z.ZodDefault<z.ZodString>;
                matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
                cooldownMs: z.ZodDefault<z.ZodNumber>;
                expiryMs: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            }, {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            }>;
            storage: z.ZodOptional<z.ZodObject<{
                sheetTab: z.ZodString;
                captureMedia: z.ZodDefault<z.ZodBoolean>;
            }, "strip", z.ZodTypeAny, {
                sheetTab: string;
                captureMedia: boolean;
            }, {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            }>>;
            options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
        }, "strip", z.ZodTypeAny, {
            options: Record<string, unknown>;
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            targetChat: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        }, {
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            targetChat: string;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        }>, z.ZodObject<{
            name: z.ZodString;
            type: z.ZodLiteral<"summary">;
            sourceChat: z.ZodString;
            trigger: z.ZodObject<{
                chat: z.ZodString;
                pattern: z.ZodDefault<z.ZodString>;
                matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
                cooldownMs: z.ZodDefault<z.ZodNumber>;
                expiryMs: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            }, {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            }>;
            storage: z.ZodOptional<z.ZodObject<{
                sheetTab: z.ZodString;
                captureMedia: z.ZodDefault<z.ZodBoolean>;
            }, "strip", z.ZodTypeAny, {
                sheetTab: string;
                captureMedia: boolean;
            }, {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            }>>;
            options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
        }, "strip", z.ZodTypeAny, {
            options: Record<string, unknown>;
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        }, {
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        }>, z.ZodObject<{
            name: z.ZodString;
            type: z.ZodLiteral<"custom">;
            sourceChat: z.ZodString;
            workflowHandler: z.ZodString;
            trigger: z.ZodOptional<z.ZodObject<{
                chat: z.ZodString;
                pattern: z.ZodDefault<z.ZodString>;
                matchType: z.ZodEnum<["exact", "startsWith", "regex", "contains", "any"]>;
                cooldownMs: z.ZodDefault<z.ZodNumber>;
                expiryMs: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            }, {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            }>>;
            storage: z.ZodOptional<z.ZodObject<{
                sheetTab: z.ZodString;
                captureMedia: z.ZodDefault<z.ZodBoolean>;
            }, "strip", z.ZodTypeAny, {
                sheetTab: string;
                captureMedia: boolean;
            }, {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            }>>;
            params: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodString>>;
            options: z.ZodDefault<z.ZodRecord<z.ZodString, z.ZodUnknown>>;
        }, "strip", z.ZodTypeAny, {
            params: Record<string, string>;
            options: Record<string, unknown>;
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
            trigger?: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            } | undefined;
        }, {
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            params?: Record<string, string> | undefined;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
            trigger?: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            } | undefined;
        }>]>, "many">;
    }, "strip", z.ZodTypeAny, {
        chats: string[];
        workflows: ({
            options: Record<string, unknown>;
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia: boolean;
            };
            trigger?: undefined;
        } | {
            options: Record<string, unknown>;
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            targetChat: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            options: Record<string, unknown>;
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            params: Record<string, string>;
            options: Record<string, unknown>;
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
            trigger?: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs: number;
        } | undefined;
    }, {
        chats: string[];
        workflows: ({
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            };
            options?: Record<string, unknown> | undefined;
            trigger?: undefined;
        } | {
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            targetChat: string;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            params?: Record<string, string> | undefined;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
            trigger?: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs?: number | undefined;
        } | undefined;
    }>>;
    storage: z.ZodObject<{
        type: z.ZodDefault<z.ZodString>;
        googleSheets: z.ZodOptional<z.ZodObject<{
            spreadsheetId: z.ZodString;
        }, "strip", z.ZodTypeAny, {
            spreadsheetId: string;
        }, {
            spreadsheetId: string;
        }>>;
        googleDrive: z.ZodOptional<z.ZodObject<{
            folderId: z.ZodString;
        }, "strip", z.ZodTypeAny, {
            folderId: string;
        }, {
            folderId: string;
        }>>;
        localStorage: z.ZodOptional<z.ZodObject<{
            mediaDir: z.ZodDefault<z.ZodString>;
        }, "strip", z.ZodTypeAny, {
            mediaDir: string;
        }, {
            mediaDir?: string | undefined;
        }>>;
        cache: z.ZodOptional<z.ZodObject<{
            messageIdsTTLSeconds: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            messageIdsTTLSeconds: number;
        }, {
            messageIdsTTLSeconds?: number | undefined;
        }>>;
    }, "strip", z.ZodTypeAny, {
        type: string;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir: string;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds: number;
        } | undefined;
    }, {
        type?: string | undefined;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir?: string | undefined;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds?: number | undefined;
        } | undefined;
    }>;
    ai: z.ZodOptional<z.ZodObject<{
        defaultProvider: z.ZodDefault<z.ZodString>;
        providers: z.ZodOptional<z.ZodObject<{
            claude: z.ZodOptional<z.ZodObject<{
                model: z.ZodDefault<z.ZodString>;
                maxTokens: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                model: string;
                maxTokens: number;
            }, {
                model?: string | undefined;
                maxTokens?: number | undefined;
            }>>;
            openai: z.ZodOptional<z.ZodObject<{
                model: z.ZodDefault<z.ZodString>;
                maxTokens: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                model: string;
                maxTokens: number;
            }, {
                model?: string | undefined;
                maxTokens?: number | undefined;
            }>>;
            gemini: z.ZodOptional<z.ZodObject<{
                model: z.ZodDefault<z.ZodString>;
                maxTokens: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                model: string;
                maxTokens: number;
            }, {
                model?: string | undefined;
                maxTokens?: number | undefined;
            }>>;
            ollama: z.ZodOptional<z.ZodObject<{
                endpoint: z.ZodDefault<z.ZodString>;
                model: z.ZodDefault<z.ZodString>;
                maxTokens: z.ZodDefault<z.ZodNumber>;
            }, "strip", z.ZodTypeAny, {
                model: string;
                maxTokens: number;
                endpoint: string;
            }, {
                model?: string | undefined;
                maxTokens?: number | undefined;
                endpoint?: string | undefined;
            }>>;
        }, "strip", z.ZodTypeAny, {
            claude?: {
                model: string;
                maxTokens: number;
            } | undefined;
            openai?: {
                model: string;
                maxTokens: number;
            } | undefined;
            gemini?: {
                model: string;
                maxTokens: number;
            } | undefined;
            ollama?: {
                model: string;
                maxTokens: number;
                endpoint: string;
            } | undefined;
        }, {
            claude?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            openai?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            gemini?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            ollama?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
                endpoint?: string | undefined;
            } | undefined;
        }>>;
    }, "strip", z.ZodTypeAny, {
        defaultProvider: string;
        providers?: {
            claude?: {
                model: string;
                maxTokens: number;
            } | undefined;
            openai?: {
                model: string;
                maxTokens: number;
            } | undefined;
            gemini?: {
                model: string;
                maxTokens: number;
            } | undefined;
            ollama?: {
                model: string;
                maxTokens: number;
                endpoint: string;
            } | undefined;
        } | undefined;
    }, {
        defaultProvider?: string | undefined;
        providers?: {
            claude?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            openai?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            gemini?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            ollama?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
                endpoint?: string | undefined;
            } | undefined;
        } | undefined;
    }>>;
    dispatch: z.ZodOptional<z.ZodObject<{
        rateLimit: z.ZodOptional<z.ZodObject<{
            minDelayMs: z.ZodDefault<z.ZodNumber>;
            maxDelayMs: z.ZodDefault<z.ZodNumber>;
            burstLimit: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            maxDelayMs: number;
            minDelayMs: number;
            burstLimit: number;
        }, {
            maxDelayMs?: number | undefined;
            minDelayMs?: number | undefined;
            burstLimit?: number | undefined;
        }>>;
        queue: z.ZodOptional<z.ZodObject<{
            maxQueueSize: z.ZodDefault<z.ZodNumber>;
        }, "strip", z.ZodTypeAny, {
            maxQueueSize: number;
        }, {
            maxQueueSize?: number | undefined;
        }>>;
    }, "strip", z.ZodTypeAny, {
        rateLimit?: {
            maxDelayMs: number;
            minDelayMs: number;
            burstLimit: number;
        } | undefined;
        queue?: {
            maxQueueSize: number;
        } | undefined;
    }, {
        rateLimit?: {
            maxDelayMs?: number | undefined;
            minDelayMs?: number | undefined;
            burstLimit?: number | undefined;
        } | undefined;
        queue?: {
            maxQueueSize?: number | undefined;
        } | undefined;
    }>>;
}, "strip", z.ZodTypeAny, {
    storage: {
        type: string;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir: string;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds: number;
        } | undefined;
    };
    chats: Record<string, {
        id: string | string[];
        name: string;
    }>;
    app: {
        name: string;
        logLevel: "debug" | "info" | "warn" | "error";
        triggerPrefix: string;
    };
    baileys: {
        authDir: string;
        syncFullHistory: boolean;
        markOnlineOnConnect: boolean;
        reconnect: {
            maxRetries: number;
            baseDelayMs: number;
            maxDelayMs: number;
        };
    };
    worlds: Record<string, {
        chats: string[];
        workflows: ({
            options: Record<string, unknown>;
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia: boolean;
            };
            trigger?: undefined;
        } | {
            options: Record<string, unknown>;
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            targetChat: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            options: Record<string, unknown>;
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            params: Record<string, string>;
            options: Record<string, unknown>;
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
            trigger?: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs: number;
        } | undefined;
    }>;
    ai?: {
        defaultProvider: string;
        providers?: {
            claude?: {
                model: string;
                maxTokens: number;
            } | undefined;
            openai?: {
                model: string;
                maxTokens: number;
            } | undefined;
            gemini?: {
                model: string;
                maxTokens: number;
            } | undefined;
            ollama?: {
                model: string;
                maxTokens: number;
                endpoint: string;
            } | undefined;
        } | undefined;
    } | undefined;
    dispatch?: {
        rateLimit?: {
            maxDelayMs: number;
            minDelayMs: number;
            burstLimit: number;
        } | undefined;
        queue?: {
            maxQueueSize: number;
        } | undefined;
    } | undefined;
}, {
    storage: {
        type?: string | undefined;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir?: string | undefined;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds?: number | undefined;
        } | undefined;
    };
    chats: Record<string, {
        id: string | string[];
        name: string;
    }>;
    app: {
        name?: string | undefined;
        logLevel?: "debug" | "info" | "warn" | "error" | undefined;
        triggerPrefix?: string | undefined;
    };
    baileys: {
        reconnect: {
            maxRetries?: number | undefined;
            baseDelayMs?: number | undefined;
            maxDelayMs?: number | undefined;
        };
        authDir?: string | undefined;
        syncFullHistory?: boolean | undefined;
        markOnlineOnConnect?: boolean | undefined;
    };
    worlds: Record<string, {
        chats: string[];
        workflows: ({
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            };
            options?: Record<string, unknown> | undefined;
            trigger?: undefined;
        } | {
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            targetChat: string;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            params?: Record<string, string> | undefined;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
            trigger?: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs?: number | undefined;
        } | undefined;
    }>;
    ai?: {
        defaultProvider?: string | undefined;
        providers?: {
            claude?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            openai?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            gemini?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            ollama?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
                endpoint?: string | undefined;
            } | undefined;
        } | undefined;
    } | undefined;
    dispatch?: {
        rateLimit?: {
            maxDelayMs?: number | undefined;
            minDelayMs?: number | undefined;
            burstLimit?: number | undefined;
        } | undefined;
        queue?: {
            maxQueueSize?: number | undefined;
        } | undefined;
    } | undefined;
}>, {
    storage: {
        type: string;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir: string;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds: number;
        } | undefined;
    };
    chats: Record<string, {
        id: string | string[];
        name: string;
    }>;
    app: {
        name: string;
        logLevel: "debug" | "info" | "warn" | "error";
        triggerPrefix: string;
    };
    baileys: {
        authDir: string;
        syncFullHistory: boolean;
        markOnlineOnConnect: boolean;
        reconnect: {
            maxRetries: number;
            baseDelayMs: number;
            maxDelayMs: number;
        };
    };
    worlds: Record<string, {
        chats: string[];
        workflows: ({
            options: Record<string, unknown>;
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia: boolean;
            };
            trigger?: undefined;
        } | {
            options: Record<string, unknown>;
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            targetChat: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            options: Record<string, unknown>;
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            };
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
        } | {
            params: Record<string, string>;
            options: Record<string, unknown>;
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            storage?: {
                sheetTab: string;
                captureMedia: boolean;
            } | undefined;
            trigger?: {
                chat: string;
                pattern: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                cooldownMs: number;
                expiryMs: number;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs: number;
        } | undefined;
    }>;
    ai?: {
        defaultProvider: string;
        providers?: {
            claude?: {
                model: string;
                maxTokens: number;
            } | undefined;
            openai?: {
                model: string;
                maxTokens: number;
            } | undefined;
            gemini?: {
                model: string;
                maxTokens: number;
            } | undefined;
            ollama?: {
                model: string;
                maxTokens: number;
                endpoint: string;
            } | undefined;
        } | undefined;
    } | undefined;
    dispatch?: {
        rateLimit?: {
            maxDelayMs: number;
            minDelayMs: number;
            burstLimit: number;
        } | undefined;
        queue?: {
            maxQueueSize: number;
        } | undefined;
    } | undefined;
}, {
    storage: {
        type?: string | undefined;
        googleSheets?: {
            spreadsheetId: string;
        } | undefined;
        googleDrive?: {
            folderId: string;
        } | undefined;
        localStorage?: {
            mediaDir?: string | undefined;
        } | undefined;
        cache?: {
            messageIdsTTLSeconds?: number | undefined;
        } | undefined;
    };
    chats: Record<string, {
        id: string | string[];
        name: string;
    }>;
    app: {
        name?: string | undefined;
        logLevel?: "debug" | "info" | "warn" | "error" | undefined;
        triggerPrefix?: string | undefined;
    };
    baileys: {
        reconnect: {
            maxRetries?: number | undefined;
            baseDelayMs?: number | undefined;
            maxDelayMs?: number | undefined;
        };
        authDir?: string | undefined;
        syncFullHistory?: boolean | undefined;
        markOnlineOnConnect?: boolean | undefined;
    };
    worlds: Record<string, {
        chats: string[];
        workflows: ({
            type: "capture";
            name: string;
            sourceChat: string;
            storage: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            };
            options?: Record<string, unknown> | undefined;
            trigger?: undefined;
        } | {
            type: "forwarding";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            targetChat: string;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "summary";
            name: string;
            sourceChat: string;
            trigger: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            };
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
        } | {
            type: "custom";
            name: string;
            sourceChat: string;
            workflowHandler: string;
            params?: Record<string, string> | undefined;
            options?: Record<string, unknown> | undefined;
            storage?: {
                sheetTab: string;
                captureMedia?: boolean | undefined;
            } | undefined;
            trigger?: {
                chat: string;
                matchType: "exact" | "startsWith" | "regex" | "contains" | "any";
                pattern?: string | undefined;
                cooldownMs?: number | undefined;
                expiryMs?: number | undefined;
            } | undefined;
        })[];
        actionItems?: {
            sheetTab: string;
            batchIntervalMs?: number | undefined;
        } | undefined;
    }>;
    ai?: {
        defaultProvider?: string | undefined;
        providers?: {
            claude?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            openai?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            gemini?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
            } | undefined;
            ollama?: {
                model?: string | undefined;
                maxTokens?: number | undefined;
                endpoint?: string | undefined;
            } | undefined;
        } | undefined;
    } | undefined;
    dispatch?: {
        rateLimit?: {
            maxDelayMs?: number | undefined;
            minDelayMs?: number | undefined;
            burstLimit?: number | undefined;
        } | undefined;
        queue?: {
            maxQueueSize?: number | undefined;
        } | undefined;
    } | undefined;
}>;
export type AppConfig = z.infer<typeof ConfigSchema>;
export type WorkflowConfig = z.infer<typeof WorkflowSchema>;
export type ChatDefinition = z.infer<typeof ChatDefinitionSchema>;
export type WorldConfig = z.infer<typeof WorldSchema>;
export type ActionItemConfig = z.infer<typeof ActionItemConfigSchema>;
export interface IngestionTarget {
    chatId: string;
    chatAlias: string;
    sheetTab: string | null;
    captureMedia: boolean;
    needsStorage: boolean;
}
export interface ResolvedWorkflow {
    name: string;
    type: string;
    sourceChatId: string;
    sourceChatAlias: string;
    targetChatId?: string;
    triggerChatId?: string;
    triggerPattern?: string;
    triggerMatchType?: string;
    triggerCooldownMs?: number;
    sheetTab?: string;
    options: Record<string, unknown>;
}
export interface ResolvedWorld {
    name: string;
    chatIds: Set<string>;
    chatAliases: string[];
    workflowNames: string[];
    actionItems?: ResolvedActionItemConfig;
}
export interface ResolvedActionItemConfig {
    sheetTab: string;
    batchIntervalMs: number;
    worldName: string;
    /** Chat IDs of all groups in this world (for querying message sheets) */
    chatIds: Set<string>;
}
export interface ResolvedConfig {
    monitoredChatIds: Set<string>;
    chatNameMap: Map<string, string>;
    altIdToCanonical: Map<string, string>;
    ingestionTargets: Map<string, IngestionTarget>;
    triggerDefinitions: TriggerDefinition[];
    workflowMap: Map<string, ResolvedWorkflow>;
    sheetTabs: string[];
    worlds: Map<string, ResolvedWorld>;
    actionItemConfigs: ResolvedActionItemConfig[];
    chatIdToWorlds: Map<string, string[]>;
}
export declare function resolveConfig(config: AppConfig): ResolvedConfig;
export declare function loadConfig(path?: string): AppConfig;
export {};
//# sourceMappingURL=config.d.ts.map