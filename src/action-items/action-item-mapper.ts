import type { ActionItem } from '../core/types.js';

export const ACTION_ITEM_HEADERS = [
  'ActionItemID',
  'Description',
  'Assignee',
  'Confidence',
  'Status',
  'SourceGroup',
  'CreatedDate',
  'CompletedDate',
] as const;

export function actionItemToRow(
  item: ActionItem,
): Record<(typeof ACTION_ITEM_HEADERS)[number], string> {
  return {
    ActionItemID: item.actionItemId,
    Description: item.description,
    Assignee: item.assignee,
    Confidence: item.confidence,
    Status: item.status,
    SourceGroup: item.sourceGroup,
    CreatedDate: item.createdDate,
    CompletedDate: item.completedDate || '',
  };
}

export function rowToActionItem(
  row: Record<string, string>,
  worldName: string,
): ActionItem {
  return {
    actionItemId: row['ActionItemID'] || '',
    description: row['Description'] || '',
    assignee: row['Assignee'] || '',
    confidence: (row['Confidence'] as 'high' | 'low') || 'low',
    status: (row['Status'] as 'open' | 'complete') || 'open',
    sourceGroup: row['SourceGroup'] || '',
    sourceChatId: '',
    createdDate: row['CreatedDate'] || '',
    completedDate: row['CompletedDate'] || undefined,
    worldName,
  };
}
