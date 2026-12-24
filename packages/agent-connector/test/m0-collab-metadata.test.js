'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const BaseAdapter = require('../src/adapters/base');

function makeAdapter(handleImpl) {
  const sent = [];
  let historyCalls = 0;
  const outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-m0-outbox-'));
  const adapter = new BaseAdapter({
    workspaceId: 'ws-1',
    channelName: 'session-1',
    token: 'tok-1',
    agentName: 'agent-a',
    endpoint: 'http://127.0.0.1:18765',
  });
  adapter._responseOutboxDirectory = outboxDir;
  adapter.disabledModules = new Set(['files', 'knowledge']);
  adapter.client = {
    sendMessage: async (_ws, channel, _tok, content, opts) => {
      sent.push({ channel, content, ...opts });
      return { id: `evt-${sent.length}` };
    },
    getRecentMessages: async () => {
      historyCalls += 1;
      return [{ messageId: 'old-1', senderType: 'human', senderName: 'U', content: 'unrelated chat' }];
    },
    putTodos: async () => {},
  };
  adapter._handleMessage = handleImpl;
  return { adapter, sent, getHistoryCalls: () => historyCalls, cleanup: () => fs.rmSync(outboxDir, { recursive: true, force: true }) };
}

test('propagates in_reply_to and collab metadata across status, thinking, and final reply, and isolates context', async () => {
  let receivedContent = null;
  const { adapter, sent, getHistoryCalls, cleanup } = makeAdapter(async (msg) => {
    receivedContent = msg.content;
    await adapter.sendStatus(msg.sessionId, 'working step');
    await adapter.sendThinking(msg.sessionId, 'checking criteria');
    await adapter.sendResponse(msg.sessionId, 'final draft');
  });

  try {
    await adapter._channelWorker('session-1', {
      messageId: 'evt-trigger-1',
      sessionId: 'session-1',
      senderType: 'system',
      senderName: 'system:collab',
      content: 'CLEAN_CONTEXT_PACK',
      metadata: {
        collab: {
          plan_id: 'pln_1',
          work_item_id: 'wi_1',
          run_id: 'run_1',
          run_kind: 'execute',
          isolate_session_context: true,
          suppress_mention_routing: true,
        },
      },
    });

    assert.equal(getHistoryCalls(), 0, 'isolated collab turn must skip thread history fetch');
    assert.equal(receivedContent, 'CLEAN_CONTEXT_PACK');

    const statusMsg = sent.find((m) => m.messageType === 'status' && m.content === 'working step');
    const thinkingMsg = sent.find((m) => m.messageType === 'thinking');
    const replyMsg = sent.find((m) => m.content === 'final draft');

    for (const m of [statusMsg, thinkingMsg, replyMsg]) {
      assert.ok(m, 'expected message to be sent');
      assert.equal(m.metadata.in_reply_to, 'evt-trigger-1');
      assert.deepEqual(m.metadata.collab, {
        plan_id: 'pln_1',
        work_item_id: 'wi_1',
        run_id: 'run_1',
        run_kind: 'execute',
      });
    }
  } finally {
    cleanup();
  }
});

test('queued and dequeued status messages carry their own in_reply_to and collab metadata', async () => {
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let finishFirst;
  const waitFirst = new Promise((resolve) => {
    finishFirst = resolve;
  });

  const { adapter, sent, cleanup } = makeAdapter(async (msg) => {
    if (msg.messageId === 'evt-1') {
      releaseFirst();
      await waitFirst;
    }
    await adapter.sendResponse(msg.sessionId, `done:${msg.messageId}`);
  });

  try {
    const p1 = adapter._dispatchMessage({
      messageId: 'evt-1',
      sessionId: 'session-1',
      senderType: 'human',
      content: 'first',
      metadata: {},
    });
    await firstStarted;

    await adapter._dispatchMessage({
      messageId: 'evt-2',
      sessionId: 'session-1',
      senderType: 'system',
      senderName: 'system:collab',
      content: 'second',
      metadata: { collab: { plan_id: 'pln_2', work_item_id: 'wi_2', run_id: 'run_2', isolate_session_context: true } },
    });

    const queued = sent.find((m) => m.content.includes('message queued'));
    assert.ok(queued);
    assert.equal(queued.metadata.in_reply_to, 'evt-2');
    assert.deepEqual(queued.metadata.collab, { plan_id: 'pln_2', work_item_id: 'wi_2', run_id: 'run_2' });

    finishFirst();
    await p1;
    // Let worker finish draining the queued message.
    await new Promise((r) => setTimeout(r, 40));

    const dequeued = sent.find((m) => m.content === 'processing queued message');
    assert.ok(dequeued);
    assert.equal(dequeued.metadata.in_reply_to, 'evt-2');
    assert.deepEqual(dequeued.metadata.collab, { plan_id: 'pln_2', work_item_id: 'wi_2', run_id: 'run_2' });
  } finally {
    cleanup();
  }
});

test('_announceUserStop includes structured stop_outcome, in_reply_to, and collab metadata', async () => {
  let startedResolve;
  const started = new Promise((r) => { startedResolve = r; });
  let releaseTurn;
  const turnGate = new Promise((r) => { releaseTurn = r; });

  const { adapter, sent, cleanup } = makeAdapter(async () => {
    startedResolve();
    await turnGate;
  });
  adapter._stopChannelWork = async () => {
    releaseTurn();
    return 'stopped';
  };

  try {
    const worker = adapter._channelWorker('session-1', {
      messageId: 'evt-stop-target',
      sessionId: 'session-1',
      senderType: 'system',
      senderName: 'system:collab',
      content: 'long task',
      metadata: { collab: { plan_id: 'pln_9', work_item_id: 'wi_9', run_id: 'run_9', isolate_session_context: true } },
    });
    await started;

    await adapter._handleUserStop('session-1');
    await worker;

    const notice = sent.find((m) => m.metadata?.stop_notice === true);
    assert.ok(notice, 'expected stop_notice message');
    assert.equal(notice.metadata.stop_outcome, 'stopped');
    assert.equal(notice.metadata.in_reply_to, 'evt-stop-target');
    assert.deepEqual(notice.metadata.collab, { plan_id: 'pln_9', work_item_id: 'wi_9', run_id: 'run_9' });
  } finally {
    cleanup();
  }
});
