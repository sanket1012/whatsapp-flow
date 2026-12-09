import { describe, it, expect, beforeEach } from 'vitest';
import { TriggerEngine } from '../../src/trigger/trigger-engine.js';
import type { WaMessage, TriggerDefinition } from '../../src/core/types.js';
import pino from 'pino';

const logger = pino({ level: 'silent' });

const CHAT_ID = 'group@g.us';

function makeMessage(overrides: Partial<WaMessage> = {}): WaMessage {
  return {
    messageId: 'test-msg-1',
    timestamp: new Date().toISOString(),
    phoneNumber: '1234567890',
    contactName: 'Test User',
    chatId: CHAT_ID,
    chatName: 'Test Group',
    messageDate: '01-01-2025',
    messageTime: '12:00',
    text: '',
    isForwarded: false,
    ...overrides,
  };
}

function makeTrigger(overrides: Partial<TriggerDefinition> = {}): TriggerDefinition {
  return {
    name: 'test-trigger',
    pattern: '',
    type: 'exact',
    chatId: CHAT_ID,
    workflowName: 'test-workflow',
    cooldownMs: 0,
    sourceChatId: CHAT_ID,
    ...overrides,
  };
}

describe('TriggerEngine', () => {
  let engine: TriggerEngine;

  beforeEach(() => {
    engine = new TriggerEngine(logger);
  });

  it('matches exact patterns', () => {
    engine.register(makeTrigger({
      name: 'forward',
      pattern: '/f',
      type: 'exact',
      workflowName: 'forwarding',
    }));

    const match = engine.evaluate(makeMessage({ text: '/f' }));
    expect(match).not.toBeNull();
    expect(match?.triggerName).toBe('forward');
    expect(match?.workflowName).toBe('forwarding');
  });

  it('does not match non-exact text', () => {
    engine.register(makeTrigger({
      name: 'forward',
      pattern: '/f',
      type: 'exact',
      workflowName: 'forwarding',
    }));

    const match = engine.evaluate(makeMessage({ text: '/forward' }));
    expect(match).toBeNull();
  });

  it('matches startsWith patterns and extracts args', () => {
    engine.register(makeTrigger({
      name: 'summarize',
      pattern: '/summarize',
      type: 'startsWith',
      workflowName: 'summarize',
    }));

    const match = engine.evaluate(
      makeMessage({ text: '/summarize last 5 messages' }),
    );
    expect(match).not.toBeNull();
    expect(match?.params.args).toBe('last 5 messages');
  });

  it('matches contains patterns', () => {
    engine.register(makeTrigger({
      name: 'urgent',
      pattern: 'URGENT',
      type: 'contains',
      workflowName: 'alert',
    }));

    const match = engine.evaluate(
      makeMessage({ text: 'This is URGENT please check' }),
    );
    expect(match).not.toBeNull();
  });

  it('matches regex patterns with capture groups', () => {
    engine.register(makeTrigger({
      name: 'remind',
      pattern: '/remind (\\d+)m (.+)',
      type: 'regex',
      workflowName: 'reminder',
    }));

    const match = engine.evaluate(
      makeMessage({ text: '/remind 30m buy groceries' }),
    );
    expect(match).not.toBeNull();
    expect(match?.params.group1).toBe('30');
    expect(match?.params.group2).toBe('buy groceries');
  });

  it('only matches triggers bound to the message chatId', () => {
    engine.register(makeTrigger({
      name: 'forward',
      pattern: '/f',
      type: 'exact',
      chatId: 'specific-group@g.us',
      workflowName: 'forwarding',
    }));

    const match1 = engine.evaluate(
      makeMessage({ text: '/f', chatId: 'other-group@g.us' }),
    );
    expect(match1).toBeNull();

    const match2 = engine.evaluate(
      makeMessage({ text: '/f', chatId: 'specific-group@g.us' }),
    );
    expect(match2).not.toBeNull();
  });

  it('respects cooldown', () => {
    engine.register(makeTrigger({
      name: 'forward',
      pattern: '/f',
      type: 'exact',
      workflowName: 'forwarding',
      cooldownMs: 5000,
    }));

    const match1 = engine.evaluate(makeMessage({ text: '/f' }));
    expect(match1).not.toBeNull();

    const match2 = engine.evaluate(makeMessage({ text: '/f' }));
    expect(match2).toBeNull();
  });

  it('returns first matching trigger', () => {
    engine.register(makeTrigger({
      name: 'first',
      pattern: '/test',
      type: 'exact',
      workflowName: 'wf1',
    }));
    engine.register(makeTrigger({
      name: 'second',
      pattern: '/test',
      type: 'contains',
      workflowName: 'wf2',
    }));

    const match = engine.evaluate(makeMessage({ text: '/test' }));
    expect(match?.triggerName).toBe('first');
  });

  it('ignores empty text for pattern-based triggers', () => {
    engine.register(makeTrigger({
      name: 'forward',
      pattern: '/f',
      type: 'exact',
      workflowName: 'forwarding',
    }));

    const match = engine.evaluate(makeMessage({ text: '' }));
    expect(match).toBeNull();
  });

  it('type "any" matches every message regardless of text', () => {
    engine.register(makeTrigger({
      name: 'auto-fwd',
      type: 'any',
      workflowName: 'forwarding',
      sourceChatId: CHAT_ID,
      targetChatId: 'target@g.us',
    }));

    const match1 = engine.evaluate(makeMessage({ text: 'hello world' }));
    expect(match1).not.toBeNull();
    expect(match1?.targetChatId).toBe('target@g.us');

    const match2 = engine.evaluate(makeMessage({ text: '' }));
    expect(match2).not.toBeNull();
  });

  it('type "any" does not match messages from other chats', () => {
    engine.register(makeTrigger({
      name: 'auto-fwd',
      type: 'any',
      chatId: 'only-this-chat@g.us',
      workflowName: 'forwarding',
    }));

    const match = engine.evaluate(makeMessage({ text: 'hello', chatId: 'other@g.us' }));
    expect(match).toBeNull();
  });

  it('passes sourceChatId and targetChatId through to TriggerMatch', () => {
    engine.register(makeTrigger({
      name: 'fwd-work',
      pattern: '/fw',
      type: 'exact',
      workflowName: 'forwarding',
      sourceChatId: 'src@g.us',
      targetChatId: 'tgt@g.us',
    }));

    const match = engine.evaluate(makeMessage({ text: '/fw' }));
    expect(match?.sourceChatId).toBe('src@g.us');
    expect(match?.targetChatId).toBe('tgt@g.us');
  });
});
