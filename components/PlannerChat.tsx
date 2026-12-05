'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { chatFileTypes, maxChatFileBytes, maxChatFileTotalBytes, maxChatFiles } from '@/lib/planner/chat-attachment-limits';


interface Message {
  id: string;
  role: 'USER' | 'ASSISTANT' | 'CHANGE';
  body: string;
  author: string | null;
  status: string | null;
  createdAt: string;
  attachments?: { id: string; filename: string; mimeType: string; sizeBytes: number }[];
  action: { target?: string; args: { data?: Record<string, unknown> } } | null;
}

function visibleFields(data: Record<string, unknown> | undefined) {
  return Object.entries(data ?? {}).filter(([field]) => field !== 'tripId');
}

function newMessageId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function PlannerChat({ tripId }: { tripId: string }) {
  const t = useTranslations('plannerChat');
  const locale = useLocale();
  const url = '/api/v1/trips/' + tripId + '/planner-chat';
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [sendError, setSendError] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const scrollOnSend = useRef(false);
  const requestOrder = useRef(0);
  const receivedFirstPage = useRef(false);
  const pending = useRef<string[]>([]);
  useEffect(() => {
    pending.current = messages.filter((message) => message.role === 'CHANGE' &&
      ['PENDING', 'APPLYING'].includes(message.status ?? '')).map(({ id }) => id).slice(-60);
  }, [messages]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const order = ++requestOrder.current;
    try {
      const response = await fetch(url + (pending.current.length ? '?watch=' + pending.current.join(',') : ''), { signal });
      if (!response.ok) throw new Error();
      const page = await response.json() as {
        messages: Message[]; enabled: boolean; hasEarlier: boolean;
        changes: Pick<Message, 'id' | 'status' | 'author'>[];
      };
      if (signal?.aborted || order !== requestOrder.current) return;
      if (!receivedFirstPage.current) {
        receivedFirstPage.current = true;
        setMore(page.hasEarlier);
      }
      setMessages((current) => {
        const changes = new Map(page.changes.map((change) => [change.id, change]));
        const merged = new Map(current.map((message) => [message.id, { ...message, ...changes.get(message.id) }]));
        for (const message of page.messages) merged.set(message.id, message);
        return [...merged.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      });
      setEnabled(page.enabled);
      setLoadError(false);
    } catch {
      if (!signal?.aborted && order === requestOrder.current) setLoadError(true);
    }
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(controller.signal);
    }, 3500);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [refresh]);

  useEffect(() => {
    if (scrollOnSend.current) {
      end.current?.scrollIntoView({ block: 'nearest' });
      scrollOnSend.current = false;
    }
  }, [messages, busy]);

  async function loadEarlier() {
    const first = messages[0];
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const response = await fetch(url + '?before=' + first.id);
      if (!response.ok) throw new Error();
      const page = await response.json() as { messages: Message[]; hasEarlier: boolean };
      setMessages((current) => [...new Map([...page.messages, ...current].map((message) => [message.id, message])).values()]);
      setMore(page.hasEarlier);
    } catch { setLoadError(true); }
    finally { setLoadingEarlier(false); }
  }

  async function submit(type: 'message' | 'apply' | 'dismiss', id: string, text?: string) {
    if (busy) return;
    setBusy(true);
    setSendError('');
    try {
      const multipart = type === 'message' && files.length > 0;
      const body = multipart ? new FormData() : null;
      if (body) {
        body.set('id', id);
        body.set('text', text ?? '');
        for (const file of files) body.append('files', file);
      }
      const response = await fetch(url, {
        method: 'POST',
        ...(body ? { body } : {
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, id, text }),
        }),
      });
      const { error } = await response.json() as { error?: string };
      if (!response.ok) {
        setSendError(error ?? 'request_failed');
      }
      if (type === 'message' && (response.ok || error === 'ai_unavailable')) {
        setDraft('');
        setFiles([]);
      }
    } catch { setSendError('request_failed'); }
    finally {
      if (type === 'message') scrollOnSend.current = true;
      await refresh();
      setBusy(false);
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (enabled && (draft.trim() || files.length)) void submit('message', newMessageId(), draft.trim());
  }

  function pick(picked: FileList | null) {
    if (!picked?.length) return;
    const items = [...files, ...picked];
    if (items.length > maxChatFiles || items.some((file) => file.size > maxChatFileBytes) ||
        items.reduce((total, file) => total + file.size, 0) > maxChatFileTotalBytes) {
      setSendError('attachment_limit');
      return;
    }
    setSendError('');
    setFiles(items);
  }

  const chatBusy = messages.slice(-10).some(({ role, status, createdAt }) =>
    role === 'USER' && status === 'APPLYING' && Date.now() - Date.parse(createdAt) < 70_000);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
  return (
    <main className="page planner-chat">
      <h2>{t('title')}</h2>
      <p className="text-soft">{t('description')}</p>
      {enabled === false && <p role="status">{t('notConfigured')}</p>}
      {loadError && <p role="alert">{t('loadError')} <button className="btn" onClick={() => void refresh()}>{t('retry')}</button></p>}
      <ol className="planner-chat-log" aria-label={t('title')}>
        {more && <li><button className="btn" type="button" disabled={loadingEarlier} onClick={loadEarlier}>{t('earlier')}</button></li>}
        {messages.map((message) => (
          <li key={message.id} className={'card planner-chat-message planner-chat-' + message.role.toLowerCase()}>
            <div className="planner-chat-message-meta">
              <strong>{message.role === 'USER' ? message.author ?? t('traveler') : t('assistant')}</strong>
              <time dateTime={message.createdAt}>{dateFormat.format(new Date(message.createdAt))}</time>
            </div>
            {message.role === 'USER' || message.role === 'ASSISTANT' ? (
              <>
                {message.body && <p className="planner-chat-text">{message.body}</p>}
                {!!message.attachments?.length && <ul className="planner-chat-files">
                  {message.attachments.map((file) => {
                    const href = url + '/files/' + file.id;
                    return <li key={file.id}>
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {file.mimeType.startsWith('image/') &&
                          <img src={href} alt="" loading="lazy" decoding="async" />}
                        {file.filename}
                      </a>
                    </li>;
                  })}
                </ul>}
                {message.status === 'FAILED' && <p className="text-soft">{t('errorAi')}</p>}
              </>
            ) : (
              <>
                <h3>{t('proposal')} · {t.has('operations.' + message.body) ? t('operations.' + message.body) : message.body}</h3>
                {message.action?.target && <p>{message.action.target}</p>}
                <dl>{visibleFields(message.action?.args.data).map(([field, value]) => (
                  <div key={field}><dt>{t.has('fields.' + field) ? t('fields.' + field) : field}</dt>
                    <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd></div>
                ))}</dl>
                {message.status === 'PENDING' ? <div className="row">
                  <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void submit('apply', message.id)}>{t('apply')}</button>
                  <button className="btn" type="button" disabled={busy} onClick={() => void submit('dismiss', message.id)}>{t('dismiss')}</button>
                </div> : <p className="text-soft">{t('statuses.' + (message.status ?? 'FAILED'))}{message.author ? ' · ' + message.author : ''}</p>}
              </>
            )}
          </li>
        ))}
      </ol>
      <div ref={end} />
      {chatBusy && <p role="status">{t('thinking')}</p>}
      {sendError && <p role="alert">{t.has('errors.' + sendError) ? t('errors.' + sendError) : t('errors.request_failed')}</p>}
      <form className="planner-chat-compose" onSubmit={send}>
        <label htmlFor="planner-message">{t('message')}</label>
        <textarea id="planner-message" rows={3} value={draft} maxLength={4000} onChange={(event) => setDraft(event.target.value)} />
        {files.length > 0 && <ul className="planner-chat-files">
          {files.map((file, index) => <li key={index} className="planner-chat-file-draft">
            <span>{file.name}</span>
            <button type="button" className="btn" disabled={busy}
              aria-label={t('removeFile', { name: file.name })}
              onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}>
              {t('removeAttachment')}
            </button>
          </li>)}
        </ul>}
        <label className="btn planner-chat-picker">
          {t('attach')}
          <input type="file" accept={chatFileTypes.join(',')} multiple disabled={enabled !== true || busy}
            onChange={(event) => {
              pick(event.currentTarget.files);
              event.currentTarget.value = '';
            }} />
        </label>
        <button className="btn btn-primary" disabled={enabled !== true || busy || chatBusy || (!draft.trim() && !files.length)}>{t('send')}</button>
      </form>
    </main>
  );
}
