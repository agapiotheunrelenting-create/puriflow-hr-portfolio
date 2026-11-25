// "Install Puriflow HR": the browser's own install prompt where there is one (Chrome, Edge, Android), one line on what
// to tap where there isn't (iPhone, iPad). Hidden once running as the installed app.
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { installHint, installState, onInstallChange, promptInstall } from "@shared/web/install";

export function InstallApp({ center = false }: { center?: boolean }) {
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
    <div className="stack" style={{ gap: 6, alignItems: center ? "center" : "flex-start" }} data-testid="install-app">
      <button type="button" className="btn btn-sm" onClick={go} aria-expanded={st.canPrompt ? undefined : steps}>
        <Download size={15} /> Install Puriflow HR
      </button>
      {steps && (
        <span className="dim" style={{ fontSize: 12.5 }}>
          {installHint(st.ios)}
        </span>
      )}
    </div>
  );
}
