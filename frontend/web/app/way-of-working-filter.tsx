import { useEffect, useRef, useState } from "react";
import { WORK_MODES, type WorkMode, workModeLabels } from "./job-search-state";

/** A filter that takes several choices: a list that opens under its field. Search applies it. */
export function WayOfWorkingFilter({
  chosen,
  onChange,
  disabled,
}: {
  chosen: readonly WorkMode[];
  onChange: (chosen: readonly WorkMode[]) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      // On a phone the choices push the page down, and closing them would move the button being pressed.
      const choices = details.current?.querySelector("fieldset");
      if (!choices || getComputedStyle(choices).position !== "absolute") return;
      if (event.target instanceof Node && !details.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      details.current?.querySelector("summary")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const words = WORK_MODES.filter((mode) => chosen.includes(mode)).map(
    (mode) => workModeLabels[mode],
  );
  return (
    <details
      ref={details}
      className="job-filter-modes"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>Way of working</span>
        <strong>{words.length > 0 ? words.join(", ") : "Any"}</strong>
      </summary>
      <fieldset disabled={disabled}>
        <legend className="visually-hidden">Way of working</legend>
        {WORK_MODES.map((mode) => (
          <label key={mode}>
            <input
              type="checkbox"
              checked={chosen.includes(mode)}
              onChange={(event) =>
                onChange(
                  WORK_MODES.filter((other) =>
                    other === mode ? event.target.checked : chosen.includes(other),
                  ),
                )
              }
            />
            {workModeLabels[mode]}
          </label>
        ))}
        {chosen.length > 0 ? <small>Jobs that do not say are left out.</small> : null}
      </fieldset>
    </details>
  );
}
