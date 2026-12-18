import { useState } from 'react';
import { Clapperboard, Copy, Download, KeyRound, LifeBuoy, LogIn, ShieldCheck, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api, errorMessage, setCsrf } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { copyText, downloadText } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { ErrorBox } from '@/components/common';

export default function LoginPage() {
  const { status, refresh, setupCodeConfigured } = useApp();
  const [mode, setMode] = useState<'login' | 'recover'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [otp, setOtp] = useState('');
  const [needOtp, setNeedOtp] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  const isSetup = status === 'setup';
  // Anyone can create an account here. Invited collaborators arrive with /invite/<token>, and
  // /signup opens the sign-up form directly (a link to share with new people).
  const inviteToken = /^\/invite\/([A-Za-z0-9_-]{10,100})$/.exec(window.location.pathname)?.[1] ?? '';
  const [register, setRegister] = useState(Boolean(inviteToken) || /^\/signup\/?$/.test(window.location.pathname));
  const [acceptTerms, setAcceptTerms] = useState(false);
  const isRegister = !isSetup && register && mode === 'login' && !needOtp;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isRegister) {
        if (password !== password2) throw new Error('Passwords do not match.');
        if (!acceptTerms) throw new Error('Please accept the terms and privacy policy.');
        const r = await api<{ recoveryCodes: string[]; csrf: string; projectId: string | null }>('/auth/register', { json: { username, password, displayName, token: inviteToken || undefined, acceptTerms: true } });
        setCsrf(r.csrf);
        window.history.replaceState(null, '', r.projectId ? `/projects/${r.projectId}` : '/');
        setCodes(r.recoveryCodes);
      } else if (isSetup) {
        if (password !== password2) throw new Error('Passwords do not match.');
        const r = await api<{ recoveryCodes: string[]; csrf: string }>('/auth/setup', { json: { username, password, displayName, setupCode } });
        setCsrf(r.csrf);
        setCodes(r.recoveryCodes);
      } else if (mode === 'recover') {
        if (password !== password2) throw new Error('Passwords do not match.');
        const r = await api<{ message: string }>('/auth/recover', { json: { username, recoveryCode, newPassword: password } });
        toast.success(r.message);
        setMode('login');
        setPassword('');
        setPassword2('');
      } else {
        const r = await api<{ needOtp?: boolean; csrf?: string }>('/auth/login', { json: { username, password, otp: needOtp ? otp : undefined } });
        if (r.needOtp) {
          setNeedOtp(true);
          return;
        }
        await refresh();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    return (
      <Centered>
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-lg font-semibold"><ShieldCheck className="h-5 w-5 text-emerald-500" /> Save your recovery codes</div>
          <p className="text-sm text-muted-foreground">
            If you forget your password, each code can be used once to reset it. They are shown only now. Store them somewhere safe (a password manager or printed copy).
          </p>
          <div className="grid grid-cols-2 gap-2 rounded-xl border bg-muted/50 p-4 font-mono text-sm">
            {codes.map((c) => <div key={c}>{c}</div>)}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => copyText(codes.join('\n'))}><Copy /> Copy</Button>
            <Button variant="outline" onClick={() => downloadText('ai-film-studio-recovery-codes.txt', codes.join('\n'), 'text/plain')}><Download /> Download</Button>
          </div>
          <Button className="w-full" onClick={() => refresh()}>I saved them, open the studio</Button>
        </div>
      </Centered>
    );
  }

  return (
    <Centered>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-xl font-semibold">{isRegister ? (inviteToken ? 'Join the production' : 'Create your account') : isSetup ? 'Create the studio administrator' : mode === 'recover' ? 'Reset password' : needOtp ? 'Two-step verification' : 'Welcome back'}</h2>
          <p className="text-sm text-muted-foreground">
            {isRegister
              ? inviteToken
                ? 'You were invited to collaborate. Create your account to join (or sign in if you already have one).'
                : 'Sign up free to write, cast, direct and render your own films.'
              : isSetup
              ? 'This one-time setup creates the first account, which is the administrator. Everyone else can sign up from the sign-in page.'
              : mode === 'recover'
                ? 'Use one of your recovery codes to set a new password.'
                : needOtp
                  ? 'Enter the 6-digit code from your authenticator app.'
                  : 'Sign in to the studio.'}
          </p>
        </div>
        {isSetup && !setupCodeConfigured && (
          <ErrorBox error="The SETUP_CODE secret is not set in Cloudflare yet. Add it in your Pages project settings (Variables and Secrets), redeploy, then come back." />
        )}
        {!needOtp && (
          <>
            {(isSetup || isRegister) && (
              <Field label="Your name">
                <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={80} autoComplete="name" />
              </Field>
            )}
            <Field label="Username" hint={isSetup || isRegister ? '3-40 characters: letters, numbers, . _ - @' : undefined}>
              <Input value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="username" autoCapitalize="none" />
            </Field>
            {mode === 'recover' && (
              <Field label="Recovery code">
                <Input value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} required placeholder="XXXXX-XXXXX" className="font-mono" />
              </Field>
            )}
            <Field label={mode === 'recover' ? 'New password' : 'Password'} hint={isSetup || isRegister || mode === 'recover' ? 'At least 10 characters, with letters and numbers.' : undefined}>
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete={isSetup || isRegister || mode === 'recover' ? 'new-password' : 'current-password'} />
            </Field>
            {(isSetup || isRegister || mode === 'recover') && (
              <Field label="Confirm password">
                <Input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} required autoComplete="new-password" />
              </Field>
            )}
            {isSetup && (
              <Field label="Setup code" hint="The SETUP_CODE secret you set in Cloudflare. It stops anyone else from claiming your workspace.">
                <Input type="password" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} required />
              </Field>
            )}
          </>
        )}
        {isRegister && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} className="mt-1" />
            <span>I accept the <a href="/api/terms" target="_blank" rel="noopener noreferrer" className="text-primary underline">terms of use and privacy policy</a>. I keep ownership of what I create.</span>
          </label>
        )}
        {needOtp && (
          <Field label="Verification code">
            <Input value={otp} onChange={(e) => setOtp(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={8} autoFocus className="text-center font-mono text-lg tracking-[0.4em]" />
          </Field>
        )}
        <ErrorBox error={error} />
        <Button type="submit" className="w-full" size="lg" loading={busy}>
          {isRegister ? <><Sparkles /> {inviteToken ? 'Create account and join' : 'Create account'}</> : isSetup ? <><Sparkles /> Create administrator</> : mode === 'recover' ? <><KeyRound /> Reset password</> : <><LogIn /> Sign in</>}
        </Button>
        {!isSetup && mode === 'login' && !needOtp && (
          <button type="button" className="w-full text-sm text-primary underline" onClick={() => { setRegister(!register); setError(null); }}>
            {register ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </button>
        )}
        {!isSetup && !isRegister && (
          <button
            type="button"
            className="flex w-full items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
            onClick={() => {
              setMode(mode === 'login' ? 'recover' : 'login');
              setNeedOtp(false);
              setError(null);
            }}
          >
            <LifeBuoy className="h-4 w-4" /> {mode === 'login' ? 'Forgot password? Use a recovery code' : 'Back to sign in'}
          </button>
        )}
      </form>
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md animate-fade-up">
        <div className="mb-6 text-center">
          <div className="gradient-bg mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl shadow-xl shadow-primary/30">
            <Clapperboard className="h-7 w-7 text-white" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">AI FILM STUDIO</h1>
          <p className="mt-1 text-sm text-muted-foreground">Write, cast, direct, render and export films with AI departments, free.</p>
        </div>
        <div className="glass rounded-2xl p-6 shadow-2xl">{children}</div>
        <p className="mt-4 text-center text-xs text-muted-foreground">Private projects · Secure sessions · You own what you create</p>
      </div>
    </div>
  );
}
