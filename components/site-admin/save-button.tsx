import type { ButtonHTMLAttributes, ReactNode } from "react";

import { Button } from "@/components/ui/button";

type SaveButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  children: ReactNode;
  /** Whether there is something to save or publish. */
  pending: boolean;
};

/** Saving and publishing look the same in every editor: a filled button while there
 * is something to do, a quiet one while there is not. */
export function SaveButton({ pending, disabled, ...props }: SaveButtonProps) {
  return (
    <Button
      {...props}
      size="sm"
      variant={pending ? "solid" : "subtle"}
      tone={pending ? "accent" : "neutral"}
      disabled={disabled || !pending}
    />
  );
}
