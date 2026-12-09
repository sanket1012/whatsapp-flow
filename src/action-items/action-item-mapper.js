export const ACTION_ITEM_HEADERS = [
    'ActionItemID',
    'Description',
    'Assignee',
    'Confidence',
    'Status',
    'SourceGroup',
    'CreatedDate',
    'CompletedDate',
];
export function actionItemToRow(item) {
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
export function rowToActionItem(row, worldName) {
    return {
        actionItemId: row['ActionItemID'] || '',
        description: row['Description'] || '',
        assignee: row['Assignee'] || '',
        confidence: row['Confidence'] || 'low',
        status: row['Status'] || 'open',
        sourceGroup: row['SourceGroup'] || '',
        sourceChatId: '',
        createdDate: row['CreatedDate'] || '',
        completedDate: row['CompletedDate'] || undefined,
        worldName,
    };
}
//# sourceMappingURL=action-item-mapper.js.map