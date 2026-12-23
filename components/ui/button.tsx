import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

import {
  type ButtonSurface,
  BUTTON_DEFAULTS,
  type DesignDensity,
  type DesignSize,
  type DesignTone,
  type DesignVariant,
} from "@/lib/design-system/primitives";
import { cn } from "./cn";

type ButtonBaseProps = {
  children: ReactNode;
  className?: string;
  variant?: DesignVariant;
  tone?: DesignTone;
  size?: DesignSize;
  density?: DesignDensity;
  surface?: ButtonSurface;
  href?: string;
  external?: boolean;
};

type LinkButtonProps = ButtonBaseProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "href" | "children"> & {
    href: string;
  };

type NativeButtonProps = ButtonBaseProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> & {
    href?: undefined;
  };

export type ButtonProps = LinkButtonProps | NativeButtonProps;

function buttonClassName(
  input: Pick<ButtonBaseProps, "className" | "variant" | "tone" | "size" | "density" | "surface">,
) {
  return cn(
    "ds-button",
    `ds-button--variant-${input.variant}`,
    `ds-button--tone-${input.tone}`,
    `ds-button--size-${input.size}`,
    `ds-button--density-${input.density}`,
    `ds-button--surface-${input.surface}`,
    input.className || "",
  );
}

export function Button(props: ButtonProps) {
  const {
    className,
    variant = BUTTON_DEFAULTS.variant,
    tone = BUTTON_DEFAULTS.tone,
    size = BUTTON_DEFAULTS.size,
    density = BUTTON_DEFAULTS.density,
    surface = BUTTON_DEFAULTS.surface,
    href,
    external,
    children,
    ...rest
  } = props;

  const classes = buttonClassName({
    className,
    variant,
    tone,
    size,
    density,
    surface,
  });

  // Not next/link: it would load the pages it leads to ahead of time, and the
  // site can only send them as whole documents.
  if (href) {
    const linkProps = rest as Omit<LinkButtonProps, keyof ButtonBaseProps>;
    return (
      <a
        href={href}
        className={classes}
        {...linkProps}
        target={linkProps.target || (external ? "_blank" : undefined)}
        rel={linkProps.rel || (external ? "noreferrer" : undefined)}
      >
        {children}
      </a>
    );
  }

  const buttonProps = rest as Omit<NativeButtonProps, keyof ButtonBaseProps>;
  return (
    <button type={buttonProps.type || "button"} className={classes} {...buttonProps}>
      {children}
    </button>
  );
}
