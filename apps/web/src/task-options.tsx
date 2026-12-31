import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

interface DisclosureProps {
  label: string;
  groupLabel: string;
  icon: ReactNode;
  busy: boolean;
  className?: string;
  /** What the open panel contains. close() also returns focus to the button. */
  panel: (close: () => void) => ReactNode;
}

function ActionDisclosure({
  label,
  groupLabel,
  icon,
  busy,
  className = "",
  panel,
}: DisclosureProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      className={`task-options ${className}`}
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <button
        className="options-trigger"
        ref={trigger}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) setOpen((current) => !current);
        }}
      >
        {icon}
      </button>
      {open && (
        <div
          className="options-panel"
          id={id}
          role="group"
          // Lets a click on text or padding keep focus inside the panel, so
          // that it doesn't count as leaving.
          tabIndex={-1}
          aria-label={groupLabel}
        >
          {panel(close)}
        </div>
      )}
    </div>
  );
}

export function TaskOptions({
  name,
  busy,
  actions,
}: {
  name: string;
  busy: boolean;
  actions: { label: string; run: () => void }[];
}) {
  return (
    <ActionDisclosure
      label={`Options for ${name}`}
      groupLabel={`Actions for ${name}`}
      icon={<span aria-hidden="true">⋯</span>}
      busy={busy}
      panel={(close) =>
        actions.map((action) => (
          <button
            className="option-action"
            key={action.label}
            disabled={busy}
            onClick={() => {
              close();
              action.run();
            }}
          >
            {action.label}
          </button>
        ))
      }
    />
  );
}

interface AccountProps {
  name: string;
  busy: boolean;
  /** Resolves to a message if the name couldn't be saved. */
  onRename: (name: string) => Promise<string | undefined>;
  onSignOut: () => void;
}

export function AccountOptions(props: AccountProps) {
  return (
    <ActionDisclosure
      label="Account"
      groupLabel="Signed-in account"
      icon={<span className="account-icon" aria-hidden="true" />}
      busy={props.busy}
      className="account-options"
      panel={(close) => <AccountPanel {...props} close={close} />}
    />
  );
}

/** Closing the panel unmounts this, which also discards an unsaved name. */
function AccountPanel({
  name,
  busy,
  onRename,
  onSignOut,
  close,
}: AccountProps & { close: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const editing = draft !== null;

  useEffect(() => {
    if (!editing) return;
    // Selecting the text doesn't move focus in every browser.
    input.current?.focus();
    input.current?.select();
  }, [editing]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const trimmed = draft?.trim();
    if (busy) return;
    if (!trimmed) {
      setError("Enter a name.");
      input.current?.focus();
      return;
    }
    setError("");
    const problem = await onRename(trimmed);
    // The panel may have been closed while the name was being saved.
    if (!input.current) return;
    if (problem) {
      setError(problem);
      input.current.focus();
    } else close();
  }

  if (!editing)
    return (
      <>
        <p className="account-name">{name}</p>
        <button
          className="option-action"
          disabled={busy}
          onClick={() => setDraft(name)}
        >
          Edit name
        </button>
        <button
          className="option-action"
          disabled={busy}
          onClick={() => {
            close();
            onSignOut();
          }}
        >
          Sign out
        </button>
      </>
    );
  return (
    <form className="name-form" onSubmit={(event) => void save(event)}>
      <label>
        Your name
        <input
          ref={input}
          required
          maxLength={80}
          autoComplete="name"
          aria-describedby={error ? "name-error" : undefined}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      {error && (
        <p className="error" id="name-error" role="alert">
          {error}
        </p>
      )}
      {/* Disabling a focused button would lose focus and close the panel. */}
      <button className="primary" aria-disabled={busy}>
        Save name
      </button>
      <button type="button" className="quiet" onClick={close}>
        Cancel
      </button>
    </form>
  );
}
