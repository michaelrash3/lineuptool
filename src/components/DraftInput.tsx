import React from "react";
import { useDraftField } from "../hooks/useDraftField";

// An <input> that saves when the coach leaves it (or presses Enter) rather
// than on every keystroke — see useDraftField for why. Takes the stored value
// and an onCommit; every other prop passes straight through to the input.
type Props = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "defaultValue"
> & {
  value: string;
  onCommit: (next: string) => void;
  normalize?: (draft: string) => string;
};

export const DraftInput: React.FC<Props> = ({
  value,
  onCommit,
  normalize,
  onBlur,
  onFocus,
  onKeyDown,
  ...rest
}) => {
  const field = useDraftField(value, onCommit, { normalize });
  return (
    <input
      {...rest}
      value={field.value}
      onChange={field.onChange}
      onFocus={(e) => {
        field.onFocus();
        onFocus?.(e);
      }}
      onBlur={(e) => {
        field.onBlur();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        field.onKeyDown(e);
        onKeyDown?.(e);
      }}
    />
  );
};
