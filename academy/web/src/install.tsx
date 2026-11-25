// "Install the Academy app": the browser's own install prompt where there is one (Chrome, Edge, Android), one line on
// what to tap where there isn't (iPhone, iPad). Hidden once running as the installed app.
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { installHint, installState, onInstallChange, promptInstall } from "@shared/web/install";

export function InstallApp({ variant = "ghost" }: { variant?: "ghost" | "plain" }) {
  const [st, setSt] = useState(installState);
  const [steps, setSteps] = useState(false);
  useEffect(() => onInstallChange(() => setSt(installState())), []);
  if (st.installed) return null;
  const go = async () => {
    if (st.canPrompt) {
      await promptInstall();
      setSt(installState());
    } else setSteps((v) => !v);
  };
  return (
    <div className="stack" style={{ gap: 8 }} data-testid="install-app">
      <button type="button" className={`btn ${variant === "ghost" ? "ghost " : ""}block`} onClick={go} aria-expanded={st.canPrompt ? undefined : steps}>
        <Download size={19} /> Install the Academy app
      </button>
      {steps && (
        <p className="small dim" style={{ textAlign: "center" }}>
          {installHint(st.ios)}
        </p>
      )}
    </div>
  );
}
