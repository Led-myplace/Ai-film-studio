// Terms and rights, consent records (privacy, AI disclosure, voice cloning, likeness, community),
// reports and copyright complaints, appeals.
import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { fmtDate } from '@/lib/utils';
import { PageHeader } from '@/components/common';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Loadable, Section, Status, act, useLoad } from '@/components/film';

interface Terms { version: string; ownership: string[]; aiDisclosure: string; consentKinds: Record<string, string>; privacy: { controller: string; data: string[]; rights: string }; retention: { data: string; period: string }[]; grievance: string; community: string[] }

export default function LegalPage() {
  const terms = useLoad<Terms>('/legal/terms');
  return (
    <div>
      <PageHeader title="Consents & legal" description="Your rights, the consents you have given, reports and appeals." icon="FileText" />
      <Tabs defaultValue="consents">
        <TabsList><TabsTrigger value="consents">Consents</TabsTrigger><TabsTrigger value="terms">Terms & rights</TabsTrigger><TabsTrigger value="report">Report content</TabsTrigger><TabsTrigger value="appeals">Appeals</TabsTrigger></TabsList>
        <TabsContent value="consents"><Consents terms={terms.data} /></TabsContent>
        <TabsContent value="terms"><Loadable state={terms}>{(t) => <TermsView t={t} />}</Loadable></TabsContent>
        <TabsContent value="report"><Report /></TabsContent>
        <TabsContent value="appeals"><Appeals /></TabsContent>
      </Tabs>
    </div>
  );
}

function TermsView({ t }: { t: Terms }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title={`Ownership and rights (version ${t.version})`}><ul className="list-disc space-y-2 pl-5 text-sm">{t.ownership.map((x) => <li key={x}>{x}</li>)}</ul><p className="mt-3 text-sm"><b>AI disclosure:</b> {t.aiDisclosure}</p></Section>
      <Section title="Privacy"><p className="text-sm">{t.privacy.controller}</p><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{t.privacy.data.map((x) => <li key={x}>{x}</li>)}</ul><p className="mt-2 text-sm">{t.privacy.rights}</p></Section>
      <Section title="Data retention"><table className="w-full text-sm"><tbody className="divide-y">{t.retention.map((r) => <tr key={r.data}><td className="py-1.5 pr-3 font-medium">{r.data}</td><td>{r.period}</td></tr>)}</tbody></table></Section>
      <Section title="Community guidelines and grievances"><ul className="list-disc space-y-1 pl-5 text-sm">{t.community.map((x) => <li key={x}>{x}</li>)}</ul><p className="mt-2 text-sm">{t.grievance}</p></Section>
    </div>
  );
}

function Consents({ terms }: { terms: Terms | null }) {
  const state = useLoad<{ consents: { id: string; kind: string; subject: string; statement: string; doc_version: string; granted_at: number; revoked_at: number | null }[] }>('/legal/consents');
  const [kind, setKind] = useState('voice_clone');
  const [subject, setSubject] = useState('');
  const [agree, setAgree] = useState(false);
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_400px]">
      <Section title="Your consent records" description="Withdrawing a consent takes effect immediately.">
        <Loadable state={state}>
          {(d) => (
            <ul className="divide-y text-sm">
              {d.consents.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                  <b className="capitalize">{c.kind.replace('_', ' ')}</b>{c.subject && <span>for {c.subject}</span>}<span className="text-xs text-muted-foreground">{fmtDate(c.granted_at)} · v{c.doc_version}</span>
                  {c.revoked_at ? <Status value="rejected" className="ml-auto" /> : <Button size="sm" variant="ghost" className="ml-auto" onClick={async () => { const r = await act(() => api<{ note: string }>(`/legal/consents/${c.id}`, { method: 'DELETE' })); if (r) toast.info(r.note); state.reload(); }}>Withdraw</Button>}
                </li>
              ))}
            </ul>
          )}
        </Loadable>
      </Section>
      <Section title="Record a consent">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await act(() => api('/legal/consents', { json: { kind, subject, agree: true } }), 'Consent recorded'); setAgree(false); setSubject(''); state.reload(); }}>
          <Field label="Type"><Select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.keys(terms?.consentKinds ?? { voice_clone: '', likeness: '', ai_disclosure: '', community: '', privacy: '' }).map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</Select></Field>
          {(kind === 'voice_clone' || kind === 'likeness') && <Field label="Whose voice / likeness" hint="The real person this consent covers."><Input value={subject} onChange={(e) => setSubject(e.target.value)} required maxLength={120} /></Field>}
          <p className="rounded-lg bg-muted/50 p-3 text-sm">{terms?.consentKinds[kind]}</p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} required /> I confirm the statement above.</label>
          <Button type="submit" disabled={!agree}>Record consent</Button>
        </form>
      </Section>
    </div>
  );
}

