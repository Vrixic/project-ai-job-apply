"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PROFILE_TABS, type TabId } from "./tabs";

/** Saves one form: true, or why it was not saved. The form keeps what was typed either way. */
export type Save = () => Promise<true | string>;

interface Unsaved {
  tab: TabId;
  save: Save;
}

interface UnsavedContext {
  add(id: string, entry: Unsaved): void;
  remove(id: string): void;
  /** Runs `go` at once, or asks first when it would lose what was typed in the form `id`. */
  ask(id: string, go: () => void): void;
}

const Context = createContext<UnsavedContext | null>(null);
const SAVED_SHOWN_MILLISECONDS = 2_500;

/** Tells the page that a form holds changes that are not saved yet, and how to save them. */
export function useUnsaved(id: string, tab: TabId, dirty: boolean, save: Save): void {
  const context = useContext(Context);
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    if (!context || !dirty) return;
    context.add(id, { tab, save: () => latest.current() });
    return () => context.remove(id);
  }, [context, id, tab, dirty]);
}

/** The same for a form that is passed in as an element and so cannot call the hook itself. */
export function UnsavedForm(props: { id: string; tab: TabId; dirty: boolean; save: Save }) {
  useUnsaved(props.id, props.tab, props.dirty, props.save);
  return null;
}

const runAtOnce = (_id: string, go: () => void) => go();

/** Asks before an action on the page replaces a form that has unsaved changes. */
export function useAskFirst(): UnsavedContext["ask"] {
  return useContext(Context)?.ask ?? runAtOnce;
}

/**
 * Keeps typed changes from being lost: a bar with Save while anything is unsaved, and a question
 * before a link, Back or closing the page would drop it. Moving between sections keeps every form,
 * so that never asks.
 */
export function UnsavedChanges({
  active,
  onReveal,
  children,
}: {
  active: TabId;
  onReveal: (tab: TabId) => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const [entries, setEntries] = useState<ReadonlyMap<string, Unsaved>>(() => new Map());
  const [asking, setAsking] = useState<{ only?: string; go: () => void }>();
  const [progress, setProgress] = useState<"saving" | "failed" | "saved">();
  const [failure, setFailure] = useState("");
  const dirty = entries.size > 0;
  const current = useRef(entries);
  current.current = entries;
  // While a form is dirty the page sits on a second history entry of its own, so Back can be
  // answered before the page is gone. It stays there once saved, and is then stepped over.
  const extraEntry = useRef(false);
  const leaving = useRef(false);

  const context = useMemo<UnsavedContext>(
    () => ({
      add: (id, entry) => setEntries((before) => new Map(before).set(id, entry)),
      remove: (id) =>
        setEntries((before) => {
          const after = new Map(before);
          after.delete(id);
          return after;
        }),
      ask: (id, go) => (current.current.has(id) ? setAsking({ only: id, go }) : go()),
    }),
    [],
  );

  const save = useCallback(
    async (only?: string): Promise<boolean> => {
      setProgress("saving");
      let failedIn: TabId | undefined;
      let reason = "";
      for (const [id, entry] of current.current) {
        if (only !== undefined && id !== only) continue;
        const result = await entry.save().catch(() => "Try again.");
        if (result === true || failedIn) continue;
        failedIn = entry.tab;
        reason = result;
      }
      setFailure(reason);
      setProgress(failedIn ? "failed" : "saved");
      if (failedIn) onReveal(failedIn);
      return failedIn === undefined;
    },
    [onReveal],
  );

  useEffect(() => {
    if (progress !== "saved") return;
    const timer = window.setTimeout(() => setProgress(undefined), SAVED_SHOWN_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [progress]);

  useEffect(() => {
    if (!dirty) return;
    if (!extraEntry.current) {
      window.history.pushState(window.history.state, "", window.location.href);
      extraEntry.current = true;
    }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!leaving.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  useEffect(() => {
    const onBack = () => {
      if (!extraEntry.current || leaving.current) return;
      if (current.current.size === 0) {
        extraEntry.current = false;
        window.history.back();
        return;
      }
      window.history.pushState(window.history.state, "", window.location.href);
      setAsking({
        go: () => {
          leaving.current = true;
          window.history.go(-2);
        },
      });
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return;
      if ((link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      // Another website is a full page load, which the browser itself asks about.
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname)
        return;
      if (!extraEntry.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const go = () => {
        leaving.current = true;
        router.replace(`${url.pathname}${url.search}${url.hash}`);
      };
      if (current.current.size === 0) go();
      else setAsking({ go });
    };
    window.addEventListener("popstate", onBack);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("popstate", onBack);
      document.removeEventListener("click", onClick, true);
    };
  }, [router]);

  const elsewhere = [...new Set([...entries.values()].map((entry) => entry.tab))]
    .filter((tab) => tab !== active)
    .map((tab) => PROFILE_TABS.find((item) => item.id === tab)?.label);
  const words =
    progress === "saving"
      ? "Saving…"
      : progress === "failed" && dirty
        ? `Not saved. ${failure}`
        : dirty
          ? `Changes not saved${elsewhere.length > 0 ? ` in ${elsewhere.join(" and ")}` : ""}`
          : progress === "saved"
            ? "Changes saved"
            : undefined;

  return (
    <Context.Provider value={context}>
      {children}
      <div className="unsaved-bar" hidden={!words}>
        <output aria-live="polite">{words}</output>
        {(dirty || progress === "saving") && (
          <button type="button" disabled={progress === "saving"} onClick={() => void save()}>
            Save
          </button>
        )}
      </div>
      <LeaveQuestion
        open={asking !== undefined}
        saving={progress === "saving"}
        onStay={() => setAsking(undefined)}
        onDiscard={() => {
          const go = asking?.go;
          setAsking(undefined);
          go?.();
        }}
        onSave={async () => {
          const question = asking;
          const saved = await save(question?.only);
          setAsking(undefined);
          if (saved) question?.go();
        }}
      />
    </Context.Provider>
  );
}

function LeaveQuestion({
  open,
  saving,
  onStay,
  onDiscard,
  onSave,
}: {
  open: boolean;
  saving: boolean;
  onStay: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element || open === element.open) return;
    if (open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    } else if (typeof element.close === "function") element.close();
    else element.removeAttribute("open");
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="screening-dialog"
      aria-labelledby="unsaved-question-heading"
      onClose={() => {
        if (open && !saving) onStay();
      }}
      onCancel={(event) => {
        if (saving) event.preventDefault();
      }}
    >
      <h3 id="unsaved-question-heading">Save your changes?</h3>
      <p>You changed something in your profile and have not saved it.</p>
      <div className="screening-actions">
        <button type="button" disabled={saving} onClick={onSave}>
          {saving ? "Saving…" : "Save and continue"}
        </button>
        <button type="button" className="screening-secondary" disabled={saving} onClick={onDiscard}>
          Continue without saving
        </button>
        <button type="button" className="screening-close" disabled={saving} onClick={onStay}>
          Stay here
        </button>
      </div>
    </dialog>
  );
}
