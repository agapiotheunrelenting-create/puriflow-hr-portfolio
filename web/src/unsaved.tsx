// Asking before unsaved changes are lost: links and menu items inside the app, the back button,
// reloading and closing the tab. Pages call useUnsavedChanges(dirty) and render the dialog it returns.
import { useCallback, useEffect, useRef } from "react";
import { useBlocker } from "react-router-dom";
import { Modal } from "./ui";

export function useUnsavedChanges(dirty: boolean, what = "your changes") {
  // a save that navigates straight away (e.g. a new record opening its own page) must not be asked about
  const released = useRef(false);
  const blocker = useBlocker(useCallback(({ currentLocation, nextLocation }) => dirty && !released.current && currentLocation.pathname !== nextLocation.pathname, [dirty]));

  useEffect(() => {
    if (!dirty) {
      released.current = false;
      return;
    }
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const dialog =
    blocker.state === "blocked" ? (
      <Modal
        title="Leave without saving?"
        onClose={() => blocker.reset()}
        footer={
          <>
            <button className="btn btn-danger" onClick={() => blocker.proceed()}>
              Leave without saving
            </button>
            <button className="btn btn-primary" onClick={() => blocker.reset()}>
              Stay on this page
            </button>
          </>
        }
      >
        <p className="muted" style={{ margin: 0 }}>
          You haven't saved {what}. If you leave now, they are lost.
        </p>
      </Modal>
    ) : null;

  /** Call just before navigating away on purpose after a save. */
  const release = useCallback(() => {
    released.current = true;
  }, []);

  return { dialog, release };
}