function Report() {
  const [f, setF] = useState({ kind: 'inappropriate', targetKind: 'project', targetId: '', reason: '', details: '', claimantContact: '', goodFaith: false });
  return (
    <Section title="Report content or a copyright complaint" description="Reports go to the moderators. Copyright complaints need your contact details and a good-faith statement.">
      <form className="grid max-w-2xl gap-3" onSubmit={async (e) => { e.preventDefault(); const r = await act(() => api<{ message: string }>('/legal/reports', { json: f })); if (r) { toast.success(r.message); setF({ ...f, reason: '', details: '', targetId: '' }); } }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="inappropriate">Inappropriate content</option><option value="copyright">Copyright</option><option value="privacy">Privacy / likeness</option><option value="other">Other</option></Select></Field>
          <Field label="What"><Select value={f.targetKind} onChange={(e) => setF({ ...f, targetKind: e.target.value })}><option value="project">Production</option><option value="public_comment">Comment</option><option value="user">Creator</option><option value="playlist">Playlist</option></Select></Field>
        </div>
        <Field label="Link or ID" hint="Paste the production's address or ID"><Input value={f.targetId} onChange={(e) => setF({ ...f, targetId: (e.target.value.match(/(prj|pcm|usr|pl)_[a-f0-9]+/)?.[0] ?? e.target.value).slice(0, 60) })} required /></Field>
        <Field label="Reason"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} required minLength={3} maxLength={200} /></Field>
        <Field label="Details"><Textarea rows={4} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} maxLength={5000} /></Field>
        {f.kind === 'copyright' && <>
          <Field label="Your contact details"><Input value={f.claimantContact} onChange={(e) => setF({ ...f, claimantContact: e.target.value })} required maxLength={300} /></Field>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={f.goodFaith} onChange={(e) => setF({ ...f, goodFaith: e.target.checked })} /> I believe in good faith that this use is not authorised by the rights holder, and the information is accurate.</label>
        </>}
        <Button type="submit" className="w-fit">Send report</Button>
      </form>
    </Section>
  );
}

function Appeals() {
  const state = useLoad<{ appeals: { id: string; subject_kind: string; status: string; statement: string; decision_note: string; created_at: number }[]; accountActions: { action: string; reason: string; created_at: number }[] }>('/legal/appeals');
  const [f, setF] = useState({ subjectKind: 'account', subjectId: '', statement: '' });
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Section title="Moderation decisions and appeals">
        <Loadable state={state}>
          {(d) => (
            <div className="space-y-3 text-sm">
              {d.accountActions.map((a, i) => <p key={i}><Status value={a.action} /> {a.reason} <span className="text-xs text-muted-foreground">{fmtDate(a.created_at)}</span></p>)}
              <ul className="divide-y">{d.appeals.map((a) => <li key={a.id} className="py-2"><Status value={a.status} /> {a.subject_kind}: {a.statement.slice(0, 160)}{a.decision_note && <p className="text-xs">Decision: {a.decision_note}</p>}</li>)}</ul>
              {!d.appeals.length && !d.accountActions.length && <p className="text-muted-foreground">Nothing here.</p>}
            </div>
          )}
        </Loadable>
      </Section>
      <Section title="File an appeal">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await act(() => api('/legal/appeals', { json: f }), 'Appeal filed'); setF({ ...f, statement: '' }); state.reload(); }}>
          <Field label="About"><Select value={f.subjectKind} onChange={(e) => setF({ ...f, subjectKind: e.target.value })}><option value="account">My account</option><option value="project">A production</option><option value="public_comment">A comment</option></Select></Field>
          <Field label="ID" hint="Your username, or the production / comment ID"><Input value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })} required maxLength={60} /></Field>
          <Field label="Why the decision should change"><Textarea rows={5} value={f.statement} onChange={(e) => setF({ ...f, statement: e.target.value })} required minLength={10} maxLength={5000} /></Field>
          <Button type="submit">Submit appeal</Button>
        </form>
      </Section>
    </div>
  );
}
