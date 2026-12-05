'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { chatFileTypes, maxChatFileBytes, maxChatFileTotalBytes, maxChatFiles } from '@/lib/planner/chat-attachment-limits';


interface Message {
  id: string;
  role: 'USER' | 'ASSISTANT' | 'CHANGE';
  body: string;
  author: string | null;
  status: string | null;
  createdAt: string;
  attachments?: { id: string; filename: string; mimeType: string; sizeBytes: number }[];
  action: { target?: string; addedEntryId?: string; failureDetail?: string; args: { data?: Record<string, unknown> } } | null;
}

type CalendarStatus = { configured: boolean; calendarName: string | null; canManage: boolean };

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

const starters = ['timeline', 'packing', 'ideas'] as const;

function replyText(text: string): ReactNode {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

export function PlannerChat({ tripId, viewer }: { tripId: string; viewer: string }) {
  const t = useTranslations('plannerChat');
  const shared = useTranslations('shared');
  const ideas = useTranslations('tripIdeas');
  const locale = useLocale();
  const url = '/api/v1/trips/' + tripId + '/planner-chat';
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [calendar, setCalendar] = useState<CalendarStatus | null>(null);
  const [draft, setDraft] = useState('');
  const draftKey = 'trails:planner-draft:' + JSON.stringify([tripId, viewer]);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const [announcedReply, setAnnouncedReply] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null);
  const [sendError, setSendError] = useState('');
  const [errorDetail, setErrorDetail] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stayAtLatest = useRef(true);
  const preserveHistory = useRef<{ first: HTMLElement; top: number } | null>(null);
  const scrollOnSend = useRef(false);
  const requestOrder = useRef(0);
  const receivedFirstPage = useRef(false);
  const newestAssistant = useRef<string | null>(null);
  const pending = useRef<string[]>([]);
  useEffect(() => {
    try { setDraft(sessionStorage.getItem(draftKey)?.slice(0, 4000) ?? ''); } catch { /* Storage is optional. */ }
  }, [draftKey]);

  function updateDraft(text: string) {
    setDraft(text);
    try {
      if (text) sessionStorage.setItem(draftKey, text);
      else sessionStorage.removeItem(draftKey);
    } catch { /* Keep the in-memory draft if storage is unavailable. */ }
  }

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
        messages: Message[]; enabled: boolean; hasEarlier: boolean; calendar?: CalendarStatus;
        changes: Pick<Message, 'id' | 'status' | 'author' | 'action'>[];
      };
      if (signal?.aborted || order !== requestOrder.current) return;
      const reply = page.messages.findLast((message) => message.role === 'ASSISTANT')?.id ?? null;
      if (!receivedFirstPage.current) {
        receivedFirstPage.current = true;
        setMore(page.hasEarlier);
      } else if (reply && reply !== newestAssistant.current) {
        setAnnouncedReply(reply);
      }
      newestAssistant.current = reply;
      setMessages((current) => {
        const changes = new Map(page.changes.map((change) => [change.id, change]));
        const merged = new Map(current.map((message) => [message.id, { ...message, ...changes.get(message.id) }]));
        for (const message of page.messages) merged.set(message.id, message);
        return [...merged.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      });
      setEnabled(page.enabled);
      setCalendar(page.calendar ?? null);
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

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    const area = log.current;
    if (!area) return;
    if (preserveHistory.current) {
      const { first, top } = preserveHistory.current;
      area.scrollTop += first.getBoundingClientRect().top - top;
      preserveHistory.current = null;
    } else if (stayAtLatest.current || scrollOnSend.current) {
      area.scrollTop = area.scrollHeight;
      scrollOnSend.current = false;
    }
  }, [messages, busy]);

  function updateScroll() {
    const area = log.current;
    if (!area) return;
    stayAtLatest.current = area.scrollHeight - area.clientHeight - area.scrollTop < 72;
    setAwayFromLatest(!stayAtLatest.current);
  }

  function jumpToLatest() {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
    updateScroll();
  }

  async function copy(message: Message) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(message.body);
      ok = true;
    } catch { /* The answer remains selectable. */ }
    setCopyState({ id: message.id, ok });
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopyState(null), 2200);
  }

  async function loadEarlier() {
    const first = messages[0];
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const response = await fetch(url + '?before=' + first.id);
      if (!response.ok) throw new Error();
      const page = await response.json() as { messages: Message[]; hasEarlier: boolean };
      const anchor = document.getElementById('chat-' + first.id);
      if (anchor) preserveHistory.current = { first: anchor, top: anchor.getBoundingClientRect().top };
      setMessages((current) => [...new Map([...page.messages, ...current].map((message) => [message.id, message])).values()]);
      setMore(page.hasEarlier);
    } catch { setLoadError(true); }
    finally { setLoadingEarlier(false); }
  }

  async function submit(type: 'message' | 'apply' | 'dismiss', id: string, text?: string) {
    if (busy) return;
    setBusy(true);
    setSendError('');
    setErrorDetail('');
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
      const { error, detail } = await response.json() as { error?: string; detail?: string };
      if (!response.ok) {
        setSendError(error ?? 'request_failed');
        setErrorDetail(detail ?? '');
      }
      if (type === 'message' && (response.ok || error === 'ai_unavailable')) {
        updateDraft('');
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
    setErrorDetail('');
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
  const dayFormat = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' });
  const waiting = messages.filter((message) => message.role === 'CHANGE' && message.status === 'PENDING');
  const bytesFormat = new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 });
  function fieldValue(field: string, value: unknown): string {
    if (value === null) return t('cleared');
    if (typeof value === 'boolean') return t(value ? 'yes' : 'no');
    if ((field === 'start' || field === 'end') && value && typeof value === 'object') {
      const endpoint = value as { date?: string; dateTime?: string; timeZone?: string };
      if (endpoint.date) return endpoint.date;
      if (endpoint.dateTime) return endpoint.dateTime.replace('T', ' ') + (endpoint.timeZone ? ' · ' + endpoint.timeZone : '');
    }
    if (typeof value !== 'string') return JSON.stringify(value);
    if ((field === 'priority' || field === 'weatherSuitability') && ideas.has(field + '.' + value)) {
      return ideas(field + '.' + value);
    }
    const group = field === 'subtype' ? 'entrySubtype' : field;
    if ((field === 'entryType' || field === 'subtype') && shared.has(group + '.' + value)) {
      return shared(group + '.' + value);
    }
    return /^(startAt|endAt)$/.test(field) ? value.replace('T', ' ') : value;
  }

  return (
    <main className="page planner-chat">
      <section className="planner-chat-panel" aria-labelledby="planner-chat-title">
        <div className="planner-chat-visually-hidden" role="status" aria-atomic="true">
          {announcedReply && <span key={announcedReply}>{t('newReply')}</span>}
        </div>
        <h2 className="planner-chat-visually-hidden" id="planner-chat-title">{t('title')}</h2>
        {enabled === false && <p className="planner-chat-notice" role="status">{t('notConfigured')}</p>}
        {loadError && <p className="planner-chat-notice" role="alert">{t('loadError')}{' '}
          <button type="button" className="planner-chat-link" onClick={() => void refresh()}>{t('retry')}</button>
        </p>}
        <div className="planner-chat-history" ref={log} onScroll={updateScroll} tabIndex={0} aria-label={t('title')}>
          {!messages.length && enabled === null && !loadError &&
            <p role="status" className="planner-chat-loading">{t('loading')}</p>}
          {!messages.length && enabled === true && !loadError && <div className="planner-chat-empty">
            <h3>{t('emptyHeading')}</h3>
            <p>{t('description')}</p>
            <div className="planner-chat-starters">
              {starters.map((starter, index) => <button key={starter} type="button" disabled={busy || !!draft.trim()}
                onClick={() => { updateDraft(t(`starters.${starter}.prompt`)); composer.current?.focus(); }}>
                <span aria-hidden="true">{['↗', '✓', '✧'][index]}</span>
                {t(`starters.${starter}.label`)}
              </button>)}
            </div>
          </div>}
          <ol className="planner-chat-log" aria-label={t('title')}>
            {more && <li className="planner-chat-day"><button className="planner-chat-link" type="button"
              disabled={loadingEarlier} onClick={loadEarlier}>{t('earlier')}</button></li>}
            {messages.map((message, index) => {
              const time = new Date(message.createdAt);
              const day = dayFormat.format(time);
              const previous = messages[index - 1];
              const previousTime = previous && new Date(previous.createdAt);
              const newDay = !previousTime || day !== dayFormat.format(previousTime);
              const grouped = !!previousTime && !newDay &&
                message.role === 'USER' && previous.role === 'USER' && !!message.author && message.author === previous.author &&
                time.getTime() - previousTime.getTime() <= 5 * 60_000;
              const assistant = message.role === 'ASSISTANT';
              const own = message.role === 'USER' && message.author === viewer;
              const name = assistant ? t('assistant') : message.author ?? t('traveler');
              const proposed = message.role === 'CHANGE';
              const status = message.status ?? 'FAILED';
              const addedEntryId = status === 'APPLIED' && message.action?.addedEntryId;
              const fields = visibleFields(message.action?.args.data);
              const compactProposal = status === 'APPLIED' || status === 'DISMISSED';
              const subject = message.action?.target ?? (compactProposal
                ? fields.find(([field, value]) => ['title', 'name', 'text'].includes(field) && typeof value === 'string')?.[1]
                : null);
              const fieldList = fields.length > 0 && <dl className="planner-chat-fields">
                {fields.map(([field, value]) => (
                  <div key={field}><dt>{t.has('fields.' + field) ? t('fields.' + field) : field.replace(/([a-z])([A-Z])/g, '$1 $2')}</dt>
                    <dd>{fieldValue(field, value)}</dd></div>
                ))}
              </dl>;
              const details = fieldList && <details className="planner-chat-proposal-details">
                <summary>{t('proposalDetails')}</summary>
                {fieldList}
              </details>;
              return <li key={message.id} className={'planner-chat-event' + (grouped ? ' is-grouped' : '')}>
                {newDay && <div className="planner-chat-day"><time dateTime={message.createdAt}>{day}</time></div>}
                <article id={'chat-' + message.id} tabIndex={proposed ? -1 : undefined}
                  className={`planner-chat-message planner-chat-${message.role.toLowerCase()}${own ? ' is-own' : ''}`}>
                  {addedEntryId ? <>
                    <div className="planner-chat-added">
                      <span className="planner-chat-status status-applied">{t('timelineAdded')}</span>
                      <a href={`/trips/${tripId}/entries/${addedEntryId}`}>{String(message.action?.args.data?.title ?? '')}</a>
                      {!!message.action?.args.data?.startAt && <small>{fieldValue('startAt', message.action.args.data.startAt)}</small>}
                      {message.author && <small>{message.author}</small>}
                    </div>
                    {details}
                  </> : proposed ? <>
                    <div className="planner-chat-proposal-label">
                      <span>{t('proposal')}</span>
                      <span className={'planner-chat-status status-' + status.toLowerCase()}>{t('badges.' + status)}</span>
                    </div>
                    <h3>{t.has('operations.' + message.body) ? t('operations.' + message.body) : message.body}</h3>
                    {typeof subject === 'string' && <p className="planner-chat-target">{subject}</p>}
                    {status === 'FAILED' && message.action?.failureDetail &&
                      <p className="planner-chat-notice">{message.action.failureDetail}</p>}
                    {compactProposal ? details : fieldList}
                    {status === 'PENDING' ? <div className="planner-chat-actions">
                      <button className="btn btn-primary" type="button" disabled={busy}
                        onClick={() => void submit('apply', message.id)}>{t('apply')}</button>
                      <button className="btn" type="button" disabled={busy}
                        onClick={() => void submit('dismiss', message.id)}>{t('dismiss')}</button>
                    </div> : <p className="planner-chat-decision">{t('statuses.' + status)}
                      {message.author ? ' · ' + message.author : ''}</p>}
                  </> : <>
                    <div className={'planner-chat-message-meta' + (grouped ? ' is-grouped' : '')}>
                      {!grouped && <span className="planner-chat-avatar" aria-hidden="true">{assistant ? '✦' : Array.from(name)[0]?.toLocaleUpperCase(locale)}</span>}
                      <strong className={grouped ? 'planner-chat-visually-hidden' : undefined}>{name}</strong>
                      <time dateTime={message.createdAt}>{timeFormat.format(time)}</time>
                    </div>
                    {message.body && <p className="planner-chat-text">{assistant ? replyText(message.body) : message.body}</p>}
                    {!!message.attachments?.length && <ul className="planner-chat-files">
                      {message.attachments.map((file) => {
                        const href = url + '/files/' + file.id;
                        const image = file.mimeType.startsWith('image/');
                        return <li key={file.id}><a href={href} target="_blank" rel="noopener noreferrer">
                          <span className="planner-chat-file-icon" aria-hidden="true">
                            <span>{image ? '▧' : 'PDF'}</span>
                            {image && <img src={href} alt="" loading="lazy" decoding="async"
                              onError={(event) => { event.currentTarget.hidden = true; }} />}
                          </span>
                          <span className="planner-chat-file-caption">
                            <span className="planner-chat-file-label">{file.filename}</span>
                            <small>{image ? t('image') : 'PDF'} · {bytesFormat.format(Math.max(.1, file.sizeBytes / 1024 ** 2))}</small>
                          </span>
                        </a></li>;
                      })}
                    </ul>}
                    {message.status === 'FAILED' && <p className="planner-chat-notice">{t('errorAi')}</p>}
                    {assistant && message.body && <button type="button" className="planner-chat-link planner-chat-copy"
                      onClick={() => void copy(message)} aria-live="polite">
                      <span className="planner-chat-copy-icon" aria-hidden="true">⧉</span>
                      <span>{copyState?.id === message.id ? t(copyState.ok ? 'copied' : 'copyFailed') : t('copy')}</span>
                    </button>}
                  </>}
                </article>
              </li>;
            })}
            {chatBusy && <li className="planner-chat-thinking" role="status"><span aria-hidden="true">✦</span>{t('thinking')}</li>}
          </ol>
        </div>
        <div className="planner-chat-dock">
          {(waiting.length > 0 || awayFromLatest || calendar?.calendarName || (calendar?.configured && calendar.canManage)) &&
            <div className="planner-chat-shortcuts">
              {calendar?.configured && calendar.canManage
                ? <a className="planner-chat-link planner-chat-calendar" href={`/trips/${tripId}/planner-chat/calendar`}>
                  {calendar.calendarName ? t('calendarConnected', { name: calendar.calendarName }) : t('calendarSettings')}
                </a>
                : calendar?.calendarName && <span className="planner-chat-calendar">
                  {t('calendarConnected', { name: calendar.calendarName })}
                </span>}
            {waiting.length > 0 && <button type="button" className="planner-chat-link"
              onClick={() => document.getElementById('chat-' + waiting.at(-1)?.id)?.focus()}>
              {t('reviewCount', { count: waiting.length })}
            </button>}
            {awayFromLatest && <button type="button" className="planner-chat-link" onClick={jumpToLatest}>↓ {t('latest')}</button>}
          </div>}
          {sendError && <p className="planner-chat-notice" role="alert">
            {t.has('errors.' + sendError) ? t('errors.' + sendError) : t('errors.request_failed')}
            {errorDetail && <> {errorDetail}</>}
          </p>}
          <form className="planner-chat-compose" aria-label={t('message')} onSubmit={send}
            onDragOver={(event) => {
              if (enabled === true && !busy && event.dataTransfer.types.includes('Files')) event.preventDefault();
            }}
            onDrop={(event) => {
              if (enabled !== true || busy || !event.dataTransfer.files.length) return;
              event.preventDefault(); pick(event.dataTransfer.files);
            }}>
            {files.length > 0 && <ul className="planner-chat-drafts">
              {files.map((file, index) => <li key={index}>
                <span title={file.name}>{file.name}</span>
                <button type="button" disabled={busy} aria-label={t('removeFile', { name: file.name })}
                  onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}>×</button>
              </li>)}
            </ul>}
            <div className="planner-chat-composer-row">
              <label className="planner-chat-picker" title={t('attach')}>
                <span aria-hidden="true">+</span>
                <input type="file" aria-label={t('attach')} accept={chatFileTypes.join(',')} multiple disabled={enabled !== true || busy}
                  onChange={(event) => { pick(event.currentTarget.files); event.currentTarget.value = ''; }} />
              </label>
              <textarea id="planner-message" ref={composer} rows={1} value={draft} maxLength={4000}
                aria-label={t('message')} placeholder={t('placeholder')}
                onPaste={(event) => {
                  if (enabled === true && !busy && event.clipboardData.files.length) {
                    pick(event.clipboardData.files);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (!busy && !chatBusy) send(event);
                  }
                }}
                disabled={busy}
                onChange={(event) => updateDraft(event.target.value)} />
              <button type="submit" className="planner-chat-send" aria-label={t('send')} title={t('sendShortcut')}
                disabled={enabled !== true || busy || chatBusy || (!draft.trim() && !files.length)}>
                <span aria-hidden="true">↑</span>
              </button>
            </div>
          </form>
        </div>
      </section>
    </main>
  );
}
