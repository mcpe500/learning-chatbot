import express from 'express';
import { createStore } from './src/store.js';
import { buildContents, streamGenerate } from './src/gemini.js';

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GEMINI_API_KEY;
const DATA_DIR = process.env.DATA_DIR || './data';

if (!API_KEY) {
  console.warn('⚠️  GEMINI_API_KEY not set — chat generation will return 500. Export it or set in .env');
}

const store = createStore(DATA_DIR);
const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static('public'));

// In-flight streams keyed by chatId, for the stop endpoint.
const activeControllers = new Map();

// ---------- profiles ----------
app.get('/api/profiles', async (req, res) => {
  res.json(await store.listProfiles());
});

app.post('/api/profiles', async (req, res) => {
  const p = await store.createProfile(req.body || {});
  res.status(201).json(p);
});

app.put('/api/profiles/:id', async (req, res) => {
  try {
    res.json(await store.updateProfile(req.params.id, req.body || {}));
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.delete('/api/profiles/:id', async (req, res) => {
  try {
    await store.deleteProfile(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- chats ----------
app.get('/api/chats', async (req, res) => {
  const { chats } = await store.listChats();
  res.json({
    chats: chats
      .map((c) => ({ id: c.id, title: c.title, profileId: c.profileId, updatedAt: c.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt),
  });
});

app.post('/api/chats', async (req, res) => {
  const { profileId, firstUserContent } = req.body || {};
  const { profiles } = await store.listProfiles();
  const pid = profileId || profiles[0]?.id;
  if (!pid) return res.status(400).json({ error: 'no profile available' });
  res.status(201).json(await store.createChat(pid, firstUserContent));
});

app.get('/api/chats/:id', async (req, res) => {
  try {
    res.json(await store.readChat(req.params.id));
  } catch (e) {
    res.status(404).json({ error: e.message });
  }
});

app.delete('/api/chats/:id', async (req, res) => {
  await store.deleteChat(req.params.id);
  res.json({ ok: true });
});

// ---------- streaming message ----------
app.post('/api/chats/:id/messages', async (req, res) => {
  const { content } = req.body || {};
  if (!content || !content.trim()) {
    return res.status(400).json({ error: 'content required' });
  }
  if (!API_KEY) {
    return res.status(500).json({ error: 'GEMINI_API_KEY not configured on server' });
  }

  let chat;
  try {
    chat = await store.readChat(req.params.id);
  } catch (e) {
    return res.status(404).json({ error: e.message });
  }

  const { profiles } = await store.listProfiles();
  const profile = profiles.find((p) => p.id === chat.profileId) || profiles[0];
  const userMsg = await store.appendMessage(chat.id, { role: 'user', content });

  // SSE setup
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: user\ndata: ${JSON.stringify(userMsg)}\n\n`);

  const controller = new AbortController();
  activeControllers.set(chat.id, controller);

  const contents = buildContents([
    ...chat.messages.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content },
  ]);

  let assistantBuf = '';
  try {
    for await (const delta of streamGenerate(profile.model, {
      systemPrompt: profile.systemPrompt,
      contents,
      temperature: profile.temperature,
      topP: profile.topP,
      maxOutputTokens: profile.maxOutputTokens,
    }, { apiKey: API_KEY, signal: controller.signal })) {
      assistantBuf += delta;
      res.write(`data: ${JSON.stringify(delta)}\n\n`);
    }
    const saved = await store.appendMessage(chat.id, { role: 'assistant', content: assistantBuf });
    res.write(`event: done\ndata: ${JSON.stringify(saved)}\n\n`);
  } catch (e) {
    if (e.name === 'AbortError') {
      // user pressed stop — keep partial reply, no error event
      if (assistantBuf) {
        await store.appendMessage(chat.id, { role: 'assistant', content: assistantBuf });
      }
      res.write(`event: done\ndata: ${JSON.stringify({ content: assistantBuf, stopped: true })}\n\n`);
    } else {
      if (assistantBuf) {
        await store.appendMessage(chat.id, { role: 'assistant', content: assistantBuf });
      }
      res.write(`event: error\ndata: ${JSON.stringify({ error: e.message })}\n\n`);
    }
  } finally {
    activeControllers.delete(chat.id);
    res.end();
  }
});

app.post('/api/chats/:id/stop', (req, res) => {
  const c = activeControllers.get(req.params.id);
  if (c) c.abort();
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`learning-chatbot → http://localhost:${PORT}`);
});
