import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const DEFAULT_MODEL = process.env.DEFAULT_MODEL || 'gemma-4-31b-it';

const DEFAULT_PROFILE = {
  name: 'Learning Tutor',
  systemPrompt:
    'You are a patient learning tutor. Explain concepts clearly with examples, ask guiding questions, and adapt to the learner\'s level.',
  model: DEFAULT_MODEL,
  temperature: 0.7,
  topP: 0.95,
  maxOutputTokens: 2048,
};

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}

// Atomic write: temp file in same dir + rename (rename is atomic on POSIX).
async function writeJson(file, data) {
  await mkdir(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, file);
}

function truncateTitle(content) {
  if (!content) return 'New chat';
  const s = content.trim();
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

export function createStore(dir) {
  const profilesFile = join(dir, 'profiles.json');
  const chatsFile = join(dir, 'chats.json');

  // profiles
  async function loadProfiles() {
    const data = await readJson(profilesFile, null);
    if (!data) {
      const seeded = { profiles: [{ ...DEFAULT_PROFILE, id: randomUUID() }] };
      await writeJson(profilesFile, seeded);
      return seeded;
    }
    return data;
  }

  async function saveProfiles(data) {
    await writeJson(profilesFile, data);
  }

  async function listProfiles() {
    return loadProfiles();
  }

  async function createProfile(input) {
    const { profiles } = await loadProfiles();
    const profile = {
      id: randomUUID(),
      name: input.name || 'Untitled',
      systemPrompt: input.systemPrompt || '',
      model: input.model || DEFAULT_MODEL,
      temperature: input.temperature ?? 0.7,
      topP: input.topP ?? 0.95,
      maxOutputTokens: input.maxOutputTokens ?? 2048,
    };
    profiles.push(profile);
    await saveProfiles({ profiles });
    return profile;
  }

  async function updateProfile(id, patch) {
    const { profiles } = await loadProfiles();
    const idx = profiles.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error(`profile ${id} not found`);
    profiles[idx] = { ...profiles[idx], ...patch, id };
    await saveProfiles({ profiles });
    return profiles[idx];
  }

  async function deleteProfile(id) {
    const { profiles } = await loadProfiles();
    if (profiles.length <= 1) throw new Error('cannot delete last profile');
    const next = profiles.filter((p) => p.id !== id);
    await saveProfiles({ profiles: next });
  }

  // chats
  async function loadChats() {
    return readJson(chatsFile, { chats: [] });
  }

  async function saveChats(data) {
    await writeJson(chatsFile, data);
  }

  async function listChats() {
    return loadChats();
  }

  async function createChat(profileId, firstUserContent) {
    const { chats } = await loadChats();
    const now = Date.now();
    const chat = {
      id: randomUUID(),
      profileId,
      title: truncateTitle(firstUserContent),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    chats.push(chat);
    await saveChats({ chats });
    return chat;
  }

  async function readChat(id) {
    const { chats } = await loadChats();
    const chat = chats.find((c) => c.id === id);
    if (!chat) throw new Error(`chat ${id} not found`);
    return chat;
  }

  async function deleteChat(id) {
    const { chats } = await loadChats();
    await saveChats({ chats: chats.filter((c) => c.id !== id) });
  }

  async function appendMessage(id, msg) {
    const { chats } = await loadChats();
    const chat = chats.find((c) => c.id === id);
    if (!chat) throw new Error(`chat ${id} not found`);
    const full = { ts: Date.now(), ...msg };
    chat.messages.push(full);
    chat.updatedAt = Date.now();
    await saveChats({ chats });
    return full;
  }

  return {
    listProfiles, loadProfiles, saveProfiles,
    createProfile, updateProfile, deleteProfile,
    listChats, loadChats, saveChats,
    createChat, readChat, deleteChat, appendMessage,
  };
}
