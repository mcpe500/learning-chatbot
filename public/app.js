const $ = (sel) => document.querySelector(sel);

const state = {
  profiles: [],
  chats: [],
  activeChatId: null,
  activeProfileId: null,
  streaming: false,
  abort: null,
};

// ---------- API ----------
const api = {
  async listProfiles() { return (await fetch('/api/profiles')).json(); },
  async saveProfile(p) {
    const res = p.id
      ? await fetch(`/api/profiles/${p.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) })
      : await fetch('/api/profiles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
    if (!res.ok) throw new Error((await res.json()).error || 'profile save failed');
    return res.json();
  },
  async deleteProfile(id) {
    const res = await fetch(`/api/profiles/${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error((await res.json()).error || 'delete failed');
    return res.json();
  },
  async listChats() { return (await fetch('/api/chats')).json(); },
  async newChat(profileId, firstUserContent) {
    const res = await fetch('/api/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId, firstUserContent }),
    });
    return res.json();
  },
  async getChat(id) { return (await fetch(`/api/chats/${id}`)).json(); },
  async deleteChat(id) { await fetch(`/api/chats/${id}`, { method: 'DELETE' }); },
  async stop(chatId) { await fetch(`/api/chats/${chatId}/stop`, { method: 'POST' }); },
};

// ---------- rendering ----------
function renderProfileSelect() {
  const sel = $('#profileSelect');
  sel.innerHTML = state.profiles.map((p) =>
    `<option value="${p.id}" ${p.id === state.activeProfileId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
  ).join('');
}

function renderChatList() {
  const nav = $('#chatList');
  nav.innerHTML = state.chats.map((c) => `
    <div class="chat-item ${c.id === state.activeChatId ? 'active' : ''}" data-id="${c.id}">
      <span class="title">${escapeHtml(c.title || 'Untitled')}</span>
      <button class="del" aria-label="Delete">✕</button>
    </div>
  `).join('');
  nav.querySelectorAll('.chat-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.matches('.del')) return;
      loadChat(el.dataset.id);
    });
    el.querySelector('.del').addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.deleteChat(el.dataset.id);
      state.chats = state.chats.filter((c) => c.id !== el.dataset.id);
      if (state.activeChatId === el.dataset.id) {
        state.activeChatId = null;
        $('#messages').innerHTML = '';
      }
      renderChatList();
    });
  });
}

function renderMessages(chat) {
  const box = $('#messages');
  box.innerHTML = '';
  for (const m of chat.messages) appendMessageNode(m);
  box.scrollTop = box.scrollHeight;
}

function appendMessageNode(msg) {
  const div = document.createElement('div');
  div.className = `msg ${msg.role}`;
  div.dataset.role = msg.role;
  div.innerHTML = renderMd(msg.content);
  $('#messages').appendChild(div);
  return div;
}

function renderMd(text) {
  if (!text) return '';
  if (window.marked) return window.marked.parse(text, { breaks: true, gfm: true });
  return escapeHtml(text).replace(/\n/g, '<br>');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- actions ----------
async function loadChat(id) {
  state.activeChatId = id;
  renderChatList();
  const chat = await api.getChat(id);
  renderMessages(chat);
}

async function newChatAndSend(firstContent) {
  const chat = await api.newChat(state.activeProfileId, firstContent);
  state.chats.unshift({ id: chat.id, title: chat.title, profileId: chat.profileId, updatedAt: chat.updatedAt });
  state.activeChatId = chat.id;
  renderChatList();
  return chat;
}

async function sendMessage(content) {
  let chatId = state.activeChatId;
  if (!chatId) {
    await newChatAndSend(content);
    chatId = state.activeChatId;
  }
  const chat = await api.getChat(chatId);
  const userMsg = chat.messages.find((m) => m.role === 'user' && m.content === content);
  // append user bubble optimistically
  appendMessageNode({ role: 'user', content });
  const assistantNode = appendMessageNode({ role: 'assistant', content: '' });

  state.streaming = true;
  $('#stopBtn').hidden = false;
  $('#sendBtn').hidden = true;

  let buffer = '';
  let rest = '';
  try {
    const res = await fetch(`/api/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += decoder.decode(value, { stream: true });
      const events = rest.split('\n\n');
      rest = events.pop();
      for (const ev of events) {
        const lines = ev.split('\n');
        let event = 'message';
        let data = '';
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (!data) continue;
        const payload = JSON.parse(data);
        if (event === 'message') {
          buffer += payload;
          assistantNode.innerHTML = renderMd(buffer) + '<span class="cursor"></span>';
          $('#messages').scrollTop = $('#messages').scrollHeight;
        } else if (event === 'done') {
          // stream finished — finalize render
          assistantNode.innerHTML = renderMd(buffer || (payload.content || ''));
        } else if (event === 'error') {
          assistantNode.innerHTML = renderMd(buffer) + `\n\n⚠️ ${escapeHtml(payload.error || 'error')}`;
        }
      }
    }
  } catch (e) {
    assistantNode.innerHTML = renderMd(buffer) + `\n\n⚠️ ${escapeHtml(e.message)}`;
  } finally {
    state.streaming = false;
    $('#stopBtn').hidden = true;
    $('#sendBtn').hidden = false;
    // refresh chat list ordering
    state.chats = (await api.listChats()).chats;
    renderChatList();
  }
}

