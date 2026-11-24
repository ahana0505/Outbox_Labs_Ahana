import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import { AlertCircle, Archive, ArrowLeft, Bold, Check, ChevronDown, Clock3, Filter, Italic, List, ListOrdered, LoaderCircle, LogOut, Mail, Paperclip, RefreshCw, RotateCcw, Search, Send, Star, Trash2, Underline, Upload, X } from 'lucide-react';
import { api, EmailAttachment, EmailRow, EmailResponse, googleLoginUrl, User } from './api';

type View = 'scheduled' | 'sent' | 'archived' | 'trash' | 'compose' | 'detail';
const mailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function dateTime(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
function GoogleMark() { return <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.1v5h6.6c3.9-3.6 6.1-8.8 6.1-14.8Z"/><path fill="#34A853" d="M24 44c5.6 0 10.3-1.8 13.7-4.8l-6.6-5c-1.8 1.2-4.1 2-7.1 2-5.4 0-9.9-3.6-11.5-8.5H5.7v5.1A20.7 20.7 0 0 0 24 44Z"/><path fill="#4285F4" d="M12.5 27.7a12.5 12.5 0 0 1 0-7.4v-5.1H5.7a20.5 20.5 0 0 0 0 17.6l6.8-5.1Z"/><path fill="#EA4335" d="M24 11.8c3.1 0 5.9 1.1 8.1 3.2l6.1-6.1A20.3 20.3 0 0 0 24 4 20.7 20.7 0 0 0 5.7 15.2l6.8 5.1C14.1 15.4 18.6 11.8 24 11.8Z"/></svg>; }

function Login({ onLogin, error, setError }: { onLogin: (user: User) => void; error: string; setError: (value: string) => void }) {
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(''); setBusy(true);
    const form = new FormData(event.currentTarget);
    try {
      const payload = { email: String(form.get('email')), password: String(form.get('password')), ...(signup ? { name: String(form.get('name')) } : {}) };
      const result = await api<{ user: User }>(signup ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify(payload) });
      onLogin(result.user);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not sign in.'); }
    finally { setBusy(false); }
  }
  return <main className="login-page">
    <section className="login-card">
      <h1>Login</h1>
      <button className="google-button" onClick={() => { window.location.href = googleLoginUrl; }}><GoogleMark /><span>Login with Google</span></button>
      <div className="separator"><span /><button type="button" onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'or login through email' : 'or sign up through email'}</button><span /></div>
      <form onSubmit={submit} className="login-form">
        {signup && <input name="name" placeholder="Full name" autoComplete="name" required />}
        <input name="email" type="email" placeholder="Email ID" autoComplete="email" required />
        <input name="password" type="password" placeholder="Password" autoComplete={signup ? 'new-password' : 'current-password'} minLength={8} required />
        {error && <div className="form-error"><AlertCircle size={15} />{error}</div>}
        <button className="primary-button login-submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : signup ? 'Create account' : 'Login'}</button>
      </form>
    </section>
  </main>;
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>('scheduled');
  const [detailReturn, setDetailReturn] = useState<'scheduled' | 'sent' | 'archived' | 'trash'>('scheduled');
  const [rows, setRows] = useState<EmailRow[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [nextPage, setNextPage] = useState<{ scheduled?: string | null; sent?: string | null; failed?: string | null; archived?: string | null; trash?: string | null }>({});
  const [query, setQuery] = useState('');
  const [starredOnly, setStarredOnly] = useState(false);
  const [selected, setSelected] = useState<EmailRow | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [fetching, setFetching] = useState(false);

  useEffect(() => {
    void api<{ user: User }>('/auth/me').then(result => setUser(result.user)).catch(() => undefined).finally(() => setLoading(false));
    const params = new URLSearchParams(window.location.search);
    if (params.has('auth')) setError('Google sign-in did not complete. Check the OAuth settings and try again.');
    if (params.has('auth')) window.history.replaceState({}, '', '/');
  }, []);

  const refresh = useCallback(async () => {
    if (!user) return;
    setFetching(true);
    try {
      const path = (status: string, folder = 'active') => `/api/emails?status=${status}&folder=${folder}&q=${encodeURIComponent(query)}&starred=${starredOnly}&limit=100`;
      if (view === 'sent') {
        const [sent, failed] = await Promise.all([api<EmailResponse>(path('sent')), api<EmailResponse>(path('failed'))]);
        setRows([...sent.emails, ...failed.emails].sort((a, b) => new Date(b.sentAt ?? b.failedAt ?? b.scheduledAt).getTime() - new Date(a.sentAt ?? a.failedAt ?? a.scheduledAt).getTime()));
        setCounts(sent.counts); setNextPage({ sent: sent.nextCursor, failed: failed.nextCursor });
      } else if (view === 'archived' || view === 'trash') {
        const result = await api<EmailResponse>(path('scheduled', view));
        setRows(result.emails); setCounts(result.counts); setNextPage({ [view]: result.nextCursor });
      } else {
        const result = await api<EmailResponse>(path('scheduled'));
        setRows(result.emails); setCounts(result.counts); setNextPage({ scheduled: result.nextCursor });
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load emails.'); }
    finally { setFetching(false); }
  }, [user, view, query, starredOnly]);

  async function loadMore() {
    setFetching(true);
    try {
      const path = (status: string, cursor?: string | null, folder = 'active') => `/api/emails?status=${status}&folder=${folder}&q=${encodeURIComponent(query)}&starred=${starredOnly}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      if (view === 'sent') {
        const [sent, failed] = await Promise.all([
          nextPage.sent ? api<EmailResponse>(path('sent', nextPage.sent)) : Promise.resolve({ emails: [], counts: {}, nextCursor: null } as EmailResponse),
          nextPage.failed ? api<EmailResponse>(path('failed', nextPage.failed)) : Promise.resolve({ emails: [], counts: {}, nextCursor: null } as EmailResponse),
        ]);
        setRows(current => [...current, ...sent.emails, ...failed.emails].sort((a, b) => new Date(b.sentAt ?? b.failedAt ?? b.scheduledAt).getTime() - new Date(a.sentAt ?? a.failedAt ?? a.scheduledAt).getTime()));
        setNextPage({ sent: sent.nextCursor, failed: failed.nextCursor });
      } else if (view === 'archived' || view === 'trash') {
        const result = await api<EmailResponse>(path('scheduled', nextPage[view], view));
        setRows(current => [...current, ...result.emails]); setNextPage({ [view]: result.nextCursor });
      } else {
        const result = await api<EmailResponse>(path('scheduled', nextPage.scheduled));
        setRows(current => [...current, ...result.emails]); setNextPage({ scheduled: result.nextCursor });
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not load more emails.'); }
    finally { setFetching(false); }
  }

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (view === 'sent' || view === 'scheduled' || view === 'archived' || view === 'trash') { const timer = window.setInterval(() => void refresh(), 10000); return () => window.clearInterval(timer); } }, [view, refresh]);
  useEffect(() => { if (toast) { const timer = window.setTimeout(() => setToast(''), 4200); return () => window.clearTimeout(timer); } }, [toast]);

  const scheduledCount = counts.scheduled ?? 0;
  const sentCount = counts.sent ?? 0;
  async function logout() { await api('/auth/logout', { method: 'POST' }).catch(() => undefined); setUser(null); setRows([]); setView('scheduled'); }
  function showView(next: View) { setError(''); setSelected(null); setView(next); }
  async function toggleRowStar(row: EmailRow) {
    try {
      const result = await api<{ email: EmailRow }>(`/api/emails/${row.id}`, { method: 'PATCH', body: JSON.stringify({ starred: !row.isStarred }) });
      setRows(current => current.map(item => item.id === row.id ? result.email : item));
      setSelected(current => current?.id === row.id ? result.email : current);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not update the star.'); }
  }
  if (loading) return <div className="boot"><LoaderCircle className="spin" /></div>;
  if (!user) return <Login onLogin={setUser} error={error} setError={setError} />;

  return <div className="app-shell">
    {view !== 'compose' && view !== 'detail' && <aside className="sidebar">
      <div className="brand"><img src="/onb-logo.png" alt="ONB" /></div>
      <details className="profile-account"><summary className="profile-menu" aria-label="Open account menu" title={user.name}>
        {user.avatar ? <img src={user.avatar} alt="" /> : <span className="avatar-fallback">{user.name.slice(0, 1).toUpperCase()}</span>}
        <span className="profile-copy"><b>{user.name}</b><small>{user.email}</small></span><ChevronDown size={15} />
      </summary><div className="profile-dropdown"><b>{user.name}</b><span>{user.email}</span><button type="button" onClick={() => void logout()}><LogOut size={14} />Logout</button></div></details>
      <button className="compose-outline" onClick={() => showView('compose')}>Compose</button>
      <div className="nav-caption">CORE</div>
      <button className={`nav-item ${view === 'scheduled' ? 'active' : ''}`} onClick={() => showView('scheduled')}><Clock3 size={16} />Scheduled<span>{scheduledCount}</span></button>
      <button className={`nav-item ${view === 'sent' ? 'active' : ''}`} onClick={() => showView('sent')}><Send size={15} />Sent<span>{sentCount}</span></button>
      <button className={`nav-item ${view === 'archived' ? 'active' : ''}`} onClick={() => showView('archived')}><Archive size={15} />Archived</button>
      <button className={`nav-item ${view === 'trash' ? 'active' : ''}`} onClick={() => showView('trash')}><Trash2 size={15} />Trash</button>
    </aside>}
    <main className={`main-panel ${view === 'compose' ? 'compose-panel' : ''} ${view === 'detail' ? 'message-panel' : ''}`}>
      {view === 'compose' ? <Compose user={user} error={error} onBack={() => showView('scheduled')} onScheduled={async (count) => { setToast(`${count} email${count === 1 ? '' : 's'} scheduled successfully.`); setView('scheduled'); await refresh(); }} onError={setError} /> : view === 'detail' && selected ? <EmailDetail user={user} email={selected} onBack={() => showView(detailReturn)} onStarred={updated => { setSelected(updated); setRows(current => current.map(row => row.id === updated.id ? updated : row)); }} onAction={(message, destination = detailReturn) => { setToast(message); setSelected(null); setView(destination); }} /> : <>
        <header className="toolbar">
          <label className="search-box"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search" /></label>
          <details className="filter-menu"><summary className={`toolbar-icon ${starredOnly ? 'filter-active' : ''}`} title="Filter emails" aria-label="Filter emails"><Filter size={15} /></summary><div className="filter-popover"><b>Filter emails</b><label><input type="checkbox" checked={starredOnly} onChange={event => setStarredOnly(event.target.checked)} />Starred only</label><button type="button" onClick={() => setStarredOnly(false)} disabled={!starredOnly}>Clear filters</button></div></details><button className="toolbar-icon" title="Refresh" onClick={() => void refresh()}><RefreshCw size={15} className={fetching ? 'spin' : ''} /></button>
        </header>
        {error && <div className="inline-error"><AlertCircle size={16} />{error}<button onClick={() => setError('')}><X size={14} /></button></div>}
        <section className="email-list" aria-label={`${view} email list`}>
          {fetching && rows.length === 0 ? <div className="list-state"><LoaderCircle className="spin" />Loading emails…</div> : rows.length === 0 ? <div className="list-state empty"><Mail size={24} /><b>No {view === 'sent' ? 'sent' : view === 'archived' ? 'archived' : view === 'trash' ? 'trashed' : 'scheduled'} emails yet</b><span>{query ? 'Try a different search.' : view === 'scheduled' ? 'Compose an email to see it here.' : view === 'trash' ? 'Deleted emails will appear here.' : view === 'archived' ? 'Archived emails will appear here.' : 'Sent emails will appear here.'}</span>{view === 'scheduled' && !query && <button className="primary-button" onClick={() => showView('compose')}>Compose New Email</button>}</div> : rows.map(row => <div className="email-row" key={row.id}>
            <button type="button" className="email-open" onClick={() => { setSelected(row); setDetailReturn(view === 'sent' || view === 'archived' || view === 'trash' ? view : 'scheduled'); setView('detail'); }}>
            <span className="row-to">To: {row.to}</span>{view === 'sent' && <span className={`status-pill ${row.status}`}>{row.status === 'failed' ? 'Failed' : 'Sent'}</span>}{view === 'scheduled' && <span className="time-pill"><Clock3 size={12} />{dateTime(row.scheduledAt)}</span>}{view === 'archived' && <span className="status-pill">Archived</span>}{view === 'trash' && <span className="status-pill failed">Trash</span>}
            <span className="row-subject">{row.subject}<span> - {row.body.replace(/\s+/g, ' ').slice(0, 105)}</span></span>
            </button><button type="button" className={`row-star-button ${row.isStarred ? 'selected' : ''}`} title={row.isStarred ? 'Unstar email' : 'Star email'} aria-label={row.isStarred ? 'Unstar email' : 'Star email'} aria-pressed={row.isStarred} disabled={Boolean(row.deletedAt)} onClick={() => void toggleRowStar(row)}><Star size={15} className="row-star" fill={row.isStarred ? 'currentColor' : 'none'} /></button>
          </div>)}
          {(nextPage.scheduled || nextPage.sent || nextPage.failed || nextPage.archived || nextPage.trash) && <button className="load-more" disabled={fetching} onClick={() => void loadMore()}>{fetching ? 'Loading…' : 'Load more emails'}</button>}
        </section>
      </>}
    </main>
    {toast && <div className="toast"><Check size={16} />{toast}</div>}
  </div>;
}

function Compose({ user, error, onBack, onScheduled, onError }: { user: User; error: string; onBack: () => void; onScheduled: (count: number) => void; onError: (message: string) => void }) {
  const [from, setFrom] = useState(user.email);
  const [recipientText, setRecipientText] = useState('');
  const [recipients, setRecipients] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [activeFormats, setActiveFormats] = useState({ bold: false, italic: false, underline: false, unorderedList: false, orderedList: false, quote: false });
  const [delay, setDelay] = useState('2');
  const [hourlyLimit, setHourlyLimit] = useState('200');
  const [startAt, setStartAt] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const recipientsCount = new Set([...recipients, ...(recipientText.match(mailPattern) ?? []).map(item => item.toLowerCase())]).size;
  const imagePreviews = useMemo(() => new Map(files.filter(file => file.type.startsWith('image/')).map(file => [file, URL.createObjectURL(file)])), [files]);
  useEffect(() => () => imagePreviews.forEach(url => URL.revokeObjectURL(url)), [imagePreviews]);

  function addAddresses(source: string, clearInput = true) {
    const found = [...new Set((source.match(mailPattern) ?? []).map(item => item.toLowerCase()))];
    if (!found.length && clearInput) { onError('Enter a valid recipient email address.'); return 0; }
    const merged = [...new Set([...recipients, ...found])];
    if (merged.length > 5000) { onError('A schedule can contain at most 5,000 recipients.'); return 0; }
    setRecipients(merged);
    if (clearInput) setRecipientText('');
    return found.length;
  }
  function onRecipientKey(event: KeyboardEvent<HTMLInputElement>) {
    if (['Enter', ',', ' '].includes(event.key) && recipientText.trim()) { event.preventDefault(); addAddresses(recipientText); }
    if (event.key === 'Backspace' && !recipientText && recipients.length) setRecipients(current => current.slice(0, -1));
  }
  function syncEditor() {
    const editor = editorRef.current;
    if (!editor) return;
    setBody(editor.innerText.replace(/\u00a0/g, ' '));
    setBodyHtml(editor.innerHTML);
    onError('');
  }
  const refreshFormatting = useCallback(() => {
    const editor = editorRef.current;
    const selection = document.getSelection();
    if (!editor || !selection?.anchorNode || !editor.contains(selection.anchorNode)) return;
    const anchorElement = selection.anchorNode.nodeType === Node.ELEMENT_NODE ? selection.anchorNode as Element : selection.anchorNode.parentElement;
    setActiveFormats({
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      underline: document.queryCommandState('underline'),
      unorderedList: document.queryCommandState('insertUnorderedList'),
      orderedList: document.queryCommandState('insertOrderedList'),
      quote: Boolean(anchorElement?.closest('blockquote')),
    });
  }, []);
  useEffect(() => {
    document.addEventListener('selectionchange', refreshFormatting);
    return () => document.removeEventListener('selectionchange', refreshFormatting);
  }, [refreshFormatting]);
  function formatEditor(command: string) {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(command, false, command === 'formatBlock' ? 'blockquote' : undefined);
    syncEditor();
    refreshFormatting();
  }
  function clearEditorFormatting() {
    if (!editorRef.current) return;
    editorRef.current.focus();
    document.execCommand('removeFormat');
    document.execCommand('formatBlock', false, 'p');
    syncEditor();
    refreshFormatting();
  }
  async function parseLeadFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      const text = await file.text(); const count = addAddresses(text, false);
      if (count) setNotice(`${count} unique email address${count === 1 ? '' : 'es'} detected in ${file.name}.`);
      event.target.value = '';
    } catch { onError(`Could not read ${file.name}.`); event.target.value = ''; }
  }
  function chooseAttachment(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? []);
    const tooLarge = chosen.find(file => file.size > 4 * 1024 * 1024);
    if (tooLarge) { onError(`${tooLarge.name} is larger than the 4 MB attachment limit.`); event.target.value = ''; return; }
    const next = [...files, ...chosen];
    if (next.length > 4) { onError('You can attach up to four files.'); event.target.value = ''; return; }
    if (next.reduce((sum, file) => sum + file.size, 0) > 8 * 1024 * 1024) { onError('Attachments must total 8 MB or less.'); event.target.value = ''; return; }
    setFiles(next); onError(''); event.target.value = '';
  }
  async function schedule(event: FormEvent) {
    event.preventDefault(); onError('');
    const all = [...new Set([...recipients, ...(recipientText.match(mailPattern) ?? []).map(item => item.toLowerCase())])];
    if (!all.length) { onError('Add at least one recipient email or upload a lead list.'); return; }
    if (all.length > 5000) { onError('A schedule can contain at most 5,000 recipients.'); return; }
    if (!from.trim()) { onError('Choose a sender email address.'); return; }
    if (!subject.trim() || !body.trim()) { onError('Enter a subject and email body.'); return; }
    if (startAt && new Date(startAt).getTime() <= Date.now()) { onError('Choose a send time in the future.'); setShowSchedule(true); return; }
    const delaySeconds = Number(delay);
    if (!Number.isInteger(delaySeconds) || delaySeconds < 0) { onError('Delay must be a whole number of seconds, zero or greater.'); return; }
    const limit = Number(hourlyLimit);
    if (!Number.isInteger(limit) || limit < 1) { onError('Hourly limit must be a whole number greater than zero.'); return; }
    setBusy(true);
    try {
      const attachments = await Promise.all(files.map(file => new Promise<{ fileName: string; contentType: string; contentBase64: string }>((resolve, reject) => {
        const reader = new FileReader(); reader.onerror = () => reject(new Error(`Could not read ${file.name}.`)); reader.onload = () => resolve({ fileName: file.name, contentType: file.type || 'application/octet-stream', contentBase64: String(reader.result).split(',')[1] ?? '' }); reader.readAsDataURL(file);
      })));
      const result = await api<{ scheduled: number }>('/api/emails/schedule', { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify({ recipients: all, from: from.trim(), subject: subject.trim(), body: body.trim(), bodyHtml: bodyHtml.trim() ? bodyHtml : undefined, startAt: new Date(startAt || Date.now()).toISOString(), delaySeconds, hourlyLimit: limit, attachments }) });
      onScheduled(result.scheduled);
    } catch (error) { onError(error instanceof Error ? error.message : 'Could not schedule your email.'); }
    finally { setBusy(false); }
  }
  function localDateTime(date: Date) { return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  function tomorrowAt(time = '09:00') { const date = new Date(); date.setDate(date.getDate() + 1); const [hour, minute] = time.split(':').map(Number); date.setHours(hour, minute, 0, 0); return localDateTime(date); }
  const minDate = localDateTime(new Date());
  function confirmSchedule() {
    if (!startAt) { onError('Choose a date and time to schedule this email.'); return; }
    if (new Date(startAt).getTime() <= Date.now()) { onError('Choose a send time in the future.'); return; }
    onError(''); setShowSchedule(false);
  }
  function chooseScheduleTime(time?: string) { setStartAt(tomorrowAt(time)); onError(''); }
  return <form className="compose-view" onSubmit={schedule}>
    <header className="compose-header"><button type="button" className="icon-button" onClick={onBack}><ArrowLeft size={19} /></button><h1>Compose New Email</h1><div className="compose-actions"><label className="icon-button" title="Attach a file"><Paperclip size={18} /><input className="hidden-file" type="file" multiple onChange={chooseAttachment} /></label><button type="button" className="icon-button" title="Send later" onClick={() => { setShowSchedule(!showSchedule); onError(''); }}><Clock3 size={18} /></button><button type="submit" className="outline-send" disabled={busy}>{busy ? <LoaderCircle className="spin" size={15} /> : startAt ? 'Send Later' : 'Send'}</button></div></header>
    {error && <div className="compose-error" role="alert"><AlertCircle size={16} /><span>{error}</span><button type="button" aria-label="Dismiss error" onClick={() => onError('')}><X size={14} /></button></div>}
    <div className="compose-content">
      <div className="compose-line"><span>From</span><input className="from-input" type="email" required value={from} onChange={event => { setFrom(event.target.value); onError(''); }} list="sender-options" aria-label="Sender email" /><datalist id="sender-options"><option value={user.email} /></datalist></div>
      <div className="compose-line recipient-line"><span>To</span><div className="recipient-box">{recipients.slice(0, 3).map(address => <span className="recipient-chip" key={address}>{address}<button type="button" onClick={() => setRecipients(current => current.filter(item => item !== address))}><X size={11} /></button></span>)}{recipients.length > 3 && <span className="recipient-chip more-chip">+{recipients.length - 3}</span>}<input value={recipientText} onChange={event => setRecipientText(event.target.value)} onKeyDown={onRecipientKey} onBlur={() => recipientText && addAddresses(recipientText)} placeholder={recipients.length ? '' : 'recipient@example.com'} /><button type="button" className="upload-link" onClick={() => fileRef.current?.click()}><Upload size={14} />Upload List</button><input ref={fileRef} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden-file" onChange={parseLeadFile} /></div></div>
      <div className="compose-line"><span>Subject</span><input className="subject-input" required value={subject} onChange={event => { setSubject(event.target.value); onError(''); }} placeholder="Subject" /></div>
      <div className="settings-row"><label>Delay between 2 emails<input type="number" min="0" step="1" required value={delay} onChange={event => { setDelay(event.target.value); onError(''); }} aria-label="Delay in seconds" /></label><label>Hourly Limit<input type="number" min="1" step="1" required value={hourlyLimit} onChange={event => { setHourlyLimit(event.target.value); onError(''); }} aria-label="Emails per hour" /></label><span className="lead-count">{recipientsCount || 'No'} recipient{recipientsCount === 1 ? '' : 's'}</span></div>
      <div className="editor">{!body && <div className="editor-placeholder">Type Your Reply...</div>}<div className="editor-toolbar">
        <button type="button" title="Undo" aria-label="Undo" onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('undo')}><ArrowLeft size={15} /></button>
        <button type="button" title="Redo" aria-label="Redo" onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('redo')}><ArrowLeft className="redo-icon" size={15} /></button>
        <span className="tool-divider"/><button type="button" title="Clear formatting" aria-label="Clear formatting" onMouseDown={event => event.preventDefault()} onClick={clearEditorFormatting}><span>Tt</span></button>
        <span className="tool-divider"/><button type="button" className={activeFormats.bold ? 'active' : ''} title="Bold" aria-label="Bold" aria-pressed={activeFormats.bold} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('bold')}><Bold size={15} /></button>
        <button type="button" className={activeFormats.italic ? 'active' : ''} title="Italic" aria-label="Italic" aria-pressed={activeFormats.italic} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('italic')}><Italic size={15} /></button>
        <button type="button" className={activeFormats.underline ? 'active' : ''} title="Underline" aria-label="Underline" aria-pressed={activeFormats.underline} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('underline')}><Underline size={15} /></button>
        <span className="tool-divider"/><button type="button" className={activeFormats.unorderedList ? 'active' : ''} title="Bulleted list" aria-label="Bulleted list" aria-pressed={activeFormats.unorderedList} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('insertUnorderedList')}><List size={15} /></button>
        <button type="button" className={activeFormats.orderedList ? 'active' : ''} title="Numbered list" aria-label="Numbered list" aria-pressed={activeFormats.orderedList} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('insertOrderedList')}><ListOrdered size={15} /></button>
        <button type="button" className={activeFormats.quote ? 'active' : ''} title="Quote" aria-label="Quote" aria-pressed={activeFormats.quote} onMouseDown={event => event.preventDefault()} onClick={() => formatEditor('formatBlock')}>❞</button>
      </div><div ref={editorRef} className="editor-body" contentEditable role="textbox" aria-multiline="true" aria-label="Email body" onInput={() => { syncEditor(); refreshFormatting(); }} onFocus={refreshFormatting} onKeyUp={refreshFormatting} onMouseUp={refreshFormatting} onBlur={syncEditor} /></div>
      {notice && <div className="upload-notice"><Check size={14} />{notice}<button type="button" onClick={() => setNotice('')}><X size={14} /></button></div>}
      {files.length > 0 && <div className="attachment-list">{files.map((file, index) => <div className="attachment-item" key={`${file.name}-${index}`}>{file.type.startsWith('image/') ? <img src={imagePreviews.get(file)} alt="" /> : <Paperclip size={15} />}<span>{file.name}<small>{(file.size / 1024 / 1024).toFixed(1)} MB</small></span><button type="button" onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))}><X size={14} /></button></div>)}</div>}
      {showSchedule && <div className="schedule-popover"><b>Send Later</b><label className="schedule-date">Pick date &amp; time<input type="datetime-local" min={minDate} value={startAt} onChange={event => { setStartAt(event.target.value); onError(''); }} /></label><div className="schedule-quick"><button type="button" onClick={() => chooseScheduleTime()}>Tomorrow</button>{['10:00', '11:00', '15:00'].map(time => <button type="button" key={time} onClick={() => chooseScheduleTime(time)}>Tomorrow, {time}</button>)}</div><div className="schedule-footer"><button type="button" onClick={() => { setShowSchedule(false); setStartAt(''); onError(''); }}>Cancel</button><button type="button" className="outline-send" onClick={confirmSchedule}>Done</button></div></div>}
    </div>
  </form>;
}

function EmailDetail({ user, email, onBack, onStarred, onAction }: { user: User; email: EmailRow; onBack: () => void; onStarred: (email: EmailRow) => void; onAction: (message: string, destination?: 'scheduled' | 'sent' | 'archived' | 'trash') => void }) {
  const [detail, setDetail] = useState(email);
  const [attachments, setAttachments] = useState<EmailAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setDetail(email); setAttachments([]); setLoading(true); setLoadError('');
    void api<{ email: EmailRow; attachments: EmailAttachment[] }>(`/api/emails/${email.id}`)
      .then(result => { if (current) { setDetail(result.email); setAttachments(result.attachments); } })
      .catch(error => { if (current) setLoadError(error instanceof Error ? error.message : 'Could not load this email.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [email.id, retry]);
  const isPreviewableImage = (contentType: string) => ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'].includes(contentType.toLowerCase());
  async function updateEmailAction(action: 'star' | 'archive' | 'trash' | 'restore') {
    if (actionBusy) return;
    if (action === 'trash' && !window.confirm('Move this email to Trash? Scheduled emails will not be sent.')) return;
    setActionBusy(true); setActionError('');
    try {
      if (action === 'star') {
        const result = await api<{ email: EmailRow }>(`/api/emails/${detail.id}`, { method: 'PATCH', body: JSON.stringify({ starred: !detail.isStarred }) });
        setDetail(result.email);
        onStarred(result.email);
        return;
      }
      if (action === 'archive') {
        const archived = !detail.archivedAt;
        const result = await api<{ email: EmailRow }>(`/api/emails/${detail.id}`, { method: 'PATCH', body: JSON.stringify({ archived }) });
        setDetail(result.email);
        onAction(archived ? 'Email archived.' : 'Email moved back to your inbox.', archived ? 'archived' : detail.status === 'scheduled' || detail.status === 'sending' ? 'scheduled' : 'sent');
        return;
      }
      if (action === 'trash') {
        await api(`/api/emails/${detail.id}/trash`, { method: 'POST' });
        onAction('Email moved to Trash.', 'trash');
        return;
      }
      await api(`/api/emails/${detail.id}/restore`, { method: 'POST' });
      onAction('Email restored.', detail.archivedAt ? 'archived' : detail.status === 'scheduled' || detail.status === 'sending' ? 'scheduled' : 'sent');
    } catch (error) { setActionError(error instanceof Error ? error.message : 'Could not update this email.'); }
    finally { setActionBusy(false); }
  }
  return <section className="detail-view">
    <header className="detail-header"><button type="button" className="icon-button" aria-label="Back to emails" onClick={onBack}><ArrowLeft size={19} /></button><h1 title={detail.subject}>{detail.subject}</h1><div className="detail-tools">
      <button type="button" className={`detail-action ${detail.isStarred ? 'selected' : ''}`} aria-label={detail.isStarred ? 'Unstar email' : 'Star email'} aria-pressed={detail.isStarred} title={detail.isStarred ? 'Unstar' : 'Star'} disabled={actionBusy || Boolean(detail.deletedAt)} onClick={() => void updateEmailAction('star')}><Star size={14} fill={detail.isStarred ? 'currentColor' : 'none'} /></button>
      {detail.deletedAt ? <button type="button" className="detail-action" aria-label="Restore email" title="Restore from Trash" disabled={actionBusy || detail.status === 'sending'} onClick={() => void updateEmailAction('restore')}><RotateCcw size={16} /></button> : <>
        <button type="button" className={`detail-action ${detail.archivedAt ? 'selected' : ''}`} aria-label={detail.archivedAt ? 'Unarchive email' : 'Archive email'} title={detail.archivedAt ? 'Unarchive' : 'Archive'} disabled={actionBusy} onClick={() => void updateEmailAction('archive')}><Archive size={14} /></button>
        <button type="button" className="detail-action danger" aria-label="Move email to Trash" title="Move to Trash" disabled={actionBusy || detail.status === 'sending'} onClick={() => void updateEmailAction('trash')}><Trash2 size={14} /></button>
      </>}
      <span className="detail-divider" aria-hidden="true" />{user.avatar ? <img className="detail-user-avatar" src={user.avatar} alt={user.name} /> : <span className="detail-user-avatar avatar-fallback" title={user.name}>{user.name.slice(0, 1).toUpperCase()}</span>}
    </div></header>
    {actionError && <div className="detail-load-error" role="alert"><AlertCircle size={16} /><span>{actionError}</span><button type="button" onClick={() => setActionError('')}>Dismiss</button></div>}
    {loadError && <div className="detail-load-error" role="alert"><AlertCircle size={16} /><span>{loadError}</span><button type="button" onClick={() => setRetry(value => value + 1)}>Retry</button></div>}
    <article className="message-card"><div className="sender-avatar">{detail.from[0]?.toUpperCase()}</div><div className="message-main">
      <div className="sender-line"><b>{detail.from.split('@')[0]}</b><span>&lt;{detail.from}&gt;</span><time>{detail.sentAt || detail.failedAt ? dateTime(detail.sentAt ?? detail.failedAt!) : dateTime(detail.scheduledAt)}</time></div>
      <div className="to-line">to <span className="message-recipient">{detail.to}</span><span className={`status-text ${detail.status}`}>{detail.status}</span></div>{detail.bodyHtml ? <div className="message-body formatted-body" dangerouslySetInnerHTML={{ __html: detail.bodyHtml }} /> : <div className="message-body">{detail.body}</div>}
      {detail.error && <div className="failed-message"><AlertCircle size={15} />{detail.error}</div>}
      {loading && <div className="detail-attachment-state"><LoaderCircle className="spin" size={15} />Loading email details…</div>}
      {!loading && !loadError && attachments.length > 0 && <div className="detail-attachments">{attachments.map(file => {
        const size = Math.floor(file.contentBase64.length * 3 / 4);
        return <a className="detail-attachment" key={file.fileName} href={`data:${file.contentType};base64,${file.contentBase64}`} download={file.fileName}>
          {isPreviewableImage(file.contentType) ? <img src={`data:${file.contentType};base64,${file.contentBase64}`} alt={file.fileName} /> : <Paperclip size={20} />}
          <span>{file.fileName}<small>{size >= 1048576 ? `${(size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`}</small></span>
        </a>;
      })}</div>}
    </div></article>
  </section>;
}

export default App;
