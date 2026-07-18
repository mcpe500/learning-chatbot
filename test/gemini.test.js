import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContents, extractText, parseSSEChunk, streamGenerate, generate } from '../src/gemini.js';

test('buildContents maps history to user/model roles with parts', () => {
  const history = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello there' },
    { role: 'user', content: 'bye' },
  ];
  const contents = buildContents(history);
  assert.deepEqual(contents, [
    { role: 'user', parts: [{ text: 'hi' }] },
    { role: 'model', parts: [{ text: 'hello there' }] },
    { role: 'user', parts: [{ text: 'bye' }] },
  ]);
});

test('buildContents skips empty content', () => {
  const contents = buildContents([
    { role: 'user', content: '' },
    { role: 'user', content: 'ok' },
  ]);
  assert.equal(contents.length, 1);
  assert.equal(contents[0].parts[0].text, 'ok');
});

test('extractText concatenates text parts from first candidate', () => {
  const res = {
    candidates: [
      { content: { role: 'model', parts: [{ text: 'foo ' }, { text: 'bar' }] } },
    ],
  };
  assert.equal(extractText(res), 'foo bar');
});

test('extractText returns empty string when no candidates', () => {
  assert.equal(extractText({ candidates: [] }), '');
  assert.equal(extractText({}), '');
});

test('extractText surfaces prompt-feedback block reason when present', () => {
  const res = { candidates: [], promptFeedback: { blockReason: 'SAFETY' } };
  assert.throws(() => extractText(res), /SAFETY/);
});

test('parseSSEChunk splits one SSE blob into multiple deltas', () => {
  const blob = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}',
    '',
    'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}]}',
    '',
    'data: [DONE]',
    '',
    '',
  ].join('\n');
  const { deltas, rest } = parseSSEChunk(blob, '');
  assert.deepEqual(deltas, ['Hel', 'lo']);
  assert.equal(rest, '');
});

test('parseSSEChunk carries incomplete final line into rest', () => {
  const partial = 'data: {"candidates":[{"content":{"parts":[{"text":"wor';
  const { deltas, rest } = parseSSEChunk(partial, '');
  assert.deepEqual(deltas, []);
  assert.equal(rest, partial);
});

test('parseSSEChunk handles split across chunk boundary', () => {
  let rest = '';
  let deltas = [];
  for (const chunk of ['data: {"candidates":[{"content":{"parts":[{"text":"a"}]}}]}\n\nda', 'ta: {"candidates":[{"content":{"parts":[{"text":"b"}]}}]}\n\n']) {
    const r = parseSSEChunk(chunk, rest);
    deltas.push(...r.deltas);
    rest = r.rest;
  }
  assert.deepEqual(deltas, ['a', 'b']);
  assert.equal(rest, '');
});

// Mocked fetch: verify request shape + streaming iteration
function mockFetch(responder) {
  return async (url, opts) => responder(url, opts);
}

test('streamGenerate yields concatenated deltas and posts to streamGenerateContent', async () => {
  const bodyStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        'data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\n' +
        'data: {"candidates":[{"content":{"parts":[{"text":" there"}]}}]}\n\n' +
        'data: [DONE]\n\n'
      ));
      controller.close();
    },
  });
  const calls = [];
  globalThis.fetch = mockFetch((url, opts) => {
    calls.push({ url, opts });
    return Promise.resolve({ ok: true, status: 200, body: bodyStream });
  });

  const out = [];
  for await (const d of streamGenerate('gemma-4-31b-it', {
    systemPrompt: 'sys',
    contents: [{ role: 'user', parts: [{ text: 'q' }] }],
    temperature: 0.5,
  }, { apiKey: 'K' })) {
    out.push(d);
  }
  assert.equal(out.join(''), 'Hi there');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /:streamGenerateContent\?alt=sse$/);
  assert.equal(calls[0].opts.headers['x-goog-api-key'], 'K');
  const sent = JSON.parse(calls[0].opts.body);
  assert.equal(sent.systemInstruction.parts[0].text, 'sys');
  assert.equal(sent.contents[0].role, 'user');
  assert.equal(sent.generationConfig.temperature, 0.5);
});

test('generate posts to generateContent and returns extracted text', async () => {
  globalThis.fetch = mockFetch((url, opts) => {
    assert.match(url, /:generateContent$/);
    return Promise.resolve({
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'answer' }] } }] }),
    });
  });
  const text = await generate('gemma-4-31b-it', {
    systemPrompt: '', contents: [{ role: 'user', parts: [{ text: 'q' }] }],
  }, { apiKey: 'K' });
  assert.equal(text, 'answer');
});

test('streamGenerate throws with body text on non-2xx', async () => {
  globalThis.fetch = mockFetch(() => Promise.resolve({
    ok: false, status: 400,
    text: async () => 'invalid api key',
    body: null,
  }));
  await assert.rejects(
    () => streamGenerate('m', { contents: [] }, { apiKey: 'K' }).next(),
    /400.*invalid api key/s
  );
});
