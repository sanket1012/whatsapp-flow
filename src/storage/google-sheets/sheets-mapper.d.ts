import type { WaMessage } from '../../core/types.js';
/** Column headers for the Google Sheet */
export declare const SHEET_HEADERS: readonly ["messageID", "timestamp", "phoneNumber", "contactName", "MessageDate", "MessageTime", "text", "media_filename", "media_drive_id", "Forwarded_Time"];
/** Convert a WaMessage to a sheet row object */
export declare function toRow(msg: WaMessage): Record<(typeof SHEET_HEADERS)[number], string>;
/** Convert a sheet row back to a WaMessage */
export declare function fromRow(row: Record<string, string>, chatId: string, chatName: string): WaMessage;
//# sourceMappingURL=sheets-mapper.d.ts.map