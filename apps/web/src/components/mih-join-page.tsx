import { useEffect, useRef, useState } from "react";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, type Me } from "@ember/protocol";
import { AUTH_FORM, AuthCard, AuthPage, Problem, type SignedOutWorkspace } from "@/components/auth-page";
import { FIELD_INPUT, Field, PasswordToggle, SubmitButton } from "@/components/field";
import { SignInPage } from "@/components/sign-in-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, fetchMe, joinMih } from "@/lib/api";

const CRM = "https://app.makeithappenstrategies.net";
const CHAT = "https://ember2.chat-iq.workers.dev";
const sender = (): Window | null => window.parent !== window ? window.parent : window.opener;
type Profile = { name: string; emailAddress: string };

export function isMihJoin() {
  return location.origin === CHAT && new URLSearchParams(location.search).get("mih") === "join" && !!sender();
}

// A fresh reply port ties each short-lived ticket to this exact request, including in a second tab.
function requestTicket(peer: Window) {
  return new Promise<string>((resolve, reject) => {
    const channel = new MessageChannel();
    const fail = () => reject(new Error("Reopen Chat-IQ from your CRM checklist and try again."));
    const timeout = setTimeout(() => {
      channel.port1.close();
      fail();
    }, 12000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      channel.port1.close();
      if (typeof data?.ticket === "string") resolve(data.ticket);
      else fail();
    };
    peer.postMessage({ type: "mih:request" }, CRM, [channel.port2]);
  });
}

/** The CRM supplies a display preview. Only the server-to-server redemption supplies account details. */
export function MihJoinPage({ workspace, onJoined }: { workspace: SignedOutWorkspace; onJoined: (me: Me) => void }) {
  const [profile, setProfile] = useState<Profile>();
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [existing, setExisting] = useState(false);
  const [problem, setProblem] = useState("");
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const peer = sender();
    if (!peer) return;
    const timer = setTimeout(() => setProblem("Return to your CRM checklist and reopen Chat-IQ."), 10000);
    function receive({ origin, source, data }: MessageEvent) {
      if (source !== peer || origin !== CRM || data?.type !== "mih:profile") return;
      if (typeof data.name !== "string" || typeof data.emailAddress !== "string") return;
      clearTimeout(timer);
      setProfile({ name: data.name, emailAddress: data.emailAddress });
      setProblem("");
    }
    window.addEventListener("message", receive);
    peer.postMessage({ type: "mih:ready" }, CRM);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, []);

  if (existing) return <SignInPage workspace={workspace} initialEmail={profile?.emailAddress} onSignedIn={onJoined} />;

  async function join() {
    const peer = sender();
    if (!peer || !profile || busy || !password.current) return;
    setBusy(true);
    setProblem("");
    try {
      const ticket = await requestTicket(peer);
      if (!password.current) return;
      const user = await joinMih(ticket, password.current.value);
      password.current.value = "";
      // A browser may have blocked the frame's session cookie even after a successful signup.
      const session = await fetchMe().catch(() => null);
      if (session?.id === user.id) onJoined(session);
      else setProblem("Account created. Open Chat-IQ in a new tab from the CRM and sign in.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        if (error.redirect === "/") location.replace("/");
        else setExisting(true);
      } else setProblem(error instanceof Error ? error.message : "Couldn’t join. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthPage workspace={workspace}>
      {problem && <Problem>{problem}</Problem>}
      <AuthCard className="mt-4 mb-2 p-5 max-md:my-2 max-md:py-4">
        <h1 className="text-xl font-semibold">Join Chat-IQ</h1>
        <div className="mt-2 mb-5 text-sm wrap-anywhere" aria-live="polite">
          {profile ? <><strong>{profile.name}</strong><p className="text-muted-foreground">{profile.emailAddress}</p></> : "Connecting to MIH CRM…"}
        </div>
        <form className={AUTH_FORM} onSubmit={(event) => { event.preventDefault(); void join(); }}>
          <Field id="chat-password" label="Create a Chat-IQ password">
            <div className="relative">
              <Input id="chat-password" type={visible ? "text" : "password"} ref={password} required disabled={!profile || busy}
                className={FIELD_INPUT + " pr-12"} autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH} placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} />
              <PasswordToggle controls="chat-password" visible={visible} onToggle={() => setVisible(!visible)} />
            </div>
          </Field>
          <SubmitButton disabled={!profile || busy}>{busy ? "Joining…" : "Join Chat-IQ"}</SubmitButton>
        </form>
        <Button type="button" variant="link" disabled={busy} className="mt-2 w-full" onClick={() => setExisting(true)}>Already joined? Sign in</Button>
      </AuthCard>
    </AuthPage>
  );
}
