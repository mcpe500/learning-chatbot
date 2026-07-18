// Thin Gemini API client over fetch. Pure helpers (buildContents, extractText,
// parseSSEChunk) are exported for testing without network.
// ponytail: switch to @google/genai SDK if tool/function-calling is needed.

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function buildContents(history) {
  return history
    .filter((m) => m && m.content && m.content.trim() !== '')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
}

export function extractText(res) {
  const cand = res?.candidates?.[0];
  if (!cand) {
    const reason = res?.promptFeedback?.blockReason;
    if (reason) throw new Error(`response blocked: ${reason}`);
    return '';
  }
  return (cand.content?.parts || [])
    .map((p) => p.text)
    .filter(Boolean)
    .join('');
}

// Parse one chunk of an SSE byte/string stream. Returns { deltas, rest }:
// deltas = text fragments ready to render, rest = incomplete tail to carry over.
export function parseSSEChunk(chunk, prevRest) {
  const buffer = prevRest + chunk;
  const events = buffer.split('\n\n');
  const rest = events.pop(); // last segment may be incomplete (no trailing \n\n)
  const deltas = [];
  for (const ev of events) {
    const line = ev.split('\n').find((l) => l.startsWith('data:'));
    if (!line) continue;
    const payload = line.slice('data:'.length).trim();
    if (payload === '[DONE]' || payload === '') continue;
    try {
      const obj = JSON.parse(payload);
      const text = obj?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text)
        .filter(Boolean)
        .join('') || '';
      if (text) deltas.push(text);
    } catch {
      // partial JSON across boundary — ignore, will reparse next chunk
    }
  }
  return { deltas, rest };
}

function buildBody({ systemPrompt, contents, temperature, topP, maxOutputTokens }) {
  const body = { contents };
  if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] };
  const gen = {};
  if (temperature != null) gen.temperature = temperature;
  if (topP != null) gen.topP = topP;
  if (maxOutputTokens != null) gen.maxOutputTokens = maxOutputTokens;
  if (Object.keys(gen).length) body.generationConfig = gen;
  return body;
}

function headers(apiKey) {
  return {
    'x-goog-api-key': apiKey,
    'Content-Type': 'application/json',
  };
}

export async function* streamGenerate(model, opts, { apiKey, signal }) {
  const url = `${BASE}/${model}:streamGenerateContent?alt=sse`;
  const res = await fetch(url, {
    method: 'POST',
    headers: headers(apiKey),
    body: JSON.stringify(buildBody(opts)),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${res.status}: ${text}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const { deltas, rest: next } = parseSSEChunk(decoder.decode(value, { stream: true }), rest);
    rest = next;
    for (const d of deltas) yield d;
  }
}

export async function generate(model, opts, { apiKey }) {
  const url = `${BASE}/${model}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: headers(apiKey),
    body: JSON.stringify(buildBody(opts)),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${res.status}: ${text}`);
  }
  return extractText(await res.json());
}
