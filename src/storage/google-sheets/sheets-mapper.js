/** Column headers for the Google Sheet */
export const SHEET_HEADERS = [
    'messageID',
    'timestamp',
    'phoneNumber',
    'contactName',
    'MessageDate',
    'MessageTime',
    'text',
    'media_filename',
    'media_drive_id',
    'Forwarded_Time',
];
/** Convert a WaMessage to a sheet row object */
export function toRow(msg) {
    return {
        messageID: msg.messageId,
        timestamp: msg.timestamp,
        phoneNumber: msg.phoneNumber,
        contactName: msg.contactName,
        MessageDate: msg.messageDate,
        MessageTime: msg.messageTime,
        text: msg.text,
        media_filename: msg.mediaFilename || '',
        media_drive_id: msg.mediaDriveId || '',
        Forwarded_Time: msg.forwardedTime || '',
    };
}
/** Convert a sheet row back to a WaMessage */
export function fromRow(row, chatId, chatName) {
    return {
        messageId: row['messageID'] || '',
        timestamp: row['timestamp'] || '',
        phoneNumber: row['phoneNumber'] || '',
        contactName: row['contactName'] || '',
        chatId,
        chatName,
        messageDate: row['MessageDate'] || '',
        messageTime: row['MessageTime'] || '',
        text: row['text'] || '',
        mediaFilename: row['media_filename'] || undefined,
        mediaDriveId: row['media_drive_id'] || undefined,
        forwardedTime: row['Forwarded_Time'] || undefined,
        isForwarded: !!row['Forwarded_Time'],
    };
}
//# sourceMappingURL=sheets-mapper.js.map