// ---------- profile modal ----------
function openProfileModal(profile) {
  const dlg = $('#profileModal');
  const form = $('#profileForm');
  $('#profileFormTitle').textContent = profile ? 'Edit profile' : 'New profile';
  form.name.value = profile?.name || '';
  form.model.value = profile?.model || '';
  form.systemPrompt.value = profile?.systemPrompt || '';
  form.temperature.value = profile?.temperature ?? 0.7;
  form.topP.value = profile?.topP ?? 0.95;
  form.maxOutputTokens.value = profile?.maxOutputTokens ?? 2048;
  $('#profileDeleteBtn').hidden = !profile || state.profiles.length <= 1;
  dlg.returnValue = '';
  dlg._editing = profile || null;
  dlg.showModal();
}

async function saveProfileFromForm() {
  const form = $('#profileForm');
  const dlg = $('#profileModal');
  const data = {
    name: form.name.value.trim(),
    model: form.model.value.trim() || 'gemma-4-31b-it',
    systemPrompt: form.systemPrompt.value,
    temperature: Number(form.temperature.value),
    topP: Number(form.topP.value),
    maxOutputTokens: Number(form.maxOutputTokens.value),
  };
  if (dlg._editing) data.id = dlg._editing.id;
  const saved = await api.saveProfile(data);
  if (dlg._editing) {
    const i = state.profiles.findIndex((p) => p.id === saved.id);
    if (i >= 0) state.profiles[i] = saved;
  } else {
    state.profiles.push(saved);
    state.activeProfileId = saved.id;
  }
  renderProfileSelect();
  dlg.close();
}

// ---------- wire up ----------
async function init() {
  const [profilesData, chatsData] = await Promise.all([api.listProfiles(), api.listChats()]);
  state.profiles = profilesData.profiles;
  state.activeProfileId = state.profiles[0]?.id;
  state.chats = chatsData.chats;
  renderProfileSelect();
  renderChatList();

  $('#profileSelect').addEventListener('change', (e) => {
    state.activeProfileId = e.target.value;
  });

  $('#newChatBtn').addEventListener('click', async () => {
    const chat = await api.newChat(state.activeProfileId);
    state.chats.unshift({ id: chat.id, title: chat.title, profileId: chat.profileId, updatedAt: chat.updatedAt });
    state.activeChatId = chat.id;
    renderChatList();
    $('#messages').innerHTML = '';
  });

  $('#collapseBtn').addEventListener('click', () => document.body.classList.add('collapsed'));
  $('#expandBtn').addEventListener('click', () => {
    if (window.innerWidth <= 720) document.body.classList.toggle('mobile-show');
    else document.body.classList.remove('collapsed');
  });

  $('#profilesBtn').addEventListener('click', () => openProfileModal(state.profiles.find((p) => p.id === state.activeProfileId)));
  $('#editProfileBtn').addEventListener('click', () => {
    const p = state.profiles.find((p) => p.id === state.activeProfileId);
    if (p) openProfileModal(p);
  });

  $('#profileCancelBtn').addEventListener('click', () => $('#profileModal').close());
  $('#profileDeleteBtn').addEventListener('click', async () => {
    const p = $('#profileModal')._editing;
    if (!p) return;
    if (!confirm(`Delete profile "${p.name}"?`)) return;
    try {
      await api.deleteProfile(p.id);
      state.profiles = (await api.listProfiles()).profiles;
      state.activeProfileId = state.profiles[0]?.id;
      renderProfileSelect();
      $('#profileModal').close();
    } catch (e) { alert(e.message); }
  });
  $('#profileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveProfileFromForm().catch((e) => alert(e.message));
  });

  const input = $('#input');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 200) + 'px';
  });

  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = input.value.trim();
    if (!content || state.streaming) return;
    input.value = '';
    input.style.height = 'auto';
    await sendMessage(content);
  });

  $('#stopBtn').addEventListener('click', async () => {
    if (state.activeChatId) await api.stop(state.activeChatId);
  });
}

init().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<pre style="color:#f88;padding:20px">Failed to start: ${escapeHtml(e.message)}</pre>`;
});