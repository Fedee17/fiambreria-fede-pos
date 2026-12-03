import { User } from "@phosphor-icons/react";

export function OwnerSwitch({ owner, count, selected, onClick, disabled }) {
  return (
    <button className={`owner-switch ${selected ? "selected" : ""}`} onClick={onClick} type="button"
      disabled={disabled} aria-pressed={selected}>
      <User size={21} weight={selected ? "fill" : "regular"} aria-hidden="true" />
      <span>{owner}</span>
      <span className="owner-count">{count}</span>
    </button>
  );
}
