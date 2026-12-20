import { useEffect, useId, useRef, useState, type ReactNode } from "react";

interface DisclosureProps {
  label: string;
  groupLabel: string;
  icon: ReactNode;
  busy: boolean;
  actions: { label: string; run: () => void }[];
  accountName?: string;
}

function ActionDisclosure({
  label,
  groupLabel,
  icon,
  busy,
  actions,
  accountName,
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
      className={
        accountName === undefined
          ? "task-options"
          : "task-options account-options"
      }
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
          aria-label={groupLabel}
        >
          {accountName !== undefined && (
            <p className="account-name">{accountName}</p>
          )}
          {actions.map((action) => (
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
          ))}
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
  actions: DisclosureProps["actions"];
}) {
  return (
    <ActionDisclosure
      label={`Options for ${name}`}
      groupLabel={`Actions for ${name}`}
      icon={<span aria-hidden="true">⋯</span>}
      busy={busy}
      actions={actions}
    />
  );
}

export function AccountOptions({
  name,
  busy,
  onSignOut,
}: {
  name: string;
  busy: boolean;
  onSignOut: () => void;
}) {
  return (
    <ActionDisclosure
      label="Account"
      groupLabel="Signed-in account"
      icon={<span className="account-icon" aria-hidden="true" />}
      busy={busy}
      accountName={name}
      actions={[{ label: "Sign out", run: onSignOut }]}
    />
  );
}
