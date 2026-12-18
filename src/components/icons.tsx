/**
 * Small inline SVG icons (no icon library). Decorative by default (aria-hidden); pass a `title`
 * when the icon carries meaning on its own.
 */
import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { title?: string };

function IconFrame({ title, children, className = "size-4", ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M4.5 10.5l3.5 3.5 7.5-8" />
    </IconFrame>
  );
}

export function CrossIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" />
    </IconFrame>
  );
}

export function WarnIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M10 3.5l7 12.5H3L10 3.5z" />
      <path d="M10 8.5v3.2M10 14.1v.1" />
    </IconFrame>
  );
}

export function QuestionIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <circle cx="10" cy="10" r="7" />
      <path d="M8 8.2a2 2 0 113 1.7c-.7.4-1 .8-1 1.6M10 13.9v.1" />
    </IconFrame>
  );
}

export function DotIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <circle cx="10" cy="10" r="2.5" fill="currentColor" stroke="none" />
    </IconFrame>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M10 2.5l6 2.3v4.6c0 3.9-2.6 6.8-6 8.1-3.4-1.3-6-4.2-6-8.1V4.8l6-2.3z" />
      <path d="M7.3 10l1.9 1.9 3.6-3.8" />
    </IconFrame>
  );
}

export function PhoneIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M5 3h2.5l1.2 3.3-1.6 1.2a9 9 0 004.4 4.4l1.2-1.6L16 11.5V14a2 2 0 01-2 2A11 11 0 013 5a2 2 0 012-2z" />
    </IconFrame>
  );
}

export function PenIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z" />
    </IconFrame>
  );
}

export function UploadIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M10 13V3.5M6.5 7L10 3.5 13.5 7" />
      <path d="M3.5 13v2.5a1 1 0 001 1h11a1 1 0 001-1V13" />
    </IconFrame>
  );
}

export function MaskIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M3 6c2.3-1 4.7-1.5 7-1.5S14.7 5 17 6c0 5-2.5 9.5-7 9.5S3 11 3 6z" />
      <path d="M6.5 9.2c.8-.6 1.7-.6 2.5 0M11 9.2c.8-.6 1.7-.6 2.5 0" />
    </IconFrame>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M8 5l5 5-5 5" />
    </IconFrame>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M5 8l5 5 5-5" />
    </IconFrame>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M5 5l10 10M15 5L5 15" />
    </IconFrame>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M3 3l14 14" />
      <path d="M8.4 5.2A8 8 0 0110 5c4 0 6.5 3.3 7.3 5-.4.8-1.1 1.9-2.1 2.9M12.5 14.4A7.6 7.6 0 0110 15c-4 0-6.5-3.3-7.3-5 .5-1 1.4-2.3 2.7-3.4" />
      <path d="M8.3 8.4a2.3 2.3 0 003.3 3.2" />
    </IconFrame>
  );
}

export function SparkIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M10 2.5l1.6 4.6 4.9 1.4-4.9 1.4L10 14.5l-1.6-4.6-4.9-1.4 4.9-1.4L10 2.5z" />
      <path d="M15.5 13.5l.6 1.6 1.4.4-1.4.4-.6 1.6-.6-1.6-1.4-.4 1.4-.4.6-1.6z" />
    </IconFrame>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M10 3.5V13M6.5 9.5L10 13l3.5-3.5" />
      <path d="M3.5 14v1.5a1 1 0 001 1h11a1 1 0 001-1V14" />
    </IconFrame>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path d="M15.5 8A6 6 0 004.6 6.5M4.5 12a6 6 0 0010.9 1.5" />
      <path d="M4.5 3.5v3h3M15.5 16.5v-3h-3" />
    </IconFrame>
  );
}

export function SpinnerIcon({ className = "size-4", ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 20 20" className={`${className} animate-spin`} aria-hidden {...rest}>
      <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.2" />
      <path d="M17 10a7 7 0 00-7-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** The Bill Bouncer mark: a bill with a shield notch. */
export function BillBouncerMark({ className = "size-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect x="1" y="1" width="30" height="30" rx="9" className="fill-teal-700" />
      <path d="M10 7.5h9l3.5 3.5v13.5H10z" fill="white" fillOpacity="0.95" />
      <path d="M19 7.5V11h3.5" fill="none" stroke="#0f766e" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M12.8 14.2h6.4M12.8 17h4.2" stroke="#0f766e" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M20.5 17.5l4 1.5v2.6c0 2.3-1.6 4-4 4.9-2.4-.9-4-2.6-4-4.9V19l4-1.5z" className="fill-amber-400" stroke="white" strokeWidth="1.2" />
      <path d="M18.9 21.6l1.2 1.2 2.2-2.4" fill="none" stroke="#0f766e" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
