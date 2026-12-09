import type { ActionItem } from '../core/types.js';
export declare const ACTION_ITEM_HEADERS: readonly ["ActionItemID", "Description", "Assignee", "Confidence", "Status", "SourceGroup", "CreatedDate", "CompletedDate"];
export declare function actionItemToRow(item: ActionItem): Record<(typeof ACTION_ITEM_HEADERS)[number], string>;
export declare function rowToActionItem(row: Record<string, string>, worldName: string): ActionItem;
//# sourceMappingURL=action-item-mapper.d.ts.map