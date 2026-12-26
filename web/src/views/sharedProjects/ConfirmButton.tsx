import { useState } from "react";
import { useTranslate } from "../../i18n/index.js";

/** A button that asks `prompt` first and runs `onConfirm` only when the confirm button is pressed. */
export function ConfirmButton({
  label,
  prompt,
  confirmLabel,
  disabled,
  onConfirm,
}: {
  label: string;
  prompt: string;
  confirmLabel: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const t = useTranslate();
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className="button" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <span className="confirm" role="group" aria-label={label}>
      <span>{prompt}</span>
      <button
        type="button"
        className="button"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="button" onClick={() => setAsking(false)}>
        {t("sharedProjects.confirm.cancel")}
      </button>
    </span>
  );
}
