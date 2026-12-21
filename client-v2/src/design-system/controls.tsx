"use client";
import { wrapModalFocus } from "./modal-focus";

import React, {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export type ButtonProps = ComponentPropsWithRef<"button"> & {
  loading?: boolean;
  loadingLabel?: ReactNode;
  variant?: "primary" | "secondary" | "destructive";
};

export function Button({
  children,
  className,
  disabled,
  loading = false,
  loadingLabel,
  type = "button",
  variant = "primary",
  "aria-busy": busy,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      className={["span-ctl-button", className].filter(Boolean).join(" ")}
      data-span="Button"
      data-variant={variant}
      data-loading={loading || undefined}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || busy}
    >
      {loading ? (loadingLabel ?? children) : children}
    </button>
  );
}

export type FieldProps = ComponentPropsWithRef<"input"> & {
  label: ReactNode;
  error?: string;
  loading?: boolean;
  loadingLabel?: string;
};

export function Field({
  label,
  error,
  className,
  id,
  dir,
  lang,
  required,
  disabled,
  loading = false,
  loadingLabel = "Loading…",
  "aria-busy": busy,
  "aria-invalid": invalid,
  "aria-describedby": describedBy,
  ...props
}: FieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const blocked = disabled || loading;

  return (
    <div
      data-span="Field"
      data-disabled={blocked || undefined}
      data-loading={loading || undefined}
      data-invalid={Boolean(error) || undefined}
      className={["span-ctl-field", className].filter(Boolean).join(" ")}
      dir={dir}
      lang={lang}
    >
      <div className="span-ctl-field-header">
        <label className="span-ctl-field-label" htmlFor={inputId}>
          {label}
          {required && <span aria-hidden="true"> *</span>}
        </label>
        {loading && <span className="span-ctl-busy-label">{loadingLabel}</span>}
      </div>
      <input
        {...props}
        id={inputId}
        className="span-ctl-field-input"
        required={required}
        disabled={blocked}
        aria-busy={loading || busy}
        aria-invalid={error ? true : invalid}
        aria-describedby={
          [describedBy, error ? errorId : undefined]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      <p className="span-ctl-field-error" id={errorId}>
        {error}
      </p>
    </div>
  );
}

export type DropdownOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

export type DropdownProps = {
  label: ReactNode;
  options: readonly DropdownOption[];
  value?: string | null;
  defaultValue?: string;
  onChange?: (value: string) => void;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  placeholder?: string;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
  dir?: ComponentPropsWithRef<"div">["dir"];
  lang?: string;
};

export function Dropdown({
  label,
  options,
  value,
  defaultValue,
  onChange,
  expanded,
  defaultExpanded = false,
  onExpandedChange,
  placeholder = "Select an option",
  disabled,
  loading = false,
  loadingLabel = "Loading…",
  className,
  dir,
  lang,
}: DropdownProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const listId = `${id}-options`;
  const [ownValue, setOwnValue] = useState(defaultValue);
  const [ownExpanded, setOwnExpanded] = useState(defaultExpanded);
  const [highlighted, setHighlighted] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeOptionRef = useRef<HTMLLIElement>(null);
  const search = useRef({ text: "", time: 0 });
  const selected = value === undefined ? ownValue : value;
  const first = options.findIndex((option) => !option.disabled);
  const last = options.findLastIndex((option) => !option.disabled);
  const selectedIndex = options.findIndex(
    (option) => option.value === selected,
  );
  const blocked = disabled || loading || first === -1;
  const open = !blocked && (expanded ?? ownExpanded);
  const highlightedOption =
    highlighted < 0 ? undefined : options.at(highlighted);
  const selectedOption =
    selectedIndex < 0 ? undefined : options.at(selectedIndex);
  const active =
    highlightedOption && !highlightedOption.disabled
      ? highlighted
      : selectedOption && !selectedOption.disabled
        ? selectedIndex
        : first;

  function requestExpanded(next: boolean) {
    if (!next) {
      setHighlighted(-1);
      search.current = { text: "", time: 0 };
    }
    if (expanded === undefined) setOwnExpanded(next);
    onExpandedChange?.(next);
  }

  function select(index: number) {
    const option = index < 0 ? undefined : options.at(index);
    if (blocked || !option || option.disabled) return;
    if (option.value !== selected) {
      if (value === undefined) setOwnValue(option.value);
      onChange?.(option.value);
    }
    requestExpanded(false);
  }

  useEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    if (!root) return;
    function closeOutside(event: PointerEvent) {
      if (!root?.contains(event.target as Node)) {
        setHighlighted(-1);
        search.current = { text: "", time: 0 };
        if (expanded === undefined) setOwnExpanded(false);
        onExpandedChange?.(false);
      }
    }
    root.ownerDocument.addEventListener("pointerdown", closeOutside);
    return () => {
      root.ownerDocument.removeEventListener("pointerdown", closeOutside);
    };
  }, [open, expanded, onExpandedChange]);

  useEffect(() => {
    const trigger = triggerRef.current;
    if (open && trigger?.ownerDocument.activeElement === trigger) {
      const option = activeOptionRef.current;
      if (typeof option?.scrollIntoView === "function") {
        option.scrollIntoView({ block: "nearest" });
      }
    }
  }, [open, active]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (blocked || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        if (!open) {
          setHighlighted(step === 1 ? active : last);
          requestExpanded(true);
        } else {
          for (
            let index = active + step;
            index >= 0 && index < options.length;
            index += step
          ) {
            const option = options.at(index);
            if (option && !option.disabled) {
              setHighlighted(index);
              break;
            }
          }
        }
        break;
      }
      case "Home":
      case "End":
        event.preventDefault();
        setHighlighted(event.key === "Home" ? first : last);
        if (!open) requestExpanded(true);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (open) select(active);
        else requestExpanded(true);
        break;
      case "Escape":
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          requestExpanded(false);
        }
        break;
      case "Tab":
        if (open) select(active);
        break;
      default: {
        if (
          event.key.length !== 1 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          break;
        const now = Date.now();
        const char = event.key.toLocaleLowerCase(lang);
        const previous =
          now - search.current.time < 500 ? search.current.text : "";
        const text = previous + char;
        search.current = { text, time: now };
        const repeated = [...text].every((letter) => letter === char);
        const prefix = repeated ? char : text;
        const start = repeated ? active + 1 : Math.max(active, 0);
        for (let step = 0; step < options.length; step++) {
          const index = (start + step) % options.length;
          const option = options.at(index);
          if (
            option &&
            !option.disabled &&
            option.label.toLocaleLowerCase(lang).startsWith(prefix)
          ) {
            event.preventDefault();
            setHighlighted(index);
            if (!open) requestExpanded(true);
            break;
          }
        }
      }
    }
  }

  return (
    <div
      ref={rootRef}
      className={["span-ctl-dropdown", className].filter(Boolean).join(" ")}
      data-span="Dropdown"
      data-disabled={blocked || undefined}
      data-loading={loading || undefined}
      data-expanded={open || undefined}
      dir={dir}
      lang={lang}
    >
      <span className="span-ctl-dropdown-line">
        <span id={labelId}>{label}</span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </span>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        className="span-ctl-dropdown-trigger"
        disabled={blocked}
        aria-busy={loading || undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listId}
        aria-labelledby={labelId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onKeyDown={onKeyDown}
        onClick={() => {
          triggerRef.current?.focus();
          requestExpanded(!open);
        }}
      >
        {!open && (
          <span className="span-ctl-dropdown-value">
            {loading ? loadingLabel : (selectedOption?.label ?? placeholder)}
          </span>
        )}
      </button>
      <ul
        role="listbox"
        className="span-ctl-dropdown-list"
        id={listId}
        aria-labelledby={labelId}
        hidden={!open}
      >
        {options.map((option, index) => (
          <li
            key={option.value}
            ref={index === active ? activeOptionRef : undefined}
            id={`${listId}-${index}`}
            className="span-ctl-dropdown-option"
            role="option"
            aria-disabled={option.disabled || undefined}
            aria-selected={option.value === selected}
            data-active={index === active || undefined}
            onPointerDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              if (option.disabled) return;
              triggerRef.current?.focus();
              select(index);
            }}
          >
            {option.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

export type DialogPanelProps = {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  cancelLabel?: ReactNode;
  confirmLabel?: ReactNode;
  onDismiss?: () => void;
  onConfirm?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: ReactNode;
  className?: string;
  dir?: ComponentPropsWithRef<"div">["dir"];
  lang?: string;
};

export type DialogProps = DialogPanelProps & {
  open: boolean;
  onDismiss: () => void;
  initialFocus?: "cancel" | "confirm";
  returnFocusRef?: React.RefObject<HTMLElement | null>;
};

function dialogAttributes({
  className,
  destructive,
  disabled,
  loading,
  dir,
  lang,
}: DialogPanelProps) {
  return {
    className: ["span-ctl-dialog", className].filter(Boolean).join(" "),
    "data-span": "Dialog",
    "data-destructive": destructive || undefined,
    "data-disabled": disabled || loading || undefined,
    "data-loading": loading || undefined,
    dir,
    lang,
  };
}

function DialogContents({
  title,
  description,
  children,
  cancelLabel = "Cancel",
  confirmLabel = "Confirm",
  onDismiss,
  onConfirm,
  disabled,
  loading,
  loadingLabel = "Loading…",
  id,
  focusConfirm = false,
}: DialogPanelProps & { id: string; focusConfirm?: boolean }) {
  return (
    <>
      <h2 className="span-ctl-dialog-title" id={`${id}-title`}>
        {title}
      </h2>
      {description != null && (
        <p className="span-ctl-dialog-description" id={`${id}-description`}>
          {description}
        </p>
      )}
      {children}
      <div className="span-ctl-dialog-actions">
        <button
          type="button"
          className="span-ctl-dialog-cancel"
          data-initial-focus={!focusConfirm || undefined}
          onClick={onDismiss}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className="span-ctl-dialog-confirm"
          data-initial-focus={focusConfirm || undefined}
          disabled={disabled || loading}
          aria-busy={loading || undefined}
          onClick={onConfirm}
        >
          {loading ? loadingLabel : confirmLabel}
        </button>
      </div>
    </>
  );
}

export function DialogPanel(props: DialogPanelProps) {
  const id = useId();
  return (
    <div {...dialogAttributes(props)}>
      <DialogContents {...props} id={id} />
    </div>
  );
}

export function Dialog({
  open,
  initialFocus = "cancel",
  returnFocusRef,
  ...props
}: DialogProps) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    const focused = dialog.ownerDocument.activeElement;
    const opener = returnFocusRef?.current ?? focused;
    dialog.showModal();
    dialog
      .querySelector<HTMLButtonElement>("[data-initial-focus]")
      ?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      if (
        opener?.isConnected &&
        "focus" in opener &&
        typeof opener.focus === "function"
      ) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open, returnFocusRef]);

  return (
    <dialog
      {...dialogAttributes(props)}
      onKeyDown={wrapModalFocus}
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={
        props.description != null ? `${id}-description` : undefined
      }
      onCancel={(event) => {
        event.preventDefault();
        props.onDismiss();
      }}
    >
      <DialogContents
        {...props}
        id={id}
        focusConfirm={
          initialFocus === "confirm" &&
          !props.destructive &&
          !props.disabled &&
          !props.loading
        }
      />
    </dialog>
  );
}

export type ToastProps = {
  message: string | null;
  description?: string;
  announcementKey?: string | number;
  severity?: "info" | "success" | "warning" | "error";
  urgent?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
  dir?: ComponentPropsWithRef<"div">["dir"];
  lang?: string;
};

export function Toast({
  message,
  description,
  announcementKey,
  severity = "info",
  urgent = false,
  onDismiss,
  dismissLabel = "Dismiss",
  disabled,
  loading = false,
  loadingLabel = "Loading…",
  className,
  dir,
  lang,
}: ToastProps) {
  const occurrence = JSON.stringify([announcementKey, message, description]);
  const [delivery, setDelivery] = useState({ occurrence, dismissed: false });
  if (delivery.occurrence !== occurrence)
    setDelivery({ occurrence, dismissed: false });

  const visible =
    Boolean(message) &&
    (delivery.occurrence !== occurrence || !delivery.dismissed);
  const assertive = urgent && !loading;
  const text = visible
    ? loading
      ? loadingLabel
      : [message, description].filter(Boolean).join(" ")
    : "";
  const announcement = JSON.stringify([occurrence, text, assertive]);
  const [announced, setAnnounced] = useState<string>();

  useEffect(() => {
    if (!text) return;
    // Leave the mounted live region empty before inserting fresh content.
    const timer = setTimeout(() => {
      setAnnounced(announcement);
    }, 50);
    return () => {
      clearTimeout(timer);
    };
  }, [announcement, text]);

  return (
    <div
      data-span="Toast"
      data-severity={severity}
      data-disabled={disabled || loading || undefined}
      data-loading={loading || undefined}
      className={["span-ctl-toast", className].filter(Boolean).join(" ")}
      dir={dir}
      lang={lang}
    >
      <div className="span-ctl-live" role="status" aria-atomic="true">
        {!assertive && announced === announcement ? text : null}
      </div>
      <div className="span-ctl-live" role="alert" aria-atomic="true">
        {assertive && announced === announcement ? text : null}
      </div>
      {visible && (
        <div
          className="span-ctl-toast-surface"
          aria-busy={loading || undefined}
        >
          <div className="span-ctl-toast-copy" aria-hidden="true">
            <p className="span-ctl-toast-title">
              {loading ? loadingLabel : message}
            </p>
            {!loading && description && (
              <p className="span-ctl-toast-description">{description}</p>
            )}
          </div>
          <button
            type="button"
            className="span-ctl-toast-dismiss"
            disabled={disabled || loading}
            onClick={() => {
              setDelivery({ occurrence, dismissed: true });
              onDismiss?.();
            }}
          >
            {dismissLabel}
          </button>
        </div>
      )}
    </div>
  );
}
