import { describe, it, expect } from 'vitest';
import { MessageParser } from '../../src/ingestion/message-parser.js';
import type { ResolvedConfig } from '../../src/core/config.js';
import pino from 'pino';

const logger = pino({ level: 'silent' });

const mockResolved = {
  chatNameMap: new Map([['group@g.us', 'Test Group']]),
} as ResolvedConfig;

describe('MessageParser', () => {
  const parser = new MessageParser(mockResolved, logger);

  it('parses text messages', () => {
    const raw = {
      key: {
        remoteJid: 'group@g.us',
        fromMe: false,
        id: 'MSG123',
        participant: '1234567890@s.whatsapp.net',
      },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: 'John',
      message: {
        conversation: 'Hello world',
      },
    } as any;

    const result = parser.parse(raw, 'group@g.us');

    expect(result).not.toBeNull();
    expect(result!.text).toBe('Hello world');
    expect(result!.contactName).toBe('John');
    expect(result!.phoneNumber).toBe('1234567890');
    expect(result!.chatName).toBe('Test Group');
    expect(result!.messageId).toContain('MSG123');
    expect(result!.isForwarded).toBe(false);
  });

  it('parses extended text messages', () => {
    const raw = {
      key: {
        remoteJid: 'group@g.us',
        fromMe: false,
        id: 'MSG456',
        participant: '9999@s.whatsapp.net',
      },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: 'Jane',
      message: {
        extendedTextMessage: {
          text: 'Check this link https://example.com',
        },
      },
    } as any;

    const result = parser.parse(raw, 'group@g.us');

    expect(result).not.toBeNull();
    expect(result!.text).toBe('Check this link https://example.com');
  });

  it('detects image media', () => {
    const raw = {
      key: {
        remoteJid: 'group@g.us',
        fromMe: false,
        id: 'MSG789',
        participant: '5555@s.whatsapp.net',
      },
      messageTimestamp: Math.floor(Date.now() / 1000),
      pushName: 'Bob',
      message: {
        imageMessage: {
          caption: 'Look at this!',
          mimetype: 'image/jpeg',
        },
      },
    } as any;

    const result = parser.parse(raw, 'group@g.us');

    expect(result).not.toBeNull();
    expect(result!.text).toBe('Look at this!');
    expect(result!.mediaFilename).toBeDefined();
    expect(result!.mediaMimetype).toBe('image/jpeg');
  });

  it('returns null for protocol messages', () => {
    const raw = {
      key: { remoteJid: 'group@g.us', fromMe: false, id: 'PROTO' },
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: { protocolMessage: {} },
    } as any;

    const result = parser.parse(raw, 'group@g.us');
    expect(result).toBeNull();
  });

  it('returns null for messages with no content', () => {
    const raw = {
      key: { remoteJid: 'group@g.us', fromMe: false, id: 'EMPTY' },
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: {},
    } as any;

    const result = parser.parse(raw, 'group@g.us');
    expect(result).toBeNull();
  });

  it('formats date as DD-MM-YYYY', () => {
    const raw = {
      key: {
        remoteJid: 'group@g.us',
        fromMe: false,
        id: 'DATE1',
        participant: '111@s.whatsapp.net',
      },
      messageTimestamp: 1704067200, // 2024-01-01 00:00:00 UTC
      pushName: 'Test',
      message: { conversation: 'test' },
    } as any;

    const result = parser.parse(raw, 'group@g.us');
    expect(result).not.toBeNull();
    expect(result!.messageDate).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    expect(result!.messageTime).toMatch(/^\d{2}:\d{2}$/);
  });
});
