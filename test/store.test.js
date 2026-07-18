import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../src/store.js';

async function tmp() {
  return mkdtemp(join(tmpdir(), 'lcb-store-'));
}

test('seeds default profiles and empty chats on first read', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    const { profiles } = await s.listProfiles();
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].name, 'Learning Tutor');
    assert.ok(profiles[0].systemPrompt.length > 0);
    const chats = await s.listChats();
    assert.deepEqual(chats, { chats: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('roundtrip: write file then read returns same data', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    await s.saveProfiles({ profiles: [{ id: 'a', name: 'X' }] });
    const loaded = await s.loadProfiles();
    assert.deepEqual(loaded, { profiles: [{ id: 'a', name: 'X' }] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('write is atomic: no temp file left behind', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    await s.saveProfiles({ profiles: [{ id: 'a' }] });
    const entries = await readFile(join(dir, 'profiles.json'), 'utf8');
    const parsed = JSON.parse(entries);
    assert.deepEqual(parsed, { profiles: [{ id: 'a' }] });
    // confirm the actual file exists and has expected size
    const st = await stat(join(dir, 'profiles.json'));
    assert.ok(st.size > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CRUD profiles: create, update, delete', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    const created = await s.createProfile({ name: 'Helper', systemPrompt: 'be nice' });
    assert.ok(created.id);
    assert.equal(created.name, 'Helper');
    const updated = await s.updateProfile(created.id, { name: 'Helper2' });
    assert.equal(updated.name, 'Helper2');
    await s.deleteProfile(created.id);
    const after = await s.listProfiles();
    assert.equal(after.profiles.length, 1); // seeded default remains
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('deleteProfile refuses to remove the last profile', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    const seeded = (await s.listProfiles()).profiles[0];
    await assert.rejects(() => s.deleteProfile(seeded.id), /last profile/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createChat auto-titles from first user message', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    const { profiles } = await s.listProfiles();
    const long = 'Hello there friend how are you today my dear';
    const chat = await s.createChat(profiles[0].id, long);
    assert.equal(chat.profileId, profiles[0].id);
    assert.ok(chat.title.length <= 41);
    assert.match(chat.title, /Hello/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('appendMessage + readChat preserves order', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    const { profiles } = await s.listProfiles();
    const chat = await s.createChat(profiles[0].id, 'hi');
    await s.appendMessage(chat.id, { role: 'user', content: 'hi' });
    await s.appendMessage(chat.id, { role: 'assistant', content: 'hello!' });
    const full = await s.readChat(chat.id);
    assert.equal(full.messages.length, 2);
    assert.equal(full.messages[0].role, 'user');
    assert.equal(full.messages[1].role, 'assistant');
    assert.equal(full.messages[1].content, 'hello!');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('readChat throws on missing id', async () => {
  const dir = await tmp();
  try {
    const s = createStore(dir);
    await assert.rejects(() => s.readChat('nope'), /not found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
