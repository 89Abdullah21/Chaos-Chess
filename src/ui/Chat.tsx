import { useEffect, useRef, useState } from 'react';
import { CHAT_MAX, isEmojiOnly, type ChatMsg, type RoomChat } from '../session/chat';
import { useStore } from '../session/store';
import { ChatIcon, SmileIcon, XIcon } from './icons';

const EMOJIS = [
  '😀', '😂', '🙂', '😉', '😍', '😎', '🤔', '😅',
  '😬', '😮', '😱', '😢', '😭', '😡', '😴', '🤯',
  '👍', '👎', '👏', '🙏', '🤝', '👋', '💪', '🤞',
  '🔥', '🎉', '🏆', '❤️', '💥', '💣', '⏳', '🕵️',
  '👑', '♟️', '♞', '💀', '🙈', '🤡', '✅', '❌',
];

export function Chat({
  messages,
  title,
  mutedNote,
  offline,
  muted,
  onSend,
  onMute,
  onClose,
}: {
  messages: ChatMsg[];
  title: string;
  mutedNote: string;
  /** Why nothing can be sent right now, if so. */
  offline: string | null;
  muted: boolean;
  /** Returns false when messages are being sent too quickly. */
  onSend: (text: string) => boolean;
  onMute: (muted: boolean) => void;
  onClose: () => void;
}) {
  const connected = !offline;
  const [text, setText] = useState('');
  const [picker, setPicker] = useState(false);
  const [slow, setSlow] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLElement>(null);

  useEffect(() => {
    card.current?.scrollIntoView({ block: 'nearest' });
    // Not on touch screens, where it would throw the keyboard up.
    if (window.matchMedia('(hover: hover)').matches) input.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, picker]);

  const send = () => {
    if (!text.trim() || !connected) return;
    if (!onSend(text)) return setSlow(true);
    setSlow(false);
    setText('');
    setPicker(false);
  };

  /** Puts an emoji where the cursor is. */
  const insert = (emoji: string) => {
    const el = input.current;
    const from = el?.selectionStart ?? text.length;
    const to = el?.selectionEnd ?? text.length;
    const next = text.slice(0, from) + emoji + text.slice(to);
    if (next.length > CHAT_MAX) return;
    setText(next);
    requestAnimationFrame(() => el?.setSelectionRange(from + emoji.length, from + emoji.length));
  };

  return (
    <section
      ref={card}
      className="card chat"
      aria-label="Chat"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        if (picker) setPicker(false);
        else onClose();
      }}
    >
      <header className="chat-head">
        <span className="chat-title">{title}</span>
        <button className="link" aria-pressed={muted} onClick={() => onMute(!muted)}>
          {muted ? 'Unmute' : 'Mute'}
        </button>
        <button className="chat-icon" title="Close chat" aria-label="Close chat" onClick={onClose}>
          <XIcon size={16} />
        </button>
      </header>
      <div className="chat-list" ref={list} role="log" aria-live="polite">
        {messages.length === 0 && <p className="muted small center">Say hello 👋</p>}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg${m.mine ? ' mine-msg' : ''}${isEmojiOnly(m.text) ? ' emoji-msg' : ''}`} dir="auto">
            {m.by && <span className={`chat-by by-${m.by.color}`}>{m.by.name}</span>}
            {m.text}
          </div>
        ))}
      </div>
      {(muted || slow || !connected) && (
        <p className="muted small center" role="status">
          {offline ? offline : slow ? 'You’re sending messages too quickly. Wait a moment.' : mutedNote}
        </p>
      )}
      {picker && (
        <div className="emoji-grid" role="group" aria-label="Emojis">
          {EMOJIS.map((e) => (
            <button key={e} type="button" aria-label={`Insert ${e}`} onClick={() => insert(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <button type="button" className={`chat-icon${picker ? ' on' : ''}`} title="Emojis" aria-label="Emojis" aria-expanded={picker} onClick={() => setPicker((p) => !p)}>
          <SmileIcon size={20} />
        </button>
        <input
          ref={input}
          value={text}
          maxLength={CHAT_MAX}
          disabled={!connected}
          placeholder="Write a message"
          aria-label="Message"
          autoComplete="off"
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
        />
        <button className="btn primary small" disabled={!connected || !text.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Group chat (4-player rooms)                                         */
/* ------------------------------------------------------------------ */

export function GroupChat({ chat, offline, onClose }: { chat: RoomChat; offline: string | null; onClose: () => void }) {
  const { messages, muted, unread } = useStore(chat);
  useEffect(() => {
    if (unread) chat.read();
  }, [unread, chat]);
  return (
    <Chat
      messages={messages}
      title="Room chat"
      mutedNote="You won’t see new messages from this room."
      offline={offline}
      muted={muted}
      onSend={(text) => chat.send(text)}
      onMute={(m) => chat.mute(m)}
      onClose={onClose}
    />
  );
}

export function GroupChatButton({ chat, open, onToggle, label = false }: { chat: RoomChat; open: boolean; onToggle: () => void; label?: boolean }) {
  const { unread } = useStore(chat);
  return (
    <button
      className={`${label ? 'btn' : 'icon-btn'} chat-btn${open ? ' on' : ''}`}
      title={open ? 'Close chat' : 'Chat'}
      aria-label={unread ? `Chat, ${unread} unread` : 'Chat'}
      aria-expanded={open}
      onClick={onToggle}
    >
      <ChatIcon size={label ? 17 : undefined} />
      {label && ' Chat'}
      {unread > 0 && !open && <span className="unread">{unread > 9 ? '9+' : unread}</span>}
    </button>
  );
}

/** A brief look at each message that arrives while the chat is closed. */
export function ChatPreview({ chat }: { chat: RoomChat }) {
  const { messages, unread } = useStore(chat);
  const seen = useRef(messages.at(-1)?.id ?? 0);
  const [shown, setShown] = useState<ChatMsg | null>(null);
  useEffect(() => {
    const last = messages.at(-1);
    if (!last || last.mine || last.id <= seen.current) return;
    seen.current = last.id;
    setShown(last);
    const t = setTimeout(() => setShown(null), 3500);
    return () => clearTimeout(t);
  }, [messages]);
  if (!shown || !unread) return null;
  return (
    <div className="toast toast-chat">
      {shown.by?.name}: {shown.text}
    </div>
  );
}